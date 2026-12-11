# Running Navidrome Studio

[Installation in English](../README.md) · [Установка на русском](../README.ru.md)

The public Studio gateway serves the UI, proxies Navidrome and forwards playback WebSocket upgrades to the Go server. Point clients and reverse proxies at the Studio port (4533 by default). Navidrome's internal port 4532 belongs to the gateway.

## Access from another device

Complete first-user setup on the host. For use on a trusted LAN, set `STUDIO_BIND` in `.env` to the server's LAN address and reapply Compose. Open the same address and port on each device. For HTTPS, keep the default loopback binding and use a reverse proxy on the host with a name and certificate trusted by both devices. A minimal Caddy site looks like this:

```caddyfile
music.example.org {
    reverse_proxy 127.0.0.1:4533
}
```

Replace the example domain with yours. Caddy forwards the HTTP upgrade for the device selector. Sign in under the same Navidrome account on both devices. Spotify user playback also requires the exact HTTPS origin and callback registered in your Spotify app. [Spotify setup](spotify-playback.README.md)

## Discovery

The gateway authenticates the Navidrome user, requests candidates from catalog APIs, fetches available audio previews, and calls the local worker to score them. A library-track query uses the current user's Subsonic access. A fragment query uses the selected audio window. Likes, dislikes, seen results and candidate embeddings use the Discovery cache volume.

| Setting in the Compose environment | Purpose |
| --- | --- |
| `DISCOVERY_WORKER_TOKEN` | Shared random value for the gateway and worker. Generate at least 24 characters. |
| `DISCOVERY_WORKER_URL` | Defaults to `http://127.0.0.1:9471` for the Compose worker. For a native worker on Docker Desktop, set `http://host.docker.internal:9471` and start the gateway without the Discovery profile. |
| `DISCOVERY_TORCH_THREADS` | CPU threads used by the Compose worker. |
| `DISCOVERY_ENABLE_MUQ` | Set to `1` to enable the additional MuQ model. Weights are loaded on demand. |
| `DISCOVERY_LASTFM_API_KEY` | Enables Last.fm for additional candidates. |
| `DISCOVERY_LISTENBRAINZ_ENABLED` | Set to `0` to disable ListenBrainz. |
| `DISCOVERY_SPOTIFY_CLIENT_ID`, `DISCOVERY_SPOTIFY_CLIENT_SECRET` | Enable Spotify catalog lookup. Keep the secret stable to decrypt saved playback connections. |
| `DISCOVERY_SPOTIFY_ORIGINS` | Exact public HTTPS origin(s) allowed for user playback. Register each origin's `/api/discovery/spotify/callback` in Spotify. |

With the Discovery profile running, check worker readiness from inside its container:

```sh
docker compose -f compose.fork.yaml exec discovery python -c 'import json, os, urllib.request as u; r = u.Request("http://127.0.0.1:9471/health", headers={"Authorization": "Bearer " + os.environ["DISCOVERY_WORKER_TOKEN"]}); print(json.load(u.urlopen(r))["models"])'
```

The worker needs network access for its initial model downloads. Models and decoded temporary audio stay on the worker. A ready server can report unloaded models before the first search. [Model revisions and audio limits](../discovery/README.md)

## Persistent data

| Location | Contents |
| --- | --- |
| `MUSIC_DIR` | Your music. Navidrome mounts it read-only. The optional spotDL tool can write imports here. |
| `data` volume | Navidrome database and server state. |
| `discovery-cache` volume | Gateway cache, user feedback and encrypted Spotify refresh credentials. |
| `discovery-models` volume | Downloaded model weights, shared between restarts of the Compose worker. |

The optional lyrics/import web tool listens on a host loopback port and has no separate login. Run it on a trusted host. Lyrics sync offers a dry run before writing. To stop the stack and preserve its volumes, use `docker compose -f compose.fork.yaml --profile discovery --profile tools down`.
