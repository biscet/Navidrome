![Navidrome](media/navidrome.svg)

# Navidrome Studio

English · [Русский](README.ru.md) · [Upstream v0.62.0](https://github.com/navidrome/navidrome/tree/v0.62.0) · [GPLv3](LICENSE)

Navidrome Studio is an independently maintained fork of [Navidrome](https://github.com/navidrome/navidrome) for browsing your music library, finding new music by sound, and controlling playback from another browser. The Studio interface includes Russian labels. Bring your own music directory and, for the optional integrations, your own provider accounts.

## What the fork adds

| Feature | How it works |
| --- | --- |
| Library and player | A desktop sidebar, mobile player, album roulette, configurable song columns, multi-select, playlist reordering, full-screen artwork, lyrics and queue. Playback follows the album, playlist or list you started from. |
| Smart queue | Continue from the current track using server recommendations and library metadata such as artist, genre and mood. The player shows how it selected the next tracks. |
| Devices | Open Studio on a phone and computer under the same Navidrome account. The device selector can pause, resume, seek, change volume, edit the remote queue or transfer playback. To continue from a paused position on the phone, open «Устройства», tap «Здесь» beside the computer and confirm «Перенести». Keep the source browser open until handoff. |
| Find new music | Describe a sound in English or Russian, choose a track, or select a fragment on its waveform. The local worker compares the reference with audio previews from external catalog candidates. CLAP supports text and audio, MERT compares audio, and hybrid search combines their scores. Music-CLAP and optional MuQ add other representations. |
| Discovery controls | Set the search depth, filter for instrumental music, exclude known or previously shown tracks and adjust diversity. Search can continue while you browse. Save likes, revisit results and play available previews. |
| Catalogs and playback | Deezer supplies candidates and previews. ListenBrainz and optional Last.fm expand candidate discovery. Spotify can add matching track links. With your own Spotify app and an eligible account, the Web Playback SDK plays full tracks. |
| Lyrics and imports | A separate local web tool can fetch synchronized lyrics from LRCLIB and import selected tracks through spotDL. The tools profile has write access to this installation's data and music. |

[Discovery models and inference](discovery/README.md) · [Spotify configuration](deploy/spotify-playback.README.md) · [Offline ranking evaluation](deploy/discovery-evaluation.README.md)

## Build and run

Install Docker with Compose v2. From a fresh checkout, create your settings and set `MUSIC_DIR` in `.env` to an existing music directory, or put music in `./music`.

```sh
git clone https://github.com/biscet/Navidrome.git
cd Navidrome
cp .env.example .env
mkdir -p music
docker compose -f compose.fork.yaml up -d --build
curl -fsS http://127.0.0.1:4533/ping
```

Open [Studio](http://127.0.0.1:4533/app/) and create the first administrator. The image builds the patched UI, Go server and Node gateway from this checkout. Compose keeps the database and Discovery history in named volumes. For access from your phone, configure the LAN endpoint described in the [deployment guide](deploy/README.md).

### Enable local AI music discovery

1. Generate a token with `openssl rand -hex 32`. Put the result in `DISCOVERY_WORKER_TOKEN` in your local `.env`.
2. Run `docker compose -f compose.fork.yaml --profile discovery up -d --build`. This adds the CPU worker to Studio's network namespace. The worker listens on loopback and downloads model weights on first use to a persistent volume.
3. Open **Открывать**, pick a text search and describe the sound. The first request can take several minutes. Deezer and ListenBrainz work without provider keys. Enter your own keys in `.env` to enable Last.fm or Spotify, then reapply the Compose command.

Discovery sends catalog searches to external providers and downloads previews for local analysis. Coverage depends on provider availability. The worker supports CPU and an optional native macOS MPS configuration. [Worker setup and model licenses](discovery/README.md)

### Optional lyrics and import tools

Run `docker compose -f compose.fork.yaml --profile tools up -d --build`. Open the [lyrics tool](http://127.0.0.1:4590/lyrics) or [spotDL import](http://127.0.0.1:4590/spotdl). Use both `--profile discovery` and `--profile tools` to start everything.

## Verify from source

Use Node 24, Go 1.26 or later and FFmpeg on the path. The Python tests use the worker environment described above.

```sh
(cd ui && npm ci && npm run build && npm test)
node --test deploy/*.test.mjs
go test -race -tags=sqlite_fts5 ./core/playback ./server/playbackapi
(cd discovery && .venv/bin/python -m unittest test_worker.py)
```
