#!/usr/bin/env python3
"""Private local CLAP/MERT embedding service. No database or catalog access."""

from __future__ import annotations

import argparse
import hashlib
import hmac
import json
import logging
import math
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import threading
import time
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit
from audio_features import estimate_tempo
from text_normalization import LocalTranslator, TRANSLATOR, checked_inputs, clean_text, text_language


MODELS = {
    "clap": {
        "id": "laion/clap-htsat-unfused",
        "revision": "8fa0f1c6d0433df6e97c127f64b2a1d6c0dcda8a",
        "dimension": 512,
        "sampleRate": 48000,
        "embeddingVersion": "clap-unfused-uniform6x10s-mean-l2-v2",
    },
    "mert": {
        "id": "m-a-p/MERT-v1-95M",
        "revision": "12af15fef9d0ac838c3f475bfbbf26d2060dd4f5",
        "dimension": 768,
        "sampleRate": 24000,
        "embeddingVersion": "mert95-last-layer-uniform6x10s-5s-time-mean-l2-v2",
    },
    "music-clap": {
        "id": "laion/larger_clap_music",
        "revision": "a0b4534a14f58e20944452dff00a22a06ce629d1",
        "dimension": 512, "sampleRate": 48000,
        "embeddingVersion": "clap-music-uniform6x10s-mean-l2-v2",
    },
    "muq": {
        "id": "OpenMuQ/MuQ-MuLan-large",
        "revision": "2e01c796b71dca71b45251384c04cd7b237c9020",
        "dimension": 512, "sampleRate": 24000,
        "embeddingVersion": "muq-mulan-uniform6x10s-mean-l2-v2",
    },
    "mert-mixed": {
        "id": "m-a-p/MERT-v1-95M",
        "revision": "12af15fef9d0ac838c3f475bfbbf26d2060dd4f5",
        "dimension": 768, "sampleRate": 24000, "experimental": True,
        "layers": [6, 9, 12],
        "embeddingVersion": "mert95-layers6-9-12-uniform6x10s-5s-time-mean-l2-v3",
    },
}
TEXT_MODELS = ("clap", "music-clap", "muq")
MERT_MODELS = ("mert", "mert-mixed")
VOCAL_PROMPTS = (
    "A music track with a person singing.", "A song with prominent vocals.",
    "A music recording with singing and instruments.",
    "An instrumental music track.", "An instrumental recording of musical instruments.",
    "An instrumental music performance.",
)
MAX_AUDIO_BYTES = 32 * 1024 * 1024
MAX_JSON_BYTES = 8 * 1024
MAX_AUDIO_SECONDS = 60
MAX_SOURCE_SECONDS = 30 * 60
SEGMENT_SECONDS = 10
MAX_SEGMENTS = MAX_AUDIO_SECONDS // SEGMENT_SECONDS
MIN_AUDIO_SECONDS = 0.25
# No playlist, concat, image sequence, or other indirect-input demuxer is allowed.
AUDIO_FORMATS = "wav,mp3,flac,ogg,aac,mov,matroska,webm,aiff,ape,wv,asf"
def protected_roots():
    extra = os.environ.get("DISCOVERY_PROTECTED_ROOTS", "").split(os.pathsep)
    paths = ["/data", "/music", *filter(None, extra)]
    return [Path(path).expanduser().resolve() for path in paths]


LOG = logging.getLogger("navidrome-discovery")


class WorkerError(Exception):
    def __init__(self, code, message, status=400):
        super().__init__(message)
        self.code, self.status = code, status


