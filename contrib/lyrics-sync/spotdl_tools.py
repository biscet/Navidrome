#!/usr/bin/env python3
import json
import os
import re
import selectors
import signal
import subprocess
import threading
import time
import urllib.parse
import uuid
from pathlib import Path


SPOTDL_BIN = os.environ.get("SPOTDL_BIN", "spotdl")
SPOTDL_FORMAT = os.environ.get("SPOTDL_FORMAT", "m4a")
SPOTDL_BITRATE = os.environ.get("SPOTDL_BITRATE", "disable")
SPOTDL_FALLBACK_FORMAT = os.environ.get("SPOTDL_FALLBACK_FORMAT", "mp3").lower().strip()
SPOTDL_MP3_BITRATE = os.environ.get("SPOTDL_MP3_BITRATE", "320k")
SPOTDL_ALLOWED_FORMATS = {"m4a", "flac"}
SPOTDL_THREADS = int(os.environ.get("SPOTDL_THREADS", "4"))
SPOTDL_WORK_DIR = Path(os.environ.get("SPOTDL_WORK_DIR", "/tmp/spotdl-ui"))
SPOTDL_HOME = Path(os.environ.get("SPOTDL_HOME", "/tmp/spotdl-home"))
SPOTDL_CONFIG_HOME = Path(os.environ.get("XDG_CONFIG_HOME", "/tmp/spotdl-config"))
SPOTDL_OUTPUT_TEMPLATE = os.environ.get(
    "SPOTDL_OUTPUT_TEMPLATE",
    "/music/{artists}/{album}/{track-number}. {title}.{output-ext}",
)
SPOTDL_LOOKUP_TIMEOUT_SECONDS = int(os.environ.get("SPOTDL_LOOKUP_TIMEOUT_SECONDS", "180"))
SPOTDL_DOWNLOAD_TIMEOUT_SECONDS = int(os.environ.get("SPOTDL_DOWNLOAD_TIMEOUT_SECONDS", "3600"))
SPOTDL_GENERATE_LRC = os.environ.get("SPOTDL_GENERATE_LRC", "true").lower() == "true"

ANSI_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
SPOTDL_ERROR_PATTERNS = (
    "LookupError:",
    "No results found",
    "No audio found",
    "Could not find a match",
    "DownloadError:",
    "ExtractorError:",
)


def clean_log_line(line):
    return ANSI_RE.sub("", line).replace("\r", "\n").strip()


def duration_label(seconds):
    try:
        total = max(0, int(float(seconds or 0)))
    except (TypeError, ValueError):
        total = 0
    minutes, rest = divmod(total, 60)
    hours, minutes = divmod(minutes, 60)
    if hours:
        return f"{hours}:{minutes:02d}:{rest:02d}"
    return f"{minutes}:{rest:02d}"


def ensure_runtime_dirs():
    for path in (SPOTDL_WORK_DIR, SPOTDL_HOME, SPOTDL_CONFIG_HOME):
        path.mkdir(parents=True, exist_ok=True)


def command_env():
    env = os.environ.copy()
    env["HOME"] = str(SPOTDL_HOME)
    env["XDG_CONFIG_HOME"] = str(SPOTDL_CONFIG_HOME)
    return env


def emit_log_buffer(buffer, log, final=False):
    normalized = buffer.replace("\r", "\n")
    parts = normalized.split("\n")
    pending = "" if final else parts.pop()
    for part in parts:
        cleaned = clean_log_line(part)
        if cleaned:
            log(cleaned)
    if final and pending:
        cleaned = clean_log_line(pending)
        if cleaned:
            log(cleaned)
    return pending


def stop_process(proc):
    try:
        os.killpg(proc.pid, signal.SIGTERM)
    except (OSError, ProcessLookupError):
        try:
            proc.terminate()
        except OSError:
            return

    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except (OSError, ProcessLookupError):
            proc.kill()


def normalized_format(value):
    value = (value or SPOTDL_FORMAT).lower().strip()
    if value not in SPOTDL_ALLOWED_FORMATS:
        return SPOTDL_FORMAT
    return value


def add_quality_args(args, output_format):
    if output_format == "m4a" and SPOTDL_BITRATE:
        args.extend(["--bitrate", SPOTDL_BITRATE])
    elif output_format == "mp3" and SPOTDL_MP3_BITRATE:
        args.extend(["--bitrate", SPOTDL_MP3_BITRATE])
    return args


