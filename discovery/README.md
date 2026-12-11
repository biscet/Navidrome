# Navidrome Discovery: local audio embeddings

This worker runs CLAP and MERT inference, a music-specific CLAP challenger, and
local Russian-to-English translation. MuQ-MuLan is an optional backend.
The authenticated
Navidrome gateway supplies bounded audio bytes from a reference track or a
provider-authorized excerpt. The worker does not access the music library,
Navidrome/Nextcloud databases, external catalog APIs, or arbitrary URLs. Audio is
decoded from a private, temporary file descriptor and is not retained by the worker.

The gateway retrieves a candidate pool, then ranks candidates whose audio can be
analyzed using cosine similarity. This is similarity within that candidate pool;
it is not a pre-indexed embedding search of every track in an external service.
A candidate without an authorized audio excerpt cannot receive an audio
similarity score. Links and any provider-authorized playback remain the gateway's
responsibility.

## Models and representation

| Model | Immutable Hugging Face revision | Embedding | Purpose |
| --- | --- | --- | --- |
| `laion/clap-htsat-unfused` | `8fa0f1c6d0433df6e97c127f64b2a1d6c0dcda8a` | 512 floats | Text-to-audio or audio-to-audio |
| `m-a-p/MERT-v1-95M` | `12af15fef9d0ac838c3f475bfbbf26d2060dd4f5` | 768 floats | Audio-to-audio music similarity |
| `laion/larger_clap_music` (`music-clap`) | `a0b4534a14f58e20944452dff00a22a06ce629d1` | 512 floats | Music text/audio challenger |
| `OpenMuQ/MuQ-MuLan-large` (`muq`, optional) | `2e01c796b71dca71b45251384c04cd7b237c9020` | 512 floats | Music text/audio challenger |
| `mert-mixed` (same MERT checkpoint) | `12af15fef9d0ac838c3f475bfbbf26d2060dd4f5` | 768 floats | Experimental layers 6/9/12 mean |

The worker probes the complete uploaded file. For sources up to 60 seconds it
analyzes consecutive windows covering the audio; for longer tracks it takes six
10-second windows uniformly across the full duration, including the beginning
and end. A 90-second track uses positions 0, 16, 32, 48, 64, and 80 seconds.
At most 60 seconds reach the models. Silent sampled windows are skipped, so a
silent introduction no longer prevents analysis of music later in the track.
The response records every used and skipped window. Source files longer than
30 minutes are rejected explicitly. The gateway must upload complete bytes;
partial Range responses or replacement previews are not the selected track.

CLAP receives mono 48 kHz audio in deterministic windows of at most 10 seconds.
Short audio uses CLAP's repeat padding. Window features are averaged with weights
proportional to their actual duration, then L2 normalized.
CLAP text features use the same projection space and are L2 normalized. Text is
limited to 1000 characters and the original worker's 77-token CLAP contract.
The worker now counts tokens before inference and returns 422 `text_too_long`
instead of silently truncating. This is a conservative service contract, not a
claim that the Hugging Face tokenizer's architectural limit is 77.

Russian text is translated locally with `Helsinki-NLP/opus-mt-ru-en`, fixed to
`fbd6dc73284f95536648512cc21d57f19191961a` (CC-BY-4.0). No cloud model is used.
The response includes the original input, normalized English text, token count,
and translation provenance. No dictionary substitutions or invented musical tags
are used. Non-Russian Cyrillic and other unsupported scripts, incomplete output,
or untranslated Cyrillic produce explicit errors. Latin text is assumed English;
this script check is not a general language detector. Translation can still make
semantic mistakes, so the normalized text should be visible to the caller.
Both translation input and embedding input are checked without truncation.

MERT receives mono 24 kHz audio in chunks of at most 5 seconds. Each chunk uses
the final transformer layer, averaged over time. The global average is weighted
by the number of output frames and L2 normalized. A sampled segment is split
into equal bounded chunks to retain short trailing fractions. Windows from
different positions are never joined into a single model input. This pooling rule is a clear
baseline, not a trained or calibrated recommendation model. Model revisions,
pooling versions, and dimensions must match before vectors are compared. CLAP
and MERT vectors are never compared directly. The response includes
`embeddingVersion` so the gateway can invalidate stale cached embeddings.

The separately named `mert-mixed` experiment averages hidden layers 6, 9, and 12
before time/frame pooling. It shares MERT's resident encoder and uses the distinct
`mert95-layers6-9-12-uniform6x10s-5s-time-mean-l2-v3` contract. It does not alter
the baseline `mert` result and is not assumed to improve recommendation quality.

