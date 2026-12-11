import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { createHash } from 'node:crypto'
import { createSpotifyPlayback } from './spotify-playback.mjs'

const ORIGIN = 'https://music.example.test'
const API = '/api/discovery/spotify'
const URI = 'spotify:track:0123456789ABCDEFGHIJKL'
const scopes = 'streaming user-read-email user-read-private user-modify-playback-state'
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
async function harness(t, overrides = {}) {
  const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'spotify-playback-test-'))
  t.after(() => fs.rm(cacheDir, { recursive: true, force: true }))
  const h = { cacheDir, clock: 1000000, calls: [], tokenCount: 0, refreshCount: 0, playCount: 0 }
  h.fetchImpl = async (url, init) => {
    url = String(url); h.calls.push({ url, ...init })
    assert.equal(init.redirect, 'error')
    assert.ok(init.signal instanceof AbortSignal)
    if (h.interceptor) { const value = await h.interceptor(url, init); if (value) return value }
    if (url === 'https://accounts.spotify.com/api/token') {
      const params = new URLSearchParams(init.body)
      assert.equal(params.get('client_id'), 'test-client')
      assert.equal(init.headers.Authorization, undefined)
      h.tokenCount++
      if (params.get('grant_type') === 'refresh_token') h.refreshCount++
      return json({ access_token: 'access-secret-' + h.tokenCount, refresh_token: 'refresh-secret-' + h.tokenCount,
        expires_in: 3600, token_type: 'Bearer', scope: scopes })
    }
    if (url === 'https://api.spotify.com/v1/me') return json({ product: 'premium', email: 'never-return@example.invalid' })
    if (url.startsWith('https://api.spotify.com/v1/me/player/play?')) { h.playCount++; return new Response(null, { status: 204 }) }
    throw new Error('Unexpected URL: ' + url)
  }
  h.options = { fetchImpl: h.fetchImpl, clientId: 'test-client', clientSecret: 'server-secret-only', cacheDir,
    allowedOrigins: [ORIGIN], now: () => h.clock, ...overrides }
  h.app = createSpotifyPlayback(h.options)
  h.request = async (route, { owner = 'alice', method = 'GET', cookie = '', origin = ORIGIN, headers = {}, value, raw, app = h.app } = {}) => {
    const payload = raw === undefined ? value === undefined ? '' : JSON.stringify(value) : raw
    const req = Readable.from(payload ? [Buffer.from(payload)] : [])
    Object.assign(req, { url: route.startsWith(API) ? route : API + route, method,
      headers: { host: new URL(ORIGIN).host, ...(origin ? { origin } : {}), ...(cookie ? { cookie } : {}),
        ...(payload ? { 'content-type': 'application/json' } : {}), ...headers } })
    const res = { headers: {}, status: 0, text: '',
      setHeader(key, value) { this.headers[key.toLowerCase()] = value },
      writeHead(status, headers) { this.status = status; for (const [key, value] of Object.entries(headers)) this.setHeader(key, value) },
      end(text) { this.text = text || '' } }
    const handled = await app.handle(req, res, { owner })
    return { ...res, handled, data: res.headers['content-type']?.startsWith('application/json') ? JSON.parse(res.text) : null }
  }
  h.authorize = async (options = {}) => {
    const result = await h.request('/authorize', { method: 'POST', ...options })
    assert.equal(result.status, 200, result.text)
    return { state: new URL(result.data.authorizeUrl).searchParams.get('state'), url: new URL(result.data.authorizeUrl),
      cookie: result.headers['set-cookie']?.split(';')[0] || options.cookie, result }
  }
  h.login = async (options = {}) => {
    const auth = await h.authorize(options)
    const callback = await h.request('/callback?' + new URLSearchParams({ state: auth.state, code: 'authorization-code' }), {
      owner: undefined, origin: '', cookie: auth.cookie })
    assert.equal(callback.status, 200, callback.text)
    return { ...auth, callback }
  }
  return h
}