def normalize_source(source):
    source = (source or "").strip()
    if not source:
        return ""

    parsed = urllib.parse.urlsplit(source)
    if parsed.netloc.endswith("open.spotify.com") and parsed.path:
        return urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, parsed.path, "", ""))

    return source


def run_command(args, log, timeout_seconds, stop_event=None, on_process=None):
    ensure_runtime_dirs()
    log("$ " + " ".join(args))
    proc = subprocess.Popen(
        args,
        cwd=str(SPOTDL_WORK_DIR),
        env=command_env(),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        bufsize=0,
        start_new_session=True,
    )
    if on_process:
        on_process(proc)

    selector = selectors.DefaultSelector()
    assert proc.stdout is not None
    os.set_blocking(proc.stdout.fileno(), False)
    selector.register(proc.stdout, selectors.EVENT_READ)

    started = time.monotonic()
    pending = ""

    try:
        while True:
            if stop_event and stop_event.is_set():
                stop_process(proc)
                log("spotDL was stopped")
                return 130

            if timeout_seconds and time.monotonic() - started > timeout_seconds:
                stop_process(proc)
                log("spotDL timed out and was stopped")
                return 124

            for key, _ in selector.select(timeout=0.2):
                try:
                    chunk = os.read(key.fileobj.fileno(), 4096)
                except BlockingIOError:
                    continue
                if chunk:
                    pending += chunk.decode("utf-8", errors="replace")
                    pending = emit_log_buffer(pending, log)

            code = proc.poll()
            if code is not None:
                while True:
                    try:
                        chunk = os.read(proc.stdout.fileno(), 4096)
                    except BlockingIOError:
                        break
                    if not chunk:
                        break
                    pending += chunk.decode("utf-8", errors="replace")
                emit_log_buffer(pending, log, final=True)
                return code
    finally:
        selector.close()
        if on_process:
            on_process(None)