Current versions are `clap-unfused-uniform6x10s-mean-l2-v2` and
`mert95-last-layer-uniform6x10s-5s-time-mean-l2-v2`. CLAP text responses carry
the current CLAP version too, keeping the audio/text comparison contract aligned.
The gateway must discard v1 vectors computed from the first 15 seconds.
The aggregate CLAP/MERT computation remains unchanged in protocol v3. New models
use `clap-music-uniform6x10s-mean-l2-v2` and
`muq-mulan-uniform6x10s-mean-l2-v2`; their vectors must never be mixed with CLAP's.
MuQ uses 24 kHz, fixed 10-second model windows with repeat padding for short
inputs, and a duration-weighted mean. Text is limited to 512 tokens.

Every audio response also returns normalized embeddings for individual sampled
segments, with their original timestamps. A caller can compare a preview with
individual seed segments instead of comparing only whole-track centroids.
This does not change the original aggregate or repair a limited candidate pool.

`acousticFeatures` contains `tempoBpm` (or null), `tempoConfidence`,
`tempoMethod`, and `vocals` (or null for MERT). Tempo is a bounded spectral-flux
autocorrelation estimate; its confidence measures onset periodicity and agreement
between segments, not the probability of the BPM being correct. Half/double-tempo
ambiguity remains. Sustained tones and clips without enough onsets return null.
The vocal descriptor is a cosine margin between three vocal and three instrumental
text prototypes using the already loaded audio/text model. Positive scores favor
vocals, negative scores favor instrumental. It explicitly reports
`confidence: "low"`, `calibrated: false`, and is **not** a vocal probability or a
verified vocal detector. MERT requests do not load an extra CLAP model.

Inference uses float32, evaluation mode, fixed seeds, and a single inference
slot. CPU is the default; `DISCOVERY_DEVICE=mps` explicitly selects Apple GPU.
An unavailable MPS device produces an error rather than changing device.