test('routes require an authenticated owner and exact same origin; status exposes no secrets', async t => {
  const h = await harness(t)
  assert.equal((await h.request('/status', { owner: null })).status, 401)
  assert.equal((await h.request('/status', { origin: 'https://evil.example' })).status, 403)
  assert.equal((await h.request('/authorize', { method: 'POST', origin: '' })).status, 403)
  assert.equal((await h.request('/authorize', { method: 'POST', headers: { 'x-forwarded-host': 'evil.example' } })).status, 403)
  const result = await h.request('/status', { origin: '' })
  assert.deepEqual(result.data, { configured: true, connected: false, redirectUri: ORIGIN + API + '/callback', reason: 'spotify_not_connected' })
  assert.equal(result.headers['cache-control'], 'no-store')
  assert.equal((await h.request('/api/discovery/spotify/unknown')).status, 404)
  assert.equal(await h.app.handle({ url: '/api/discovery/status' }, {}), false)
  const unconfigured = createSpotifyPlayback({ ...h.options, clientSecret: '' })
  assert.equal((await h.request('/status', { app: unconfigured })).data.configured, false)
  assert.equal(h.calls.length, 0)
})

test('PKCE callback is public, browser-bound and one-use; only exact opener origin receives success', async t => {
  const h = await harness(t), auth = await h.authorize()
  assert.match(auth.result.headers['set-cookie'], /HttpOnly; Secure; SameSite=Lax$/)
  assert.match(auth.result.headers['set-cookie'], /^__Host-nd-spotify-browser=/)
  assert.equal(auth.url.searchParams.get('scope'), scopes)
  assert.equal(auth.url.searchParams.get('redirect_uri'), ORIGIN + API + '/callback')
  assert.equal(auth.url.searchParams.get('code_challenge_method'), 'S256')
  const url = '/callback?' + new URLSearchParams({ state: auth.state, code: 'code' })
  assert.equal((await h.request(url, { owner: null, origin: '' })).status, 400)
  const result = await h.request(url, { owner: null, origin: '', cookie: auth.cookie })
  assert.equal(result.status, 200)
  assert.ok(result.text.includes('"type":"navidrome-spotify-auth","success":true'))
  assert.ok(result.text.includes(JSON.stringify(ORIGIN)))
  assert.ok(!result.text.includes('access-secret') && !result.text.includes('refresh-secret'))
  assert.match(result.headers['content-security-policy'], /frame-ancestors 'none'/)
  const request = h.calls.find(call => call.url.endsWith('/api/token'))
  const verifier = new URLSearchParams(request.body).get('code_verifier')
  assert.equal(createHash('sha256').update(verifier).digest('base64url'), auth.url.searchParams.get('code_challenge'))
  assert.equal((await h.request(url, { owner: null, origin: '', cookie: auth.cookie })).status, 400)
  assert.equal(h.tokenCount, 1)
})

test('state expires after ten minutes and rejects denial, duplicate params and origin mismatch', async t => {
  const h = await harness(t), first = await h.authorize()
  h.clock += 600001
  assert.equal((await h.request(`/callback?state=${first.state}&code=x`, { cookie: first.cookie, origin: '' })).status, 400)
  const second = await h.authorize({ cookie: first.cookie })
  assert.equal((await h.request(`/callback?state=${second.state}&state=${second.state}&code=x`, { cookie: first.cookie, origin: '' })).status, 400)
  assert.equal((await h.request(`/callback?state=${second.state}&code=x`, { cookie: first.cookie, origin: 'https://evil.example' })).status, 400)
  const denied = await h.request(`/callback?state=${second.state}&error=access_denied`, { cookie: first.cookie, origin: '' })
  assert.match(denied.text, /spotify_authorization_denied/)
  assert.equal(h.calls.length, 0)
})

