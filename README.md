![Navidrome](media/navidrome.svg)

# Navidrome Studio

English · [Русский](README.ru.md) · [Upstream v0.62.0](https://github.com/navidrome/navidrome/tree/v0.62.0) · [GPLv3](LICENSE)

Navidrome Studio is an independently maintained fork of [Navidrome](https://github.com/navidrome/navidrome) for browsing your music library, finding new music by sound, and controlling playback from another browser. The Studio interface includes Russian labels. Bring your own music directory and, for the optional integrations, your own provider accounts.

<a id="what-the-fork-adds"></a>

## What’s new in Navidrome Studio

### Library and playback order

| Feature | How it works |
| --- | --- |
| Interface and navigation | Studio uses a dark theme by default. On a phone, the main sections are in the bottom navigation. Going back to a list restores its scroll position. |
| Accessibility | With reduced motion enabled in the operating system, Studio skips page transitions and shortens the album roulette spin. Screen readers can announce the current search stage and, when available, how many recordings have been processed. |
| Home and Listen | Home lists albums by date added, newest first. Listen brings together recently played albums, new additions and a daily album selection («На другой волне»). Shuffle All on this screen picks up to 40 random songs. Artists and playlists can be browsed as cover grids or tables. |
| Playing a sorted list | Filter Songs by genre, sort by title and double-click a song on desktop. Playback starts there and follows the same order across pages. Playlists preserve repeated entries, so starting the second copy of a song starts at that position. With Smart Queue enabled, choosing a row in Songs uses that one song to start recommendations. |
| Shuffle and repeat | Turning shuffle on during playback mixes only the tracks ahead. Turning it off restores their saved order. Repeat one and repeat all work independently of shuffle. You can move or remove one upcoming copy of a song even when it appears several times. |
| Smart Queue | Studio ranks tracks from your selected libraries using server suggestions, artist, genre and mood. When matches are scarce, it also checks your playlists for songs that appear alongside the current track. Tempo, year, favorites and ratings help order related tracks. Each batch allows one track per known album and up to two per artist, and alternates artists when possible. Studio skips tracks already queued or played in the last 80 queue positions. If no related tracks turn up, the player labels its fallback picks as library selections. [Smart Queue ranking](ui/src/studio/recommendations.js) |
| Browsing and editing | The desktop sidebar includes a search across songs, albums and artists in the selected libraries. Song tables have configurable columns, Shift selects a range, and Ctrl or Cmd selects individual rows. To move tracks in an editable playlist after sorting by a column, choose «Порядок плейлиста» to return to its saved order. |
| Working with track lists | On a phone, choose «Выбрать песни» from a track’s menu to select several rows. In selection mode, «Выбрать страницу» selects all available songs on that page. On an album or playlist page, Play Next and Add to Queue act on the whole collection, including tracks beyond the current page. |
| Keyboard and drag-and-drop | In a desktop song table, Space toggles selection on the focused row, Enter plays it and Escape clears the selection. Drag a selected row onto an editable playlist in the sidebar to add the whole selection. |
| Album roulette | Each available album in the selected libraries has the same chance of winning, regardless of track count. Studio then shuffles that album’s playable tracks. |

### Player controls

| Feature | How it works |
| --- | --- |
| Returning to playback | Reloading shows the current track from the restored queue and waits for you to press Play. You can seek while paused and resume from the new position. In browsers that support Media Session, system media controls show the current title and artwork, including when you audition a discovery result. |
| Automatic continuation | When two or fewer tracks remain ahead, Smart Queue starts looking for the next batch. Enabling repeat suspends recommendations. Turning Smart Queue off removes only upcoming recommendations, so tracks you added yourself stay in the queue. |
| Player and devices | The mobile and desktop players offer full-screen artwork, lyrics and the queue. Sign into both browsers with the same account. Select the computer in the phone’s «Устройства» menu to pause, resume, seek, change volume or edit the remote queue. To continue on your phone from a paused computer, tap «Здесь» beside the computer and confirm «Перенести». Keep the source browser open until the transfer finishes. A phone with an empty queue can control a playing browser tab in the background. If the connection drops, Studio retries automatically. |
| What moves between devices | For queues of up to 300 entries, Studio transfers the order, the selected occurrence of the track, the playback position, shuffle and repeat. It tells the source to stop after playback starts on the destination. Queues longer than 300 entries stay on the source device. You can still use the phone to pause the current track or change its volume. [Queue transfer code](ui/src/playback/localPlayer.js) |

### Music discovery by sound

| Feature | How it works |
| --- | --- |
| Search by description, track or passage | Describe a sound in English or Russian, choose a library track, or mark 1–120 seconds on its waveform. For tracks longer than a minute, the worker samples six 10-second windows across the recording and skips silent windows. CLAP supports text and audio, MERT compares audio, and Music-CLAP and optional MuQ offer other models. [Discovery models and inference](discovery/README.md) |
| Preparing a search | Choose «Взять текущий трек» to use your current library song, even while a discovery preview is playing. The waveform editor accepts start and end times to the hundredth of a second and lets you audition just that passage. Automatic genre selection uses the sound of the passage to find catalog candidates. For text searches you can specify genre, mood, tempo, instrument and vocals. Russian descriptions are translated into English locally before audio matching. |
| Genre tags and presets | A whole-track search starts with the first usable genre tag, skipping placeholders such as “Unknown”. For example, Deep House selects the House option, while a custom tag such as Dubstep stays available by name. Text search offers four editable presets. The Jazz preset starts with piano, a warm mood and a moderate tempo. |
| Building the candidate list | Before comparing audio, Studio takes turns drawing from genre sources and lists of related artists or recordings. A genre you enter gets priority, and tracks with available previews are selected first. Fast, balanced and deep searches select up to 72, 200 and 400 candidates respectively. [Candidate selection](deploy/discovery-providers.mjs) |
| How results are sorted | When comparing a reference track with a preview, 65% of the audio score comes from their overall similarity and 35% from matching passages when both have segment data. Hybrid search combines the positions in the CLAP and MERT lists using weighted reciprocal rank fusion. Catalog rank, tempo or vocal preferences and past likes can refine the order. Results with analyzed audio appear ahead of catalog-only matches. [Discovery ranking code](deploy/discovery-ranking.mjs) |
| Diversity and repeats | The close, balanced and explore settings allow up to four, three and one result per artist respectively, with at most two per known album by that artist. Balanced and explore also downrank tracks that sound like earlier picks. Studio merges duplicate catalog entries, skips disliked tracks, and by default hides library tracks and results shown in the past 30 days. |
| Depth and filters | Fast, balanced and deep searches analyze up to 24, 64 and 120 recordings and return up to 12, 24 and 36 results respectively. The «Без слов» filter includes only tracks whose analyzed preview the model judged instrumental. Searches continue while you browse. You can revisit results and save favorites. |
| Catalogs and listening | Deezer supplies candidates and previews. ListenBrainz and optional Last.fm expand the search. Spotify can add links to matching recordings or play full tracks through its Web Playback SDK with your own app and an eligible account. Previews run for up to 30 seconds. Auditioning a result pauses library playback and keeps your queue and position. Spotify playback stops at the end of the selected song. If you move playback to another Spotify device, Studio releases control and the other device keeps playing. [Spotify configuration](deploy/spotify-playback.README.md) |
| Revisiting a find | The «Понравилось» tab lists your most recent likes first. Open a find’s source to see the reference track or description, the selected interval, model and settings saved for that search. You can undo the «Уже знаю» and «Не подходит» ratings on the results screen. An indicator beside «Открывать» shows when a search is running or its results are ready. If a saved find’s preview link has expired, Studio asks Deezer for a fresh link to the same recording. |
| Repeat searches and ranking evaluation | Repeat searches can reuse a preview’s saved audio analysis when the model version and preview data are compatible. The offline evaluator compares saved rankings against human judgments. It reports Precision@K, Recall@K and NDCG@K alongside artist diversity and the share of results with analyzed audio. [How to compare two rankings](deploy/discovery-evaluation.README.md) |

### Lyrics and imports

| Feature | How it works |
| --- | --- |
| Local tools | The optional local tools can fetch synchronized lyrics from LRCLIB or import selected tracks through spotDL. The tools profile has write access to this installation’s data and music. |
| Lyrics lookup and sync | Lyrics lookup tries the track metadata first. If that lookup misses, it searches by artist and title and picks the closest duration within a two-second tolerance by default. A dry run lets you review the outcome before writing lyrics. Lyrics sync lets you limit the number of songs per run and processes only entries with empty lyrics by default. |
| LRC timestamps | If an LRC line has several timestamps, lyrics sync creates an entry at each one. A repeated chorus thus appears in chronological order with the verses. The import also preserves the file’s timing offset and language tag. |
| spotDL import | For spotDL, paste a Spotify link, optionally prepare previews and select the songs to import. Choose M4A or FLAC in the interface. If the chosen format fails for a track, the tool tries MP3 by default and logs the format it saved. |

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