Sources: [official CLAP model card](https://huggingface.co/laion/clap-htsat-unfused),
[Transformers CLAP API](https://huggingface.co/docs/transformers/v4.46.3/en/model_doc/clap),
[official MERT model card](https://huggingface.co/m-a-p/MERT-v1-95M).
Both Hugging Face CLAP artifacts are Apache-2.0; MERT-v1-95M and MuQ-MuLan
weights are CC-BY-NC-4.0. This installation is intended
for personal, noncommercial discovery. The official MERT custom Python code is
loaded with `trust_remote_code=True` at the exact pinned revision above.

## Installation

Use Python 3.12 and ffmpeg/ffprobe with the seekable `fd:` protocol (tested with
FFmpeg 8). Install both tools on the host.

```sh
cd discovery
python3.12 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python -m unittest -v test_worker.py
```

Keep a random token of at least 24 characters in a file readable only by the
service owner. Configure it as `DISCOVERY_WORKER_TOKEN` in both the gateway and
worker environments. Do not send this token to the browser. Tokens, model cache,
and local launchd files belong in the ignored `.runtime/` directory;
`.runtime/worker-token` and any plist containing the token should have mode 600.

| Environment variable | Default |
| --- | --- |
| `DISCOVERY_WORKER_TOKEN` | Required, at least 24 characters |
| `DISCOVERY_WORKER_HOST` | `127.0.0.1`; only IPv4 loopback is allowed |
| `DISCOVERY_WORKER_PORT` | `9471` |
| `DISCOVERY_DEVICE` | `cpu` (`mps` is opt-in) |
| `DISCOVERY_MODEL_CACHE` | Absolute `discovery/.cache/huggingface` |
| `DISCOVERY_TORCH_THREADS` | `4` |
| `DISCOVERY_FFMPEG` | `ffmpeg` from `PATH` |
| `DISCOVERY_FFPROBE` | `ffprobe` from `PATH` |
| `DISCOVERY_AUDIO_TMP` | Absolute `discovery/.runtime/audio-tmp` |
| `DISCOVERY_ENABLE_MUQ` | `0`; set `1` only after installing the optional dependencies |

The worker
sets Hugging Face's hub and custom-code caches under that directory before
importing model libraries. The worker rejects cache and temporary paths under `/data`, `/music`, and any
additional directories listed in `DISCOVERY_PROTECTED_ROOTS` (colon-separated on Unix). Only the fixed public models listed here can be loaded;
there is no user-supplied model ID, file path, or URL parameter.

After setting the environment, run `.venv/bin/python worker.py`. Models load on
first use, then remain resident. `--warmup all` loads/downloads both before
listening (including translation; optional MuQ is skipped unless enabled).
`--warmup music-clap` and `--warmup translator` target a single new model.
First use needs network access to Hugging Face and takes longer than
subsequent requests; cached inference is local. A cold request can take minutes,
so the gateway should use a suitable inference timeout and surface loading state.

## HTTP protocol

Every route requires `Authorization: Bearer <worker token>`. Requests with an
`Origin` header are rejected: browsers use the Navidrome gateway. The worker
does not provide CORS. Error bodies are `{ "error": { "code": "...",
"message": "..." } }`.

- `GET /health`: protocol version 3, process status, decoder availability, device,
  capabilities, translation readiness, limits, and each
  model's `unloaded`, `loading`, `ready`, or `error` state. `ok: true` means the
  process is serving; check model state and `decoderAvailable` for readiness.
  Optional MuQ reports `enabled: false, state: "disabled"` by default.
- `POST /embed/text`: `Content-Type: application/json`, body
  `{ "text": "dark atmospheric techno", "model": "music-clap" }`;
  `model` is optional, defaults to `clap`, and accepts `clap`, `music-clap`, `muq`.
- `POST /embed/audio?model=clap`, `?model=mert`, `?model=music-clap`, `?model=muq`,
  or experimental `?model=mert-mixed`: binary body with an `audio/*`
  or `application/octet-stream` content type. No multipart or URL input.

All POST bodies require one valid `Content-Length`; chunked encoding is not
accepted. JSON is capped at 8 KiB, audio at 32 MiB. ffprobe and all ffmpeg window
decodes share a 30-second wall-clock deadline. Only `fd` and `pipe` input
protocols and a fixed list of audio container demuxers are allowed. Playlists,
concat inputs, network URLs, filesystem paths, and symlink references cannot be
resolved by uploaded content. The allowed containers are WAV, MP3, FLAC, Ogg,
AAC, MOV/M4A, Matroska/WebM, AIFF, APE, WavPack, and ASF.

The bytes go into an unlinked Unix `TemporaryFile` under `.runtime/audio-tmp`;
ffprobe/ffmpeg receive its already-open descriptor as seekable stdin, never a
path. It is closed after decoding on both success and failure, and disappears
when the process exits. This also supports M4A indexes at the end of the file.
The temporary directory is rejected if it resolves under protected data paths.
See the [FFmpeg fd protocol documentation](https://ffmpeg.org/ffmpeg-protocols.html#fd).
Invalid, entirely silent, or shorter-than-0.25-second audio returns 422; unreadable
durations are rejected instead of falling back to the first few seconds.

One inference is admitted at a time. A second request returns 429
`worker_busy` and `Retry-After: 2`; it should be retried by the gateway's queue.
The worker caps concurrent HTTP connections at 8, times out body reads after 30
seconds, and closes each connection after responding. Model loading failures
return 503, with a non-sensitive error in health and details in the worker log.

Successful responses contain `model`, `modelId`, `revision`, `embeddingVersion`,
`dimension`, `embedding`, `modality`, and `elapsedMs`. Audio adds `sampleRate`,
`durationSeconds`, and `audioSha256` (of the exact uploaded bytes). Audio also
adds `analysis` with `strategy`, `sourceDurationSeconds` (probed container/stream
duration, which can be approximate for some formats), `analyzedDurationSeconds`,
`segments` and `skippedSegments` (start, actual duration, and skip reason), and
`pcmSha256` of the concatenated analyzed mono float32 little-endian samples at
the returned sample rate. `durationSeconds` remains a compatibility alias for
the total analyzed duration. Hashes bind the result to the actual payload and
decoded samples; they are provenance, not an acoustic fingerprint. Embeddings are
finite unit-length vectors, so their dot product is cosine similarity. Cosine
scores are not probability or percentage confidence.

Text responses additionally include `originalText`, `normalizedText`,
`tokenCount`, `translation` (`applied`, source/target language, model ID, revision).
Audio adds `segmentEmbeddings: [{startSeconds, durationSeconds, embedding}]`
and `acousticFeatures`, including descriptor `elapsedMs`.

## Optional MuQ installation

`muq_backend.py` pins both nested dependencies rather than allowing the upstream
constructor to follow mutable model names:

- `OpenMuQ/MuQ-large-msd-iter` at `0562a57814f6f8bbd9fdea0a25921a2fce1a841a`.
- `FacebookAI/xlm-roberta-base` at `e73636d4f797dec63c3081bb6ed5c7b0bb3f2089`.

Only these snapshots are supplied to the constructor, and the fixed outer
checkpoint is loaded with `torch.load(weights_only=True)` and strict state keys.
The requirements pin MuQ's direct dependencies, including matching
`torchaudio==2.8.0` / `torchvision==0.23.0`, while preserving Torch 2.8.0 and
Transformers 4.46.3. Install with `pip install -r requirements.txt`, then set
`DISCOVERY_ENABLE_MUQ=1`; the model remains lazy unless warmed explicitly.
Keep MuQ disabled if dependency resolution or an isolated inference test fails.
MPS compatibility and peak memory for MuQ have not been validated.
No Windows GPU switching is part of this worker.

Sources: [official musical CLAP](https://huggingface.co/laion/larger_clap_music),
[official MuQ implementation](https://github.com/tencent-ailab/MuQ),
[local translation model](https://huggingface.co/Helsinki-NLP/opus-mt-ru-en).
