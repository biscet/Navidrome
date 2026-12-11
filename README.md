![Navidrome](media/navidrome.svg)

# Navidrome Studio

English · [Русский](README.ru.md) · [Upstream v0.62.0](https://github.com/navidrome/navidrome/tree/v0.62.0) · [GPLv3](LICENSE)

Navidrome Studio is an independently maintained fork of [Navidrome](https://github.com/navidrome/navidrome) for browsing your music library, finding new music by sound, and controlling playback from another browser. The Studio interface includes Russian labels. Bring your own music directory and, for the optional integrations, your own provider accounts.

<a id="what-the-fork-adds"></a>

## What’s new in Navidrome Studio

### Library and playback order

- **Playing a sorted list.** Filter Songs by genre, sort by title and double-click a song on desktop. Playback starts there and follows the same order across pages. Playlists preserve repeated entries, so starting the second copy of a song starts at that position. With Smart Queue enabled, choosing a row in Songs uses that one song to start recommendations.
- **Shuffle and repeat.** Turning shuffle on during playback mixes only the tracks ahead. Turning it off restores their saved order. Repeat one and repeat all work independently of shuffle. You can move or remove one upcoming copy of a song even when it appears several times.
- **Smart Queue.** Studio ranks tracks from your selected libraries using server suggestions, artist, genre and mood. When matches are scarce, it also checks your playlists for songs that appear alongside the current track. Tempo, year, favorites and ratings help order related tracks. Each batch allows one track per known album and up to two per artist, and alternates artists when possible. Studio skips tracks already queued or played in the last 80 queue positions. If no related tracks turn up, the player labels its fallback picks as library selections. [Smart Queue ranking](ui/src/studio/recommendations.js)
- **Browsing and editing.** The desktop sidebar includes a search across songs, albums and artists in the selected libraries. Song tables have configurable columns, Shift selects a range, and Ctrl or Cmd selects individual rows. To move tracks in an editable playlist after sorting by a column, choose «Порядок плейлиста» to return to its saved order.
- **Album roulette.** Each available album in the selected libraries has the same chance of winning, regardless of track count. Studio then shuffles that album’s playable tracks.
- **Player and devices.** The mobile and desktop players offer full-screen artwork, lyrics and the queue. Open «Устройства» on two browsers signed into the same account to pause, resume, seek, change volume or edit the remote queue. To continue on your phone from a paused computer, tap «Здесь» beside the computer and confirm «Перенести». Keep the source browser open until the transfer finishes.

### Music discovery by sound

- **Search by description, track or passage.** Describe a sound in English or Russian, choose a library track, or mark 1–120 seconds on its waveform. For tracks longer than a minute, the worker samples six 10-second windows across the recording and skips silent windows. CLAP supports text and audio, MERT compares audio, and Music-CLAP and optional MuQ offer other models.
- **How results are sorted.** When comparing a reference track with a preview, 65% of the audio score comes from their overall similarity and 35% from matching passages when both have segment data. Hybrid search combines the positions in the CLAP and MERT lists using weighted reciprocal rank fusion. Catalog rank, tempo or vocal preferences and past likes can refine the order. Results with analyzed audio appear ahead of catalog-only matches. [Discovery ranking code](deploy/discovery-ranking.mjs)
- **Diversity and repeats.** The close, balanced and explore settings allow up to four, three and one result per artist respectively, with at most two per known album by that artist. Balanced and explore also downrank tracks that sound like earlier picks. Studio merges duplicate catalog entries, skips disliked tracks, and by default hides library tracks and results shown in the past 30 days.
- **Depth and filters.** Fast, balanced and deep searches analyze up to 24, 64 and 120 recordings and return up to 12, 24 and 36 results respectively. The «Без слов» filter includes only tracks whose analyzed preview the model judged instrumental. Searches continue while you browse. You can revisit results and save favorites.
- **Catalogs and listening.** Deezer supplies candidates and previews. ListenBrainz and optional Last.fm expand the search. Spotify can add links to matching recordings or play full tracks through its Web Playback SDK with your own app and an eligible account. Auditioning a result pauses library playback and keeps your queue and position.

### Lyrics and imports

The optional local tools can fetch synchronized lyrics from LRCLIB or import selected tracks through spotDL. Lyrics lookup tries the track metadata first. If that lookup misses, it searches by artist and title and picks the closest duration within a two-second tolerance by default. A dry run lets you review the outcome before writing lyrics. The tools profile has write access to this installation’s data and music.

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
