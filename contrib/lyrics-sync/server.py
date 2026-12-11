#!/usr/bin/env python3
import json
import mimetypes
import os
import re
import sqlite3
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from spotdl_tools import SPOTDL


DB_PATH = os.environ.get("NAVIDROME_DB_PATH", "/data/navidrome.db")
HOST = os.environ.get("HOST", "0.0.0.0")
PORT = int(os.environ.get("PORT", "8080"))
LRCLIB_BASE_URL = os.environ.get("LRCLIB_BASE_URL", "https://lrclib.net")
USER_AGENT = os.environ.get(
    "LRCLIB_USER_AGENT",
    "Navidrome Lyrics Sync/1.0 (https://github.com/navidrome/navidrome)",
)
REQUEST_DELAY_SECONDS = float(os.environ.get("LRCLIB_DELAY_SECONDS", "0.2"))
DURATION_TOLERANCE_SECONDS = float(os.environ.get("LRCLIB_DURATION_TOLERANCE_SECONDS", "2"))
APP_DIR = Path(__file__).resolve().parent
TEMPLATE_DIR = APP_DIR / "templates"
STATIC_DIR = APP_DIR / "static"

mimetypes.add_type("text/css", ".scss")


TIME_RE = re.compile(r"\[(?:(\d{1,2}):)?(\d{1,2}):(\d{1,2})(?:\.([0-9]{1,3}))?\]")
ID_TAG_RE = re.compile(r"\[(ar|ti|offset|lang):([^\]]+)]", re.IGNORECASE)


class JobState:
    def __init__(self):
        self.lock = threading.Lock()
        self.running = False
        self.started_at = None
        self.finished_at = None
        self.total = 0
        self.processed = 0
        self.updated = 0
        self.found = 0
        self.not_found = 0
        self.errors = 0
        self.skipped_existing = 0
        self.skipped_plain_only = 0
        self.dry_run = False
        self.message = "Idle"
        self.logs = []

    def reset(self, dry_run):
        with self.lock:
            self.running = True
            self.started_at = time.strftime("%Y-%m-%d %H:%M:%S")
            self.finished_at = None
            self.total = 0
            self.processed = 0
            self.updated = 0
            self.found = 0
            self.not_found = 0
            self.errors = 0
            self.skipped_existing = 0
            self.skipped_plain_only = 0
            self.dry_run = dry_run
            self.message = "Running"
            self.logs = []

    def log(self, message):
        line = f"{time.strftime('%H:%M:%S')} {message}"
        with self.lock:
            self.logs.append(line)
            self.logs = self.logs[-300:]
            self.message = message

    def incr(self, key, amount=1):
        with self.lock:
            setattr(self, key, getattr(self, key) + amount)

    def set_total(self, total):
        with self.lock:
            self.total = total

    def finish(self, message):
        with self.lock:
            self.running = False
            self.finished_at = time.strftime("%Y-%m-%d %H:%M:%S")
            self.message = message

    def snapshot(self):
        with self.lock:
            return {
                "running": self.running,
                "startedAt": self.started_at,
                "finishedAt": self.finished_at,
                "total": self.total,
                "processed": self.processed,
                "updated": self.updated,
                "found": self.found,
                "notFound": self.not_found,
                "errors": self.errors,
                "skippedExisting": self.skipped_existing,
                "skippedPlainOnly": self.skipped_plain_only,
                "dryRun": self.dry_run,
                "message": self.message,
                "logs": list(self.logs),
            }


JOB = JobState()


def request_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=20) as response:
        return response.status, json.loads(response.read().decode("utf-8"))


def normalize_artist(artist):
    return (artist or "").replace(";", ",").strip()


def first_artist(artist):
    return normalize_artist(artist).split(",")[0].strip()


def encode_query(params):
    return urllib.parse.urlencode(params)


def lrclib_get(track):
    params = {
        "artist_name": normalize_artist(track["artist"]),
        "track_name": track["title"],
        "album_name": track["album"],
        "duration": str(round(float(track["duration"] or 0))),
    }
    url = f"{LRCLIB_BASE_URL}/api/get?{encode_query(params)}"
    try:
        status, data = request_json(url)
        if status == 200:
            return data
    except urllib.error.HTTPError as exc:
        if exc.code != 404:
            raise
    return None