test('the PC IP origin gets its exact registered redirect and cannot finish on the hostname origin', async t => {
  const ipOrigin = 'https://192.0.2.10:8443'
  const h = await harness(t, { allowedOrigins: [ORIGIN, ipOrigin] })
  const auth = await h.authorize({ origin: ipOrigin, headers: { host: '192.0.2.10:8443' } })
  assert.equal(auth.url.searchParams.get('redirect_uri'), ipOrigin + API + '/callback')
  const callback = `/callback?state=${auth.state}&code=x`
  assert.equal((await h.request(callback, { cookie: auth.cookie, origin: '' })).status, 400)
  const result = await h.request(callback, { cookie: auth.cookie, origin: '', headers: { host: '192.0.2.10:8443' } })
  assert.equal(result.status, 200)
  assert.ok(result.text.includes(JSON.stringify(ipOrigin)))
  assert.ok(!result.text.includes(JSON.stringify(ORIGIN)))
  const status = await h.request('/status', { cookie: auth.cookie, origin: ipOrigin, headers: {
    host: 'internal-proxy:4533', 'x-forwarded-host': '192.0.2.10:8443', 'x-forwarded-proto': 'https' } })
  assert.equal(status.data.connected, true)
  assert.equal(status.data.redirectUri, ipOrigin + API + '/callback')
})

test('refresh credentials are encrypted, atomic and isolated by owner and browser across restarts', async t => {
  const h = await harness(t), login = await h.login()
  const directory = path.join(h.cacheDir, 'spotify-playback'), files = await fs.readdir(directory)
  assert.equal(files.length, 1)
  assert.match(files[0], /^[a-f0-9]{64}\.json$/)
  const encrypted = await fs.readFile(path.join(directory, files[0]), 'utf8')
  for (const secret of ['refresh-secret', 'access-secret', 'server-secret', 'alice', 'never-return']) assert.ok(!encrypted.includes(secret))
  assert.equal((await fs.stat(path.join(directory, files[0]))).mode & 0o777, 0o600)
  assert.equal((await h.request('/status', { owner: 'bob', cookie: login.cookie })).data.connected, false)
  assert.equal((await h.request('/status')).data.connected, false)
  const restarted = createSpotifyPlayback(h.options)
  assert.equal((await h.request('/status', { app: restarted, cookie: login.cookie })).data.connected, true)
  const token = await h.request('/token', { method: 'POST', app: restarted, cookie: login.cookie })
  assert.deepEqual(token.data, { accessToken: 'access-secret-2', expiresIn: 3600 })
  assert.equal(h.refreshCount, 1)
  assert.equal((await h.request('/token', { method: 'POST', owner: 'bob', cookie: login.cookie })).status, 401)
  assert.equal(h.refreshCount, 1)
})

test('expiry refreshes once for concurrent calls and preserves an omitted refresh token', async t => {
  const h = await harness(t), login = await h.login()
  h.clock += 3590000
  h.interceptor = async (url, init) => url.endsWith('/api/token') ? json({ access_token: 'rotated-access', expires_in: 3600, token_type: 'Bearer', scope: scopes }) : null
  const before = h.calls.length
  const results = await Promise.all(Array.from({ length: 5 }, () => h.request('/token', { method: 'POST', cookie: login.cookie })))
  assert.ok(results.every(value => value.data.accessToken === 'rotated-access'))
  assert.equal(h.calls.length - before, 1)
  const restarted = createSpotifyPlayback(h.options)
  await h.request('/token', { method: 'POST', app: restarted, cookie: login.cookie })
  assert.equal(new URLSearchParams(h.calls.at(-1).body).get('refresh_token'), 'refresh-secret-1')
})

test('play sends only one track to the chosen device and retries a 401 once after refresh', async t => {
  const h = await harness(t), login = await h.login()
  let plays = 0
  h.interceptor = async url => url.includes('/me/player/play?') && ++plays === 1 ? json({ error: { message: 'secret upstream error' } }, 401) : null
  const result = await h.request('/play', { method: 'POST', cookie: login.cookie, value: { deviceId: 'device-123', spotifyUri: URI } })
  assert.deepEqual(result.data, { ok: true })
  assert.equal(plays, 2)
  assert.equal(h.refreshCount, 1)
  const requests = h.calls.filter(call => call.url.includes('/me/player/play?'))
  assert.equal(requests[0].method, 'PUT')
  assert.equal(new URL(requests[0].url).searchParams.get('device_id'), 'device-123')
  assert.deepEqual(JSON.parse(requests[0].body), { uris: [URI] })
  assert.equal(requests[1].headers.Authorization, 'Bearer access-secret-2')
})

