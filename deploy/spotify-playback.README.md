# Spotify user playback backend

This module connects a Navidrome user and browser to the user's Spotify account.
It manages OAuth and playback commands. Spotify audio stays in the official Web
Playback SDK; this backend does not download it or use it for CLAP/MERT inference.
The catalog-only `discovery-spotify.mjs` integration has a separate purpose.

## Integration contract

```js
const spotifyPlayback = createSpotifyPlayback({
  fetchImpl, clientId, clientSecret, cacheDir, allowedOrigins,
})

// Route the exact callback before Navidrome header authentication. It has its own
// state, browser cookie, origin and PKCE checks; normal browser redirects have no
// X-ND-Authorization header.
if (url.pathname === '/api/discovery/spotify/callback')
  return spotifyPlayback.handle(req, res)

// Authenticate every other Spotify route upstream first, then pass its stable uid.
const { owner, authorization } = await authenticateNavidrome(req)
if (await spotifyPlayback.handle(req, res, { owner, authorization })) return true
```

The factory returns `{ handle }`. `handle` resolves to `true` for handled
`/api/discovery/spotify` paths and `false` outside that prefix. `authorization` is
accepted for compatibility and is never sent to Spotify or stored. The caller
must derive `owner` from successful upstream authentication, never from a request
body, URL parameter or unverified JWT.

| Route | Request | Successful JSON response |
| --- | --- | --- |
| `GET /status` | Authenticated Navidrome request | `{ configured, connected, redirectUri, expiresAt?, reason? }` |
| `POST /authorize` | Empty body or JSON `{}` | `{ authorizeUrl }` |
| `POST /token` | Empty body or JSON `{}` | `{ accessToken, expiresIn }` |
| `POST /play` | JSON `{ deviceId, spotifyUri }` | `{ ok: true }` |
| `DELETE /disconnect` | No body | `{ ok: true }` |

Paths in the table are relative to `/api/discovery/spotify`. All JSON responses
have `Cache-Control: no-store`. Errors are `{ error: "stable_reason" }`, with an
HTTP error status, and never include upstream response text or credentials.

`connected` means this browser/user has a saved connection. Its current Premium
entitlement and refresh-token validity may change after login; token/play errors
report those changes. An `invalid_grant` refresh response removes the local
connection and returns `spotify_reconnect_required`.

`POST /play` accepts only `spotify:track:<22 alphanumeric characters>` and a
bounded device ID. It sends `PUT /v1/me/player/play?device_id=...` with one URI.
It does not change playlists, follow artists, transfer another device's playback
or download audio. A Spotify 401 triggers exactly one refresh/retry. A missing
SDK device returns `spotify_device_unavailable`; forbidden playback returns
`spotify_playback_forbidden` and Spotify rate limiting returns
`spotify_rate_limited`. A 204 command response confirms Spotify accepted the
command; actual audible playback still needs SDK/device verification.

## Browser flow and configuration

The existing environment defaults are `DISCOVERY_SPOTIFY_CLIENT_ID`,
`DISCOVERY_SPOTIFY_CLIENT_SECRET` and `DISCOVERY_CACHE`. `clientSecret` is required
as the server-side encryption secret. The OAuth exchanges use the documented
PKCE flow with `client_id`; the secret is not sent to the browser.

`DISCOVERY_SPOTIFY_ORIGINS` accepts a comma/space-separated list of exact HTTPS
origins. Set it to the public address of your Studio installation, for example
`https://music.example.org`. Register the matching redirect URI in your Spotify app:

```text
https://music.example.org/api/discovery/spotify/callback
```

If you serve more than one origin, register each callback separately. OAuth state
is bound to the exact origin that initiated the login.

Mutating requests must send an `Origin` matching the allowed request origin. No
CORS permissions are emitted. The reverse proxy must preserve the public `Host`
or set trusted `X-Forwarded-Host` and `X-Forwarded-Proto: https`; strip untrusted
incoming forwarding headers at the edge. Missing `Origin` is accepted only for
read-only status and the OAuth callback navigation.