def lrclib_search(track):
    query = f"{first_artist(track['artist'])} {track['title']}".strip()
    if not query:
        return None

    url = f"{LRCLIB_BASE_URL}/api/search?{encode_query({'q': query})}"
    status, data = request_json(url)
    if status != 200 or not isinstance(data, list):
        return None

    target_duration = float(track["duration"] or 0)
    candidates = []
    for item in data:
        duration = item.get("duration")
        if duration is None:
            continue
        distance = abs(float(duration) - target_duration)
        if distance <= DURATION_TOLERANCE_SECONDS:
            candidates.append((distance, item))

    if not candidates:
        return None

    candidates.sort(key=lambda pair: pair[0])
    return candidates[0][1]


def fetch_synced_lyrics(track):
    record = lrclib_get(track)
    if record is None:
        record = lrclib_search(track)
    if record is None:
        return None, "not_found"

    synced = (record.get("syncedLyrics") or "").strip()
    if synced:
        return synced, "synced"

    plain = (record.get("plainLyrics") or "").strip()
    if plain:
        return None, "plain_only"

    return None, "not_found"


def parse_timestamp(match):
    hours = int(match.group(1) or 0)
    minutes = int(match.group(2))
    seconds = int(match.group(3))
    fraction = match.group(4) or "0"
    if len(fraction) == 1:
        millis = int(fraction) * 100
    elif len(fraction) == 2:
        millis = int(fraction) * 10
    else:
        millis = int(fraction[:3])
    return (((hours * 60 + minutes) * 60) + seconds) * 1000 + millis


def lrc_to_navidrome_json(text):
    lang = "xxx"
    display_artist = ""
    display_title = ""
    offset = None
    lines = []

    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line:
            continue

        tag = ID_TAG_RE.fullmatch(line)
        if tag:
            key = tag.group(1).lower()
            value = tag.group(2).strip()
            if key == "lang":
                lang = value or lang
            elif key == "ar":
                display_artist = value
            elif key == "ti":
                display_title = value
            elif key == "offset":
                try:
                    offset = int(value)
                except ValueError:
                    offset = None
            continue

        matches = list(TIME_RE.finditer(line))
        if not matches or matches[0].start() != 0:
            continue

        text_start = matches[-1].end()
        value = line[text_start:].strip()
        if not value:
            continue

        for match in matches:
            lines.append({"start": parse_timestamp(match), "value": value})

    lines.sort(key=lambda item: item["start"])
    if not lines:
        return None

    lyrics = {
        "lang": lang,
        "line": lines,
        "synced": True,
    }
    if display_artist:
        lyrics["displayArtist"] = display_artist
    if display_title:
        lyrics["displayTitle"] = display_title
    if offset is not None:
        lyrics["offset"] = offset

    return json.dumps([lyrics], ensure_ascii=False, separators=(",", ":"))