test('persistent 401 has a bounded retry; forbidden/device/rate errors are explicit and sanitized', async t => {
  const h = await harness(t), login = await h.login()
  for (const [status, reason] of [[401, 'spotify_unauthorized'], [403, 'spotify_playback_forbidden'], [404, 'spotify_device_unavailable'], [429, 'spotify_rate_limited']]) {
    let attempts = 0
    h.interceptor = async url => url.includes('/me/player/play?') ? (attempts++, json({ error: { message: 'do-not-expose-refresh-secret' } }, status)) : null
    const result = await h.request('/play', { method: 'POST', cookie: login.cookie, value: { deviceId: 'device', spotifyUri: URI } })
    assert.equal(result.data.error, reason)
    assert.ok(!result.text.includes('do-not-expose'))
    assert.equal(attempts, status === 401 ? 2 : 1)
  }
})

test('revoked refresh tokens remove only their local connection and request reauthorization', async t => {
  const h = await harness(t), login = await h.login()
  h.clock += 3600000
  h.interceptor = async url => url.endsWith('/api/token') ? json({ error: 'invalid_grant', error_description: 'secret' }, 400) : null
  const result = await h.request('/token', { method: 'POST', cookie: login.cookie })
  assert.equal(result.status, 401)
  assert.equal(result.data.error, 'spotify_reconnect_required')
  assert.equal((await h.request('/status', { cookie: login.cookie })).data.connected, false)
  assert.deepEqual(await fs.readdir(path.join(h.cacheDir, 'spotify-playback')), [])
})

test('non-Premium or incomplete scopes cannot create a successful connection', async t => {
  const h = await harness(t)
  for (const kind of ['premium', 'scope']) {
    h.interceptor = async url => kind === 'premium' && url.endsWith('/v1/me') ? json({ product: 'free' }) :
      kind === 'scope' && url.endsWith('/api/token') ? json({ access_token: 'token', refresh_token: 'refresh', expires_in: 3600, token_type: 'Bearer', scope: 'user-read-email' }) : null
    const auth = await h.authorize()
    const result = await h.request(`/callback?state=${auth.state}&code=x`, { cookie: auth.cookie, owner: null, origin: '' })
    assert.equal(result.status, 400)
    assert.match(result.text, kind === 'premium' ? /spotify_premium_required/ : /spotify_missing_scopes/)
    assert.equal((await h.request('/status', { cookie: auth.cookie })).data.connected, false)
  }
})

test('Dev Mode profiles without the removed product field can finish OAuth without claiming Premium verification', async t => {
  const h = await harness(t)
  h.interceptor = async url => url.endsWith('/v1/me') ? json({ account_id: 'public-account-id', id: 'user-id', display_name: 'Listener' }) : null
  const login = await h.login()
  const result = await h.request('/status', { cookie: login.cookie })
  assert.equal(result.data.connected, true)
  assert.equal(result.data.premium, undefined)
  assert.equal(result.data.premiumVerified, undefined)
  assert.equal((await h.request('/token', { method: 'POST', cookie: login.cookie })).status, 200)
})

test('disconnect deletes only the current owner/browser and invalidates pending authorization', async t => {
  const h = await harness(t), first = await h.login(), second = await h.login({ owner: 'bob', cookie: first.cookie })
  const pending = await h.authorize({ cookie: first.cookie })
  const count = h.calls.length
  assert.deepEqual((await h.request('/disconnect', { method: 'DELETE', cookie: first.cookie })).data, { ok: true })
  assert.equal(h.calls.length, count)
  assert.equal((await h.request('/status', { cookie: first.cookie })).data.connected, false)
  assert.equal((await h.request('/status', { owner: 'bob', cookie: second.cookie })).data.connected, true)
  assert.equal((await h.request(`/callback?state=${pending.state}&code=x`, { cookie: first.cookie, origin: '' })).status, 400)
})