@dataclass(frozen=True)
class Config:
    token: str
    host: str = "127.0.0.1"
    port: int = 9471
    device: str = "cpu"
    cache: Path = Path(__file__).resolve().parent / ".cache" / "huggingface"
    ffmpeg: str = "ffmpeg"
    ffprobe: str = "ffprobe"
    audio_tmp: Path = Path(__file__).resolve().parent / ".runtime" / "audio-tmp"
    decode_timeout: int = 30
    read_timeout: int = 30
    threads: int = 4
    enable_muq: bool = False

    @classmethod
    def from_environment(cls):
        config = cls(
            token=os.environ.get("DISCOVERY_WORKER_TOKEN", ""),
            host=os.environ.get("DISCOVERY_WORKER_HOST", "127.0.0.1"),
            port=int(os.environ.get("DISCOVERY_WORKER_PORT", "9471")),
            device=os.environ.get("DISCOVERY_DEVICE", "cpu"),
            cache=Path(os.environ.get("DISCOVERY_MODEL_CACHE", str(cls.cache))).expanduser(),
            ffmpeg=os.environ.get("DISCOVERY_FFMPEG", "ffmpeg"),
            ffprobe=os.environ.get("DISCOVERY_FFPROBE", "ffprobe"),
            audio_tmp=Path(os.environ.get("DISCOVERY_AUDIO_TMP", str(cls.audio_tmp))).expanduser(),
            threads=int(os.environ.get("DISCOVERY_TORCH_THREADS", "4")),
            enable_muq=os.environ.get("DISCOVERY_ENABLE_MUQ", "0") == "1",
        )
        if len(config.token) < 24:
            raise ValueError("DISCOVERY_WORKER_TOKEN must contain at least 24 characters")
        # The service is for a local gateway. IPv4 loopback also works via Docker's host gateway proxy.
        if config.host not in ("127.0.0.1", "localhost"):
            raise ValueError("DISCOVERY_WORKER_HOST must be 127.0.0.1 or localhost")
        if config.device not in ("cpu", "mps"):
            raise ValueError("DISCOVERY_DEVICE must be cpu or mps")
        if not 1 <= config.port <= 65535 or not 1 <= config.threads <= 32:
            raise ValueError("Invalid worker port or thread count")
        if not config.cache.is_absolute():
            raise ValueError("DISCOVERY_MODEL_CACHE must be an absolute path")
        cache = config.cache.resolve()
        for root in protected_roots():
            if cache == root or root in cache.parents:
                raise ValueError("The model cache cannot be in a protected data directory")
        validate_audio_tmp(config.audio_tmp)
        return config


def validate_audio_tmp(directory):
    if not directory.is_absolute():
        raise ValueError("DISCOVERY_AUDIO_TMP must be an absolute path")
    resolved = directory.resolve()
    if any(resolved == root or root in resolved.parents for root in protected_roots()):
        raise ValueError("Temporary audio cannot be in a protected data directory")


def normalize(values):
    """Use actual finite model features; reject invalid output instead of fabricating scores."""
    vector = [float(value) for value in values]
    if not vector or not all(math.isfinite(value) for value in vector):
        raise WorkerError("invalid_embedding", "The model returned an invalid embedding", 502)
    norm = math.sqrt(math.fsum(value * value for value in vector))
    if not math.isfinite(norm) or norm < 1e-12:
        raise WorkerError("invalid_embedding", "The model returned a zero embedding", 502)
    return [value / norm for value in vector]


def chunk_starts(sample_count, window_samples, hop_samples):
    """Fixed windows with a final full window; never ask CLAP to randomly crop."""
    if sample_count <= window_samples:
        return [0]
    starts = list(range(0, sample_count - window_samples + 1, hop_samples))
    if starts[-1] != sample_count - window_samples:
        starts.append(sample_count - window_samples)
    return starts


def segment_plan(duration):
    """Cover short excerpts, or sample six disjoint windows across the whole track."""
    if not math.isfinite(duration) or duration < MIN_AUDIO_SECONDS:
        raise WorkerError("audio_too_short", "At least 0.25 seconds of audio is required", 422)
    if duration > MAX_SOURCE_SECONDS:
        raise WorkerError("audio_too_long", "The source exceeds the 30-minute limit", 413)
    if duration <= MAX_AUDIO_SECONDS:
        return [(float(start), min(SEGMENT_SECONDS, duration - start))
                for start in range(0, math.ceil(duration), SEGMENT_SECONDS)
                if duration - start >= MIN_AUDIO_SECONDS]
    return [(index * (duration - SEGMENT_SECONDS) / (MAX_SEGMENTS - 1), SEGMENT_SECONDS)
            for index in range(MAX_SEGMENTS)]