def connect_db():
    conn = sqlite3.connect(DB_PATH, timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout = 30000")
    return conn


def load_tracks(overwrite, limit):
    where = "missing = 0"
    if not overwrite:
        where += " AND (lyrics IS NULL OR lyrics = '' OR lyrics = '[]')"
    sql = (
        "SELECT id, path, title, artist, album, duration, lyrics "
        f"FROM media_file WHERE {where} ORDER BY artist, album, track_number, title"
    )
    if limit:
        sql += f" LIMIT {int(limit)}"
    with connect_db() as conn:
        return [dict(row) for row in conn.execute(sql)]


def update_track_lyrics(track_id, lyrics_json):
    with connect_db() as conn:
        conn.execute(
            "UPDATE media_file SET lyrics = ?, updated_at = datetime('now') WHERE id = ?",
            (lyrics_json, track_id),
        )
        conn.commit()


def run_sync(options):
    overwrite = bool(options.get("overwrite"))
    dry_run = bool(options.get("dryRun"))
    limit = options.get("limit") or None

    JOB.reset(dry_run)
    try:
        tracks = load_tracks(overwrite=overwrite, limit=limit)
        JOB.set_total(len(tracks))
        JOB.log(f"Loaded {len(tracks)} tracks")

        for track in tracks:
            title = track["title"] or track["path"]
            artist = track["artist"] or "Unknown artist"
            JOB.log(f"Searching: {artist} - {title}")

            try:
                raw_lyrics, status = fetch_synced_lyrics(track)
                if status == "plain_only":
                    JOB.incr("skipped_plain_only")
                    JOB.log(f"Plain-only lyrics skipped: {artist} - {title}")
                elif raw_lyrics:
                    lyrics_json = lrc_to_navidrome_json(raw_lyrics)
                    if lyrics_json:
                        JOB.incr("found")
                        if not dry_run:
                            update_track_lyrics(track["id"], lyrics_json)
                            JOB.incr("updated")
                            JOB.log(f"Stored synced lyrics: {artist} - {title}")
                        else:
                            JOB.log(f"Found synced lyrics: {artist} - {title}")
                    else:
                        JOB.incr("not_found")
                        JOB.log(f"LRCLIB returned unusable LRC: {artist} - {title}")
                else:
                    JOB.incr("not_found")
                    JOB.log(f"No synced lyrics: {artist} - {title}")
            except Exception as exc:
                JOB.incr("errors")
                JOB.log(f"Error for {artist} - {title}: {exc}")

            JOB.incr("processed")
            time.sleep(REQUEST_DELAY_SECONDS)

        JOB.finish("Done")
    except Exception as exc:
        JOB.incr("errors")
        JOB.log(f"Fatal error: {exc}")
        JOB.finish("Failed")


def render_template(name):
    path = (TEMPLATE_DIR / name).resolve()
    if not str(path).startswith(str(TEMPLATE_DIR.resolve())) or not path.is_file():
        raise FileNotFoundError(name)
    return path.read_text(encoding="utf-8")


def read_static_file(raw_path):
    relative = urllib.parse.unquote(raw_path.removeprefix("/static/"))
    path = (STATIC_DIR / relative).resolve()
    if not str(path).startswith(str(STATIC_DIR.resolve())) or not path.is_file():
        return None, None
    content_type = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
    if path.suffix == ".scss":
        content_type = "text/css"
    return path.read_bytes(), content_type


HTML = """<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Navidrome Lyrics Sync</title>
  <style>
    :root {
      color-scheme: dark;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: #111318;
      color: #eceff4;
    }
    body { margin: 0; padding: 32px; }
    main { max-width: 920px; margin: 0 auto; }
    h1 { font-size: 24px; margin: 0 0 8px; }
    p { color: #a7adba; margin: 0 0 24px; line-height: 1.45; }
    .bar { height: 10px; background: #252a33; border-radius: 999px; overflow: hidden; margin: 18px 0; }
    .fill { height: 100%; width: 0%; background: #70a5eb; transition: width 160ms ease; }
    .controls { display: flex; gap: 12px; flex-wrap: wrap; align-items: center; margin: 18px 0; }
    button {
      border: 0;
      background: #70a5eb;
      color: #0b1020;
      font-weight: 700;
      padding: 10px 14px;
      border-radius: 6px;
      cursor: pointer;
    }
    button:disabled { opacity: .55; cursor: wait; }
    label { color: #d8dee9; display: inline-flex; gap: 8px; align-items: center; }
    input[type="number"] { width: 90px; background: #1b2029; color: #eceff4; border: 1px solid #343b49; border-radius: 6px; padding: 8px; }
    .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 8px; margin: 18px 0; }
    .stat { background: #1b2029; border: 1px solid #2b313d; border-radius: 6px; padding: 10px; }
    .stat b { display: block; font-size: 20px; margin-bottom: 2px; }
    .stat span { color: #a7adba; font-size: 12px; }
    pre { background: #0b0d12; border: 1px solid #252a33; border-radius: 6px; padding: 14px; height: 360px; overflow: auto; white-space: pre-wrap; }
  </style>
</head>
<body>
<main>
  <h1>Navidrome Lyrics Sync</h1>
  <p>Fetches synced lyrics from LRCLIB and writes them directly into Navidrome's media_file.lyrics field for the built-in WebUI player.</p>
  <div class="controls">
    <button id="start">Sync lyrics now</button>
    <label><input id="overwrite" type="checkbox">Overwrite existing</label>
    <label><input id="dryRun" type="checkbox">Dry run</label>
    <label>Limit <input id="limit" type="number" min="1" placeholder="all"></label>
  </div>
  <div class="bar"><div id="fill" class="fill"></div></div>
  <div id="message">Idle</div>
  <section class="stats">
    <div class="stat"><b id="processed">0</b><span>processed</span></div>
    <div class="stat"><b id="total">0</b><span>total</span></div>
    <div class="stat"><b id="updated">0</b><span>updated</span></div>
    <div class="stat"><b id="found">0</b><span>found</span></div>
    <div class="stat"><b id="notFound">0</b><span>not found</span></div>
    <div class="stat"><b id="plainOnly">0</b><span>plain only</span></div>
    <div class="stat"><b id="errors">0</b><span>errors</span></div>
  </section>
  <pre id="logs"></pre>
</main>
<script>
const ids = ["processed", "total", "updated", "found", "notFound", "errors"];
async function status() {
  const res = await fetch("/api/status");
  const data = await res.json();
  for (const id of ids) document.getElementById(id).textContent = data[id] ?? 0;
  document.getElementById("plainOnly").textContent = data.skippedPlainOnly ?? 0;
  document.getElementById("message").textContent = data.message || "Idle";
  document.getElementById("logs").textContent = (data.logs || []).join("\\n");
  document.getElementById("start").disabled = data.running;
  const pct = data.total ? Math.round((data.processed / data.total) * 100) : 0;
  document.getElementById("fill").style.width = pct + "%";
}
document.getElementById("start").addEventListener("click", async () => {
  const limitValue = document.getElementById("limit").value.trim();
  await fetch("/api/start", {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({
      overwrite: document.getElementById("overwrite").checked,
      dryRun: document.getElementById("dryRun").checked,
      limit: limitValue ? Number(limitValue) : null
    })
  });
  await status();
});
setInterval(status, 1200);
status();
</script>
</body>
</html>
"""


class Handler(BaseHTTPRequestHandler):
    def _send(self, status, body, content_type="application/json"):
        body_bytes = body.encode("utf-8")
        self._send_bytes(status, body_bytes, content_type)

    def _send_bytes(self, status, body_bytes, content_type):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body_bytes)))
        self.end_headers()
        self.wfile.write(body_bytes)

    def _read_json(self):
        length = int(self.headers.get("Content-Length", "0"))
        raw_body = self.rfile.read(length).decode("utf-8") if length else "{}"
        return json.loads(raw_body)

    def do_GET(self):
        path = urllib.parse.urlsplit(self.path).path
        if path in ("/", "/lyrics"):
            self._send(200, render_template("lyrics.html"), "text/html; charset=utf-8")
            return
        if path == "/spotdl":
            self._send(200, render_template("spotdl.html"), "text/html; charset=utf-8")
            return
        if path.startswith("/static/"):
            body, content_type = read_static_file(path)
            if body is None:
                self._send(404, json.dumps({"error": "not found"}))
                return
            self._send_bytes(200, body, content_type)
            return
        if path == "/api/status":
            self._send(200, json.dumps(JOB.snapshot()))
            return
        if path == "/api/spotdl/status":
            self._send(200, json.dumps(SPOTDL.snapshot()))
            return
        self._send(404, json.dumps({"error": "not found"}))

    def do_POST(self):
        path = urllib.parse.urlsplit(self.path).path

        if path == "/api/start":
            with JOB.lock:
                if JOB.running:
                    self._send(409, json.dumps({"error": "sync already running"}))
                    return

            try:
                options = self._read_json()
            except json.JSONDecodeError:
                self._send(400, json.dumps({"error": "invalid json"}))
                return

            thread = threading.Thread(target=run_sync, args=(options,), daemon=True)
            thread.start()
            self._send(202, json.dumps({"ok": True}))
            return

        if path == "/api/spotdl/lookup":
            try:
                options = self._read_json()
            except json.JSONDecodeError:
                self._send(400, json.dumps({"error": "invalid json"}))
                return

            ok, message = SPOTDL.start_lookup(
                options.get("source"),
                preload=options.get("preload", True),
                output_format=options.get("format"),
            )
            self._send(202 if ok else 409, json.dumps({"ok": ok, "message": message}))
            return

        if path == "/api/spotdl/download":
            try:
                options = self._read_json()
            except json.JSONDecodeError:
                self._send(400, json.dumps({"error": "invalid json"}))
                return

            ok, message = SPOTDL.start_download(
                options.get("ids") or [],
                output_format=options.get("format"),
            )
            self._send(202 if ok else 409, json.dumps({"ok": ok, "message": message}))
            return

        if path == "/api/spotdl/cancel":
            ok, message = SPOTDL.cancel()
            self._send(202 if ok else 409, json.dumps({"ok": ok, "message": message}))
            return

        self._send(404, json.dumps({"error": "not found"}))

    def log_message(self, fmt, *args):
        return


def main():
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"Navidrome Lyrics Sync listening on {HOST}:{PORT}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