Open the authorize URL in a popup. The browser receives a random host-only
`__Host-nd-spotify-browser` session cookie with `HttpOnly; Secure; SameSite=Lax;
Path=/`. OAuth state lasts ten minutes, is one-use and is bound to this cookie,
the authenticated owner and the exact origin. PKCE uses a random verifier and
S256. State/verifier never go into browser storage. A server restart expires any
unfinished login; simply begin a fresh authorization.

The public callback responds with a CSP-protected HTML page. After successful
token exchange, a valid `/v1/me` response and successful credential persistence,
it sends this message to the **exact originating origin** and closes. Explicit
Free/Open profiles are rejected. Updated Development Mode responses omit the
deprecated `product` field; absence means subscription unknown, not Free. A
successful OAuth connection does not claim verified playback entitlement: the
SDK's `account_error` and Spotify playback API remain authoritative for Premium.

```js
{ type: 'navidrome-spotify-auth', success: true }
// Or: { type: 'navidrome-spotify-auth', success: false, error: 'stable_reason' }
```

The opener must check `event.origin`, `event.source === popup` and `event.data.type`,
then fetch status itself. Unknown or expired states never authenticate anyone.
Keep the SDK access token in memory and obtain it through authenticated
`POST /token` when the SDK asks; do not persist it to localStorage/sessionStorage.

Scopes are limited to `streaming user-read-email user-read-private
user-modify-playback-state`. Every SDK listener needs Spotify Premium. A
development-mode app also needs the app owner's Premium subscription and the
listener on the application's allowlist. No genuine Spotify account login or
audible playback was performed by the offline tests.

## Storage and bounds

Each owner/browser pair has a separate file beneath
`<cacheDir>/spotify-playback/<sha256-binding>.json`, created with mode `0600`.
Refresh credentials use AES-256-GCM with a fresh nonce and an HKDF key derived
from server secret, client ID and the owner/browser binding. Authenticated
associated data binds the ciphertext to its filename. Access tokens live only in
server memory. Files are written to unique temporary files then renamed;
per-binding locks serialize refresh, callback and disconnect operations. Failed
writes do not replace the previous record or report a successful connection.
Changing the server secret/client ID requires a fresh Spotify login. Keep the
secret outside the token-cache backup; encryption does not protect against a
compromised running server that already holds the key.

Disconnect removes only this owner/browser's local refresh credentials and
pending authorization. It neither revokes Spotify-wide consent nor stops other
Spotify devices. An access token already handed to the SDK remains subject to
Spotify's normal expiry; the frontend should disconnect its SDK player too.
Because the binding uses a browser session cookie, deleting cookies or ending a
non-restored browser session requires a fresh login; another PC gets its own
connection. Lost-cookie records do not grant access to a new browser.

Bounds: request JSON 4 KiB, request-body timeout 10 seconds, Spotify response
64 KiB, Spotify fetch timeout 10 seconds with redirects rejected, 60 requests
per owner/minute and 10 authorizations per owner/minute. There are at most 1,000
pending states, 1,000 cached access tokens and 2,000 active rate buckets. Tokens
refresh 45 seconds before expiry; simultaneous requests share the serialized
refresh. Spotify can expire or revoke refresh tokens, handled by reauthorization.

## Verification and primary references

```sh
node --test deploy/spotify-playback.test.mjs
```

Tests use mock Spotify responses and isolated temporary directories. They cover
owner/browser isolation, the primary IP callback, state/PKCE/expiry, same-origin
checks, encrypted storage and tampering, refresh rotation/concurrency, a single
401 retry, write failure, explicit provider errors and bounded requests.

- [Spotify PKCE authorization](https://developer.spotify.com/documentation/web-api/tutorials/code-pkce-flow)
- [Spotify refresh-token lifecycle and omitted refresh tokens](https://developer.spotify.com/documentation/web-api/tutorials/refreshing-tokens)
- [Exact HTTPS redirect requirements](https://developer.spotify.com/documentation/web-api/concepts/redirect_uri)
- [Playback command](https://developer.spotify.com/documentation/web-api/reference/start-a-users-playback)
- [Web Playback SDK and Premium](https://developer.spotify.com/documentation/web-playback-sdk/tutorials/getting-started)
- [Development-mode access](https://developer.spotify.com/documentation/web-api/concepts/quota-modes)
- [February 2026: removal of the profile product field](https://developer.spotify.com/documentation/web-api/references/changes/february-2026)