def decode_audio_segments(payload, sample_rate, config):
    """Decode bounded, representative windows of these exact uploaded audio bytes."""
    import numpy as np

    if not payload:
        raise WorkerError("empty_audio", "Audio body is empty")
    if len(payload) > MAX_AUDIO_BYTES:
        raise WorkerError("audio_too_large", "Audio exceeds the 32 MiB limit", 413)
    if not shutil.which(config.ffmpeg) or not shutil.which(config.ffprobe):
        raise WorkerError("decoder_unavailable", "ffmpeg and ffprobe are required", 503)
    validate_audio_tmp(config.audio_tmp)
    config.audio_tmp.mkdir(parents=True, exist_ok=True, mode=0o700)
    deadline = time.monotonic() + config.decode_timeout
    # fd: is seekable for a regular stdin file, unlike pipe:. No pathname, URL,
    # symlink, or external container reference is reachable through these protocols.
    input_options = ["-protocol_whitelist", "fd,pipe", "-format_whitelist", AUDIO_FORMATS]

    def run(command, source):
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise WorkerError("decode_timeout", "Audio probing and decoding timed out", 422)
        source.seek(0)
        try:
            return subprocess.run(command, stdin=source, stdout=subprocess.PIPE,
                                  stderr=subprocess.DEVNULL, timeout=remaining, check=False)
        except subprocess.TimeoutExpired as exc:
            raise WorkerError("decode_timeout", "Audio probing and decoding timed out", 422) from exc

    # TemporaryFile is private and unlinked on Unix. It is closed on every failure,
    # including decode timeouts, and disappears on process termination as well.
    with tempfile.TemporaryFile(dir=config.audio_tmp) as source:
        source.write(payload)
        source.flush()
        probe = run([config.ffprobe, "-v", "error", *input_options, "-select_streams", "a:0",
                     "-show_entries", "format=duration:stream=duration", "-of", "json", "fd:"], source)
        if probe.returncode:
            raise WorkerError("invalid_audio", "The audio format could not be decoded", 422)
        try:
            metadata = json.loads(probe.stdout)
            streams = metadata["streams"]
            if not streams:
                raise ValueError("No audio stream")
            duration = float(streams[0].get("duration") or metadata.get("format", {}).get("duration"))
            if not math.isfinite(duration) or duration <= 0:
                raise ValueError("Invalid duration")
        except (ValueError, TypeError, KeyError, IndexError) as exc:
            raise WorkerError("invalid_audio_duration", "A complete audio file with a readable duration is required", 422) from exc
        plan = segment_plan(duration)
        segments, ranges, skipped = [], [], []
        pcm_hash = hashlib.sha256()
        for start, seconds in plan:
            command = [config.ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin",
                       *input_options, "-threads", "1", "-ss", f"{start:.9f}", "-i", "fd:",
                       "-map", "0:a:0", "-vn", "-sn", "-dn", "-t", f"{seconds:.9f}",
                       "-ac", "1", "-ar", str(sample_rate), "-f", "f32le", "pipe:1"]
            decoded = run(command, source)
            if decoded.returncode or not decoded.stdout or len(decoded.stdout) % 4:
                raise WorkerError("invalid_audio", "A selected audio window could not be decoded", 422)
            audio = np.frombuffer(decoded.stdout, dtype="<f4")[:round(sample_rate * seconds)].copy()
            if not np.isfinite(audio).all():
                raise WorkerError("invalid_audio", "Audio contains non-finite samples", 422)
            span = {"startSeconds": round(start, 6), "durationSeconds": round(len(audio) / sample_rate, 6)}
            if len(audio) < sample_rate * MIN_AUDIO_SECONDS:
                skipped.append({**span, "reason": "too_short"})
                continue
            if float(np.max(np.abs(audio))) < 1e-7:
                skipped.append({**span, "reason": "silent"})
                continue
            segments.append(audio)
            ranges.append(span)
            pcm_hash.update(audio.astype("<f4", copy=False).tobytes())
    if not segments:
        raise WorkerError("silent_audio", "The sampled audio windows contain no usable sound", 422)
    analysis = {"strategy": "uniform-six-windows-v2", "sourceDurationSeconds": round(duration, 6),
                "analyzedDurationSeconds": round(sum(len(audio) for audio in segments) / sample_rate, 6),
                "segments": ranges, "skippedSegments": skipped, "pcmSha256": pcm_hash.hexdigest()}
    return segments, analysis


def decode_audio(payload, sample_rate, config):
    """Compatibility helper for decoder users; inference keeps segment boundaries."""
    import numpy as np
    segments, _ = decode_audio_segments(payload, sample_rate, config)
    return np.concatenate(segments)