class SpotdlState:
    def __init__(self):
        self.lock = threading.Lock()
        self.lookup_running = False
        self.download_running = False
        self.source = ""
        self.preload = False
        self.output_format = normalized_format(SPOTDL_FORMAT)
        self.started_at = None
        self.finished_at = None
        self.download_started_at = None
        self.download_finished_at = None
        self.message = "Idle"
        self.download_message = "Idle"
        self.tracks = []
        self.raw_tracks = []
        self.selected_count = 0
        self.errors = 0
        self.logs = []
        self.download_logs = []
        self.download_output_failed = False
        self.cancel_event = threading.Event()
        self.current_process = None

    def _log(self, bucket, message):
        line = f"{time.strftime('%H:%M:%S')} {message}"
        with self.lock:
            bucket.append(line)
            del bucket[:-300]

    def log_lookup(self, message):
        self._log(self.logs, message)
        with self.lock:
            self.message = message

    def log_download(self, message):
        if any(pattern in message for pattern in SPOTDL_ERROR_PATTERNS):
            with self.lock:
                self.download_output_failed = True
        self._log(self.download_logs, message)
        with self.lock:
            self.download_message = message

    def set_process(self, proc):
        with self.lock:
            self.current_process = proc

    def cancel(self):
        with self.lock:
            proc = self.current_process
            lookup_running = self.lookup_running
            download_running = self.download_running
            running = lookup_running or download_running
            if not running:
                return False, "spotDL is not running"
            self.cancel_event.set()
            if lookup_running:
                self.message = "Stopping spotDL"
            if download_running:
                self.download_message = "Stopping spotDL"

        if proc is not None:
            stop_process(proc)
        return True, "stop requested"

    def start_lookup(self, source, preload=True, output_format=None):
        source = normalize_source(source)
        if not source:
            return False, "empty source"
        if len(source) > 2000:
            return False, "source is too long"
        output_format = normalized_format(output_format)

        with self.lock:
            if self.lookup_running or self.download_running:
                return False, "spotDL is already running"
            self.cancel_event.clear()
            self.lookup_running = True
            self.source = source
            self.preload = bool(preload)
            self.output_format = output_format
            self.started_at = time.strftime("%Y-%m-%d %H:%M:%S")
            self.finished_at = None
            self.message = "Looking up tracks"
            self.tracks = []
            self.raw_tracks = []
            self.selected_count = 0
            self.errors = 0
            self.logs = []

        thread = threading.Thread(target=self._lookup_worker, daemon=True)
        thread.start()
        return True, "lookup started"

    def start_download(self, selected_ids, output_format=None):
        output_format = normalized_format(output_format or self.output_format)
        with self.lock:
            if self.lookup_running or self.download_running:
                return False, "spotDL is already running"
            selected = []
            for raw_id in selected_ids or []:
                try:
                    index = int(raw_id)
                except (TypeError, ValueError):
                    continue
                if 0 <= index < len(self.raw_tracks):
                    selected.append(self.raw_tracks[index])

            if not selected:
                return False, "no tracks selected"

            self.cancel_event.clear()
            self.download_running = True
            self.output_format = output_format
            self.selected_count = len(selected)
            self.download_started_at = time.strftime("%Y-%m-%d %H:%M:%S")
            self.download_finished_at = None
            self.download_message = "Downloading selected tracks"
            self.download_logs = []
            self.download_output_failed = False

        thread = threading.Thread(
            target=self._download_worker,
            args=(selected, output_format),
            daemon=True,
        )
        thread.start()
        return True, "download started"

    def _lookup_worker(self):
        save_path = SPOTDL_WORK_DIR / f"lookup-{uuid.uuid4().hex}.spotdl"
        output_format = self.output_format
        args = [
            SPOTDL_BIN,
            "save",
            self.source,
            "--save-file",
            str(save_path),
            "--threads",
            str(SPOTDL_THREADS),
            "--format",
            output_format,
            "--log-level",
            "INFO",
        ]
        add_quality_args(args, output_format)
        if self.preload:
            args.append("--preload")

        try:
            code = run_command(
                args,
                self.log_lookup,
                SPOTDL_LOOKUP_TIMEOUT_SECONDS,
                stop_event=self.cancel_event,
                on_process=self.set_process,
            )
            if code == 130 and self.cancel_event.is_set():
                raise InterruptedError("stopped")
            if code != 0:
                raise RuntimeError(f"spotDL lookup failed with exit code {code}")

            with save_path.open("r", encoding="utf-8") as file:
                data = json.load(file)
            if not isinstance(data, list):
                raise RuntimeError("spotDL returned invalid track list")

            raw_tracks = [item for item in data if isinstance(item, dict)]
            tracks = [self._public_track(index, item) for index, item in enumerate(raw_tracks)]

            with self.lock:
                self.raw_tracks = raw_tracks
                self.tracks = tracks
                self.message = f"Found {len(tracks)} tracks"
                self.finished_at = time.strftime("%Y-%m-%d %H:%M:%S")
        except InterruptedError:
            with self.lock:
                self.message = "Stopped"
                self.download_message = "Idle"
                self.finished_at = time.strftime("%Y-%m-%d %H:%M:%S")
            self.log_lookup("Stopped")
        except Exception as exc:
            with self.lock:
                self.errors += 1
                self.message = f"Lookup failed: {exc}"
                self.finished_at = time.strftime("%Y-%m-%d %H:%M:%S")
            self.log_lookup(f"Lookup failed: {exc}")
        finally:
            with self.lock:
                self.lookup_running = False
            try:
                save_path.unlink(missing_ok=True)
            except OSError:
                pass

    def _download_worker(self, selected, output_format):
        ensure_runtime_dirs()
        save_path = SPOTDL_WORK_DIR / f"download-{uuid.uuid4().hex}.spotdl"
        try:
            downloaded = 0
            fallback_downloaded = 0
            failed = 0

            for index, track in enumerate(selected, start=1):
                title = track.get("name") or track.get("title") or "Unknown title"
                artists = track.get("artists") or track.get("artist") or "Unknown artist"
                if isinstance(artists, list):
                    artists = ", ".join(str(artist) for artist in artists if artist)
                self.log_download(f"Track {index}/{len(selected)}: {artists} - {title}")

                with save_path.open("w", encoding="utf-8") as file:
                    json.dump([track], file, ensure_ascii=False, indent=2)

                used_format = self._download_attempt(save_path, output_format)
                if used_format is None and output_format != SPOTDL_FALLBACK_FORMAT:
                    self.log_download(
                        f"Primary {output_format.upper()} download failed; trying {SPOTDL_FALLBACK_FORMAT.upper()} {SPOTDL_MP3_BITRATE}"
                    )
                    used_format = self._download_attempt(save_path, SPOTDL_FALLBACK_FORMAT)

                if used_format is None:
                    failed += 1
                    self.log_download(f"Failed: {artists} - {title}")
                    continue

                downloaded += 1
                if used_format == SPOTDL_FALLBACK_FORMAT and output_format != SPOTDL_FALLBACK_FORMAT:
                    fallback_downloaded += 1
                self.log_download(f"Stored as {used_format.upper()}: {artists} - {title}")

            with self.lock:
                if failed:
                    self.errors += failed
                    self.download_message = (
                        f"Downloaded {downloaded}/{len(selected)} tracks; failed {failed}; "
                        f"MP3 fallback used {fallback_downloaded}"
                    )
                else:
                    self.download_message = (
                        f"Downloaded {downloaded} tracks; MP3 fallback used {fallback_downloaded}"
                    )
                self.download_finished_at = time.strftime("%Y-%m-%d %H:%M:%S")
        except InterruptedError:
            with self.lock:
                self.download_message = "Stopped"
                self.download_finished_at = time.strftime("%Y-%m-%d %H:%M:%S")
            self.log_download("Stopped")
        except Exception as exc:
            with self.lock:
                self.errors += 1
                self.download_message = f"Download failed: {exc}"
                self.download_finished_at = time.strftime("%Y-%m-%d %H:%M:%S")
            self.log_download(f"Download failed: {exc}")
        finally:
            with self.lock:
                self.download_running = False
            try:
                save_path.unlink(missing_ok=True)
            except OSError:
                pass

    def _download_args(self, save_path, output_format):
        args = [
            SPOTDL_BIN,
            "download",
            str(save_path),
            "--output",
            SPOTDL_OUTPUT_TEMPLATE,
            "--format",
            output_format,
            "--overwrite",
            "skip",
            "--threads",
            str(SPOTDL_THREADS),
            "--log-level",
            "INFO",
        ]
        add_quality_args(args, output_format)
        if SPOTDL_GENERATE_LRC:
            args.append("--generate-lrc")
        return args

    def _download_attempt(self, save_path, output_format):
        with self.lock:
            self.download_output_failed = False

        code = run_command(
            self._download_args(save_path, output_format),
            self.log_download,
            SPOTDL_DOWNLOAD_TIMEOUT_SECONDS,
            stop_event=self.cancel_event,
            on_process=self.set_process,
        )
        if code == 130 and self.cancel_event.is_set():
            raise InterruptedError("stopped")
        if code != 0:
            self.log_download(f"{output_format.upper()} attempt exited with code {code}")
            return None

        with self.lock:
            output_failed = self.download_output_failed
        if output_failed:
            return None

        return output_format

    def _public_track(self, index, item):
        artists = item.get("artists") or []
        if isinstance(artists, str):
            artists_text = artists
        else:
            artists_text = ", ".join(str(artist) for artist in artists if artist)

        return {
            "id": str(index),
            "title": item.get("name") or "Unknown title",
            "artists": artists_text or item.get("artist") or "Unknown artist",
            "album": item.get("album_name") or "",
            "duration": item.get("duration") or 0,
            "durationLabel": duration_label(item.get("duration")),
            "url": item.get("url") or "",
            "coverUrl": item.get("cover_url") or "",
            "previewUrl": item.get("download_url") or "",
            "listName": item.get("list_name") or "",
            "explicit": bool(item.get("explicit")),
        }

    def snapshot(self):
        with self.lock:
            return {
                "lookupRunning": self.lookup_running,
                "downloadRunning": self.download_running,
                "source": self.source,
                "preload": self.preload,
                "startedAt": self.started_at,
                "finishedAt": self.finished_at,
                "downloadStartedAt": self.download_started_at,
                "downloadFinishedAt": self.download_finished_at,
                "message": self.message,
                "downloadMessage": self.download_message,
                "tracks": list(self.tracks),
                "selectedCount": self.selected_count,
                "errors": self.errors,
                "logs": list(self.logs),
                "downloadLogs": list(self.download_logs),
                "outputTemplate": SPOTDL_OUTPUT_TEMPLATE,
                "format": self.output_format,
                "allowedFormats": sorted(SPOTDL_ALLOWED_FORMATS),
                "fallbackFormat": SPOTDL_FALLBACK_FORMAT,
                "fallbackBitrate": SPOTDL_MP3_BITRATE,
                "lookupTimeoutSeconds": SPOTDL_LOOKUP_TIMEOUT_SECONDS,
                "generateLrc": SPOTDL_GENERATE_LRC,
            }


SPOTDL = SpotdlState()