test('failed refresh persistence never returns new credentials or destroys the previous file', async t => {
  const h = await harness(t), login = await h.login()
  const directory = path.join(h.cacheDir, 'spotify-playback'), backup = directory + '-backup'
  const [file] = await fs.readdir(directory), original = await fs.readFile(path.join(directory, file), 'utf8')
  h.clock += 3600000
  h.interceptor = async url => {
    if (!url.endsWith('/api/token')) return null
    await fs.rename(directory, backup)
    await fs.writeFile(directory, 'block directory creation')
    return json({ access_token: 'new-access-must-not-escape', refresh_token: 'new-refresh', expires_in: 3600, token_type: 'Bearer', scope: scopes })
  }
  const result = await h.request('/token', { method: 'POST', cookie: login.cookie })
  assert.equal(result.status, 503)
  assert.equal(result.data.error, 'credential_storage_unavailable')
  assert.ok(!result.text.includes('new-access'))
  await fs.unlink(directory); await fs.rename(backup, directory)
  assert.equal(await fs.readFile(path.join(directory, file), 'utf8'), original)
  assert.equal((await h.request('/status', { cookie: login.cookie })).data.connected, true)
})

test('tampering or moving an encrypted record to another owner fails closed', async t => {
  const h = await harness(t), first = await h.login(), second = await h.login({ owner: 'bob', cookie: first.cookie })
  const directory = path.join(h.cacheDir, 'spotify-playback'), files = await fs.readdir(directory)
  const alice = createHash('sha256').update(JSON.stringify(['alice', first.cookie.split('=')[1]])).digest('hex') + '.json'
  const bob = files.find(file => file !== alice)
  await fs.copyFile(path.join(directory, alice), path.join(directory, bob))
  const result = await h.request('/status', { owner: 'bob', cookie: second.cookie })
  assert.equal(result.status, 503)
  assert.equal(result.data.error, 'credential_storage_unavailable')
  assert.equal((await h.request('/status', { cookie: first.cookie })).data.connected, true)
})

test('body, target, response and authorization-rate limits reject excess without unsafe requests', async t => {
  const h = await harness(t), login = await h.login()
  assert.equal((await h.request('/play', { method: 'POST', cookie: login.cookie, raw: 'x'.repeat(4097) })).status, 413)
  assert.equal((await h.request('/play', { method: 'POST', cookie: login.cookie, value: {}, headers: { 'content-type': 'text/plain' } })).status, 415)
  assert.equal((await h.request('/play', { method: 'POST', cookie: login.cookie, value: { deviceId: 'a&x=evil', spotifyUri: URI } })).status, 400)
  assert.equal((await h.request('/play', { method: 'POST', cookie: login.cookie, value: { deviceId: 'a', spotifyUri: 'https://evil.example' } })).status, 400)
  h.clock += 3600000
  h.interceptor = async url => url.endsWith('/api/token') ? new Response('x'.repeat(65537)) : null
  assert.equal((await h.request('/token', { method: 'POST', cookie: login.cookie })).data.error, 'spotify_invalid_response')
  for (let index = 0; index < 10; index++) assert.equal((await h.request('/authorize', { method: 'POST', cookie: login.cookie })).status, 200)
  assert.equal((await h.request('/authorize', { method: 'POST', cookie: login.cookie })).status, 429)
})

test('network/timeout errors return a generic failure without reporting connection success', async t => {
  const h = await harness(t), auth = await h.authorize()
  h.interceptor = async () => { throw new Error('sensitive provider timeout details') }
  const result = await h.request(`/callback?state=${auth.state}&code=x`, { cookie: auth.cookie, origin: '' })
  assert.equal(result.status, 400)
  assert.match(result.text, /spotify_unavailable/)
  assert.ok(!result.text.includes('sensitive'))
  assert.equal((await h.request('/status', { cookie: auth.cookie })).data.connected, false)
})