class EmbeddingEngine:
    def __init__(self, config):
        self.config = config
        self._models = {}
        self._torch = None
        self._status_lock = threading.Lock()
        self._status = {name: {"state": "unloaded", "error": None} for name in MODELS}
        self._translator_status = {"state": "unloaded", "error": None}
        self._translator = LocalTranslator(config.cache, config.device, WorkerError, self._mark_translator)
        self._vocal_prototypes = {}
        self.gate = threading.BoundedSemaphore(1)
        self.started = time.monotonic()

    def health(self):
        with self._status_lock:
            models = {name: {**spec, **self._status[name],
                            "enabled": name != "muq" or self.config.enable_muq,
                            "capabilities": {"audio": True, "text": name in TEXT_MODELS,
                                             "segments": True, "vocals": name in TEXT_MODELS}}
                      for name, spec in MODELS.items()}
            if not self.config.enable_muq:
                models["muq"]["state"] = "disabled"
            translator = {**TRANSLATOR, **self._translator_status}
        return {
            "ok": True, "service": "navidrome-discovery-embeddings", "version": 3,
            "device": self.config.device, "models": models,
            "translator": translator,
            "capabilities": {"segmentEmbeddings": True, "acousticFeatures": True,
                             "russianTranslation": True, "strictTextTokens": True},
            "decoderAvailable": bool(shutil.which(self.config.ffmpeg) and shutil.which(self.config.ffprobe)),
            "limits": {"audioBytes": MAX_AUDIO_BYTES, "audioSeconds": MAX_AUDIO_SECONDS,
                       "sourceSeconds": MAX_SOURCE_SECONDS, "audioSegments": MAX_SEGMENTS,
                       "textCharacters": 1000, "textTokens": {"clap": 77, "music-clap": 77, "muq": 512},
                       "concurrentInferences": 1},
            "uptimeSeconds": round(time.monotonic() - self.started),
        }

    def _mark(self, name, state, error=None):
        with self._status_lock:
            self._status[name] = {"state": state, "error": error}

    def _mark_translator(self, state):
        with self._status_lock:
            self._translator_status = {"state": state, "error": "Local translator could not be loaded" if state == "error" else None}

    def _runtime(self):
        if self._torch is None:
            cache = self.config.cache.resolve()
            cache.mkdir(parents=True, exist_ok=True)
            # Configure HF before import; no implicit cache writes in the user's home directory.
            os.environ["HF_HOME"] = str(cache)
            os.environ["HF_HUB_CACHE"] = str(cache / "hub")
            os.environ["HF_MODULES_CACHE"] = str(cache / "modules")
            os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
            os.environ["TOKENIZERS_PARALLELISM"] = "false"
            import torch
            import numpy as np
            torch.set_num_threads(self.config.threads)
            torch.manual_seed(0)
            np.random.seed(0)
            if self.config.device == "mps" and not torch.backends.mps.is_available():
                raise WorkerError("device_unavailable", "MPS is not available; select cpu explicitly", 503)
            self._torch = torch
        return self._torch

    def _load(self, name):
        if name not in MODELS:
            raise WorkerError("invalid_model", "Unknown embedding model")
        if name == "muq" and not self.config.enable_muq:
            raise WorkerError("model_disabled", "MuQ is optional; enable its local dependencies and DISCOVERY_ENABLE_MUQ=1", 503)
        if name == "mert-mixed":
            # Same frozen encoder, separate representation contract. Do not duplicate weights.
            self._mark(name, "loading")
            try:
                loaded = self._load("mert")
                self._mark(name, "ready")
                return loaded
            except WorkerError:
                self._mark(name, "error", "The shared MERT encoder could not be loaded")
                raise
        if name in self._models:
            return self._models[name]
        self._mark(name, "loading")
        started = time.monotonic()
        try:
            torch = self._runtime()
            from transformers import AutoModel, ClapModel, ClapProcessor, Wav2Vec2FeatureExtractor
            spec = MODELS[name]
            kwargs = {"revision": spec["revision"], "cache_dir": str(self.config.cache / "hub")}
            if name == "muq":
                from muq_backend import load_muq
                processor, model = load_muq(spec, self.config.cache, self.config.device)
            elif name in ("clap", "music-clap"):
                processor = ClapProcessor.from_pretrained(spec["id"], **kwargs)
                model = ClapModel.from_pretrained(spec["id"], **kwargs)
            else:
                processor = Wav2Vec2FeatureExtractor.from_pretrained(spec["id"], **kwargs)
                # Official custom MERT implementation and weights are fixed to the same commit.
                model = AutoModel.from_pretrained(spec["id"], trust_remote_code=True,
                                                 code_revision=spec["revision"], **kwargs)
            model.eval().to(device=self.config.device, dtype=torch.float32)
            self._models[name] = (processor, model)
            self._mark(name, "ready")
            LOG.info("model_ready model=%s seconds=%.2f", name, time.monotonic() - started)
            return processor, model
        except Exception as exc:
            self._mark(name, "error", "Model could not be loaded; check the worker log")
            LOG.exception("model_load_failed model=%s", name)
            if isinstance(exc, WorkerError):
                raise
            raise WorkerError("model_unavailable", "Model could not be loaded; check the worker log", 503) from exc

    def _result(self, name, vector, started, **extra):
        spec = MODELS[name]
        embedding = normalize(vector)
        if len(embedding) != spec["dimension"]:
            raise WorkerError("invalid_embedding", "The model returned an unexpected dimension", 502)
        return {"model": name, "modelId": spec["id"], "revision": spec["revision"],
                "dimension": len(embedding), "embeddingVersion": spec["embeddingVersion"],
                "embedding": embedding, "elapsedMs": round((time.monotonic() - started) * 1000),
                **extra}

    def _text_vectors(self, texts, name, processor, model):
        tokenizer = processor if name == "muq" else processor.tokenizer
        limit = 512 if name == "muq" else 77
        checked = [checked_inputs(tokenizer, text, limit, WorkerError) for text in texts]
        with self._torch.inference_mode():
            if name == "muq":
                # Upstream pools over all text positions. Single-item inference avoids
                # making a prompt's vector depend on the length of other batch members.
                vectors = self._torch.stack([model(texts=[text])[0] for text in texts]).float().cpu()
            else:
                inputs = tokenizer(texts, return_tensors="pt", padding=True, truncation=False)
                inputs = {key: value.to(self.config.device) for key, value in inputs.items()}
                vectors = model.get_text_features(**inputs).float().cpu()
        return vectors, [count for _, count in checked]

    def embed_text(self, text, name="clap"):
        if not isinstance(text, str) or not text.strip() or len(text) > 1000:
            raise WorkerError("invalid_text", "Text must contain 1 to 1000 characters")
        if name not in TEXT_MODELS:
            raise WorkerError("invalid_model", "Text model must be clap, music-clap or muq")
        if name == "muq" and not self.config.enable_muq:
            raise WorkerError("model_disabled", "MuQ is optional; enable its local dependencies and DISCOVERY_ENABLE_MUQ=1", 503)
        if text_language(clean_text(text)) == "unsupported":
            raise WorkerError("unsupported_language", "Only Russian and English descriptions are supported", 422)
        started = time.monotonic()
        self._runtime()
        normalized, translation = self._translator.normalize(text)
        processor, model = self._load(name)
        vectors, counts = self._text_vectors([normalized], name, processor, model)
        return self._result(name, vectors[0].tolist(), started, modality="text",
                            originalText=text, normalizedText=normalized, tokenCount=counts[0],
                            translation=translation)

    def _vocals(self, vector, name, processor, model):
        if name not in TEXT_MODELS:
            return None
        if name not in self._vocal_prototypes:
            prototypes, _ = self._text_vectors(VOCAL_PROMPTS, name, processor, model)
            prototypes = self._torch.nn.functional.normalize(prototypes, dim=-1)
            self._vocal_prototypes[name] = [normalize(prototypes[:3].mean(dim=0).tolist()),
                                            normalize(prototypes[3:].mean(dim=0).tolist())]
        vocal, instrumental = self._vocal_prototypes[name]
        score = math.fsum(a * (b - c) for a, b, c in zip(normalize(vector), vocal, instrumental))
        return {"score": round(score, 6), "method": "music-text-prototype-cosine-margin-v1",
                "model": name, "confidence": "low", "calibrated": False,
                "meaning": "positive supports vocals; negative supports instrumental; not a probability"}

    def embed_audio(self, payload, name):
        if name not in MODELS:
            raise WorkerError("invalid_model", "Unknown audio model")
        if name == "muq" and not self.config.enable_muq:
            raise WorkerError("model_disabled", "MuQ is optional; enable its local dependencies and DISCOVERY_ENABLE_MUQ=1", 503)
        started = time.monotonic()
        # Initialize dependencies before decoding; decoding precedes expensive model loading.
        self._runtime()
        spec = MODELS[name]
        sample_rate = spec["sampleRate"]
        segments, analysis = decode_audio_segments(payload, sample_rate, self.config)
        processor, model = self._load(name)
        vectors = []
        weights = []
        segment_embeddings = []
        window = sample_rate * (5 if name in MERT_MODELS else 10)
        # Divide each sampled segment into bounded chunks without losing a short
        # trailing fraction or joining waveforms from different track positions.
        with self._torch.inference_mode():
            for audio, span in zip(segments, analysis["segments"]):
                count = math.ceil(len(audio) / window)
                local_vectors, local_weights = [], []
                for index in range(count):
                    chunk = audio[index * len(audio) // count:(index + 1) * len(audio) // count]
                    if len(chunk) < sample_rate * MIN_AUDIO_SECONDS:
                        continue
                    if name == "muq":
                        wave = self._torch.from_numpy(chunk).unsqueeze(0).to(self.config.device)
                        # Upstream pads short clips only once; explicitly repeat to its 10 s window.
                        if wave.shape[-1] < window:
                            wave = wave.repeat(1, math.ceil(window / wave.shape[-1]))[:, :window]
                        vector = model(wavs=wave)[0].float().cpu()
                        weight = len(chunk) / sample_rate
                    else:
                        inputs = (processor(chunk, sampling_rate=sample_rate, return_tensors="pt")
                                  if name in MERT_MODELS else processor(audios=chunk, sampling_rate=sample_rate, return_tensors="pt"))
                        inputs = {key: value.to(self.config.device) for key, value in inputs.items()}
                        if name in MERT_MODELS:
                            if name == "mert-mixed":
                                output = model(**inputs, output_hidden_states=True)
                                hidden = self._torch.stack([output.hidden_states[layer][0]
                                                            for layer in spec["layers"]]).mean(dim=0)
                            else:
                                hidden = model(**inputs).last_hidden_state[0]
                            vector = hidden.mean(dim=0).float().cpu()
                            weight = hidden.shape[0]
                        else:
                            vector = model.get_audio_features(**inputs)[0].float().cpu()
                            weight = len(chunk) / sample_rate
                    vectors.append(vector * weight)
                    weights.append(weight)
                    local_vectors.append(vector * weight)
                    local_weights.append(weight)
                if local_vectors:
                    local = (self._torch.stack(local_vectors).sum(dim=0) / sum(local_weights)).tolist()
                    segment_embeddings.append({**span, "embedding": normalize(local)})
            if not vectors:
                raise WorkerError("audio_too_short", "No usable model input chunks", 422)
            vector = (self._torch.stack(vectors).sum(dim=0) / sum(weights)).tolist()
        features_started = time.monotonic()
        acoustic = {**estimate_tempo(segments, sample_rate),
                    "vocals": self._vocals(vector, name, processor, model)}
        acoustic["elapsedMs"] = round((time.monotonic() - features_started) * 1000)
        return self._result(name, vector, started, modality="audio", sampleRate=sample_rate,
                            durationSeconds=analysis["analyzedDurationSeconds"], analysis=analysis,
                            segmentEmbeddings=segment_embeddings, acousticFeatures=acoustic,
                            audioSha256=hashlib.sha256(payload).hexdigest())


class WorkerHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, config, engine=None):
        self.config = config
        self.engine = engine or EmbeddingEngine(config)
        # Bound socket handler count, including unauthenticated or slow uploads.
        self.connections = threading.BoundedSemaphore(8)
        super().__init__((config.host, config.port), WorkerHandler)

    def process_request(self, request, client_address):
        if not self.connections.acquire(blocking=False):
            try:
                request.sendall(b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            finally:
                self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except Exception:
            self.connections.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.connections.release()


class WorkerHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "DiscoveryWorker/3"

    def setup(self):
        super().setup()
        self.connection.settimeout(self.server.config.read_timeout)

    def log_message(self, fmt, *args):
        # Never log request bodies, tokens, full request targets or query strings.
        pass

    def _json(self, status, payload):
        body = json.dumps(payload, allow_nan=False, separators=(",", ":")).encode()
        self.close_connection = True
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close")
        if status == 429:
            self.send_header("Retry-After", "2")
        self.end_headers()
        self.wfile.write(body)

    def _authorized(self):
        # Browsers must call the authenticated gateway. No CORS or direct origin access.
        if self.headers.get("Origin"):
            raise WorkerError("forbidden_origin", "Use the Navidrome discovery gateway", 403)
        expected = "Bearer " + self.server.config.token
        provided = self.headers.get("Authorization", "")
        if not hmac.compare_digest(provided.encode(), expected.encode()):
            raise WorkerError("unauthorized", "Worker authentication required", 401)

    def _body(self, limit):
        if self.headers.get("Transfer-Encoding"):
            raise WorkerError("unsupported_encoding", "Use a bounded Content-Length body", 400)
        lengths = self.headers.get_all("Content-Length", [])
        if len(lengths) != 1 or not lengths[0].isascii() or not lengths[0].isdecimal():
            raise WorkerError("length_required", "A valid Content-Length is required", 411)
        length = int(lengths[0])
        if length <= 0:
            raise WorkerError("empty_body", "Request body is empty", 400)
        if length > limit:
            raise WorkerError("body_too_large", "Request body exceeds the size limit", 413)
        body = self.rfile.read(length)
        if len(body) != length:
            raise WorkerError("incomplete_body", "Request body was interrupted", 400)
        return body

    def do_GET(self):
        self._handle(False)

    def do_POST(self):
        self._handle(True)

    def _handle(self, post):
        gate = False
        try:
            self._authorized()
            route = urlsplit(self.path)
            if not post and route.path == "/health" and not route.query:
                self._json(200, self.server.engine.health())
                return
            if not post or route.path not in ("/embed/text", "/embed/audio"):
                raise WorkerError("not_found", "Unknown worker endpoint", 404)
            gate = self.server.engine.gate.acquire(blocking=False)
            if not gate:
                raise WorkerError("worker_busy", "Another embedding is running", 429)
            content_type = self.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
            if route.path == "/embed/text":
                if route.query or content_type != "application/json":
                    raise WorkerError("invalid_request", "Use application/json with no query string", 415)
                try:
                    payload = json.loads(self._body(MAX_JSON_BYTES))
                except (ValueError, UnicodeError) as exc:
                    raise WorkerError("invalid_json", "The request body is not valid JSON") from exc
                if not isinstance(payload, dict) or "text" not in payload or set(payload) - {"text", "model"}:
                    raise WorkerError("invalid_request", "Expected a JSON object containing text and optional model")
                if "model" in payload:
                    if not isinstance(payload["model"], str) or payload["model"] not in TEXT_MODELS:
                        raise WorkerError("invalid_model", "Text model must be clap, music-clap or muq")
                    result = self.server.engine.embed_text(payload["text"], payload["model"])
                else:
                    result = self.server.engine.embed_text(payload["text"])
            else:
                query = parse_qs(route.query, keep_blank_values=True)
                if set(query) != {"model"} or len(query["model"]) != 1 or query["model"][0] not in MODELS:
                    raise WorkerError("invalid_model", "Use exactly one known model key")
                if not (content_type.startswith("audio/") or content_type == "application/octet-stream"):
                    raise WorkerError("invalid_content_type", "Send binary audio with an audio/* content type", 415)
                result = self.server.engine.embed_audio(self._body(MAX_AUDIO_BYTES), query["model"][0])
            self._json(200, result)
        except WorkerError as exc:
            self._json(exc.status, {"error": {"code": exc.code, "message": str(exc)}})
        except (socket.timeout, TimeoutError):
            self._json(408, {"error": {"code": "request_timeout", "message": "Request body timed out"}})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception:
            LOG.exception("embedding_request_failed")
            self._json(500, {"error": {"code": "embedding_failed", "message": "Embedding failed; check the worker log"}})
        finally:
            if gate:
                self.server.engine.gate.release()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--warmup", choices=(*MODELS, "translator", "all"),
                        help="Load/download pinned models before listening")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    config = Config.from_environment()
    engine = EmbeddingEngine(config)
    if args.warmup:
        names = [name for name in MODELS if name != "muq" or config.enable_muq] + ["translator"] if args.warmup == "all" else [args.warmup]
        for name in names:
            if name == "translator":
                engine._runtime()
                engine._translator.load()
            else:
                engine._load(name)
    server = WorkerHTTPServer(config, engine)
    LOG.info("listening host=%s port=%s device=%s", config.host, config.port, config.device)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
