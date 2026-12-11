// User-authorized Spotify playback. Spotify audio never passes through this server.
import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash, createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'

const API = '/api/discovery/spotify'
const COOKIE = '__Host-nd-spotify-browser'
const SCOPES = 'streaming user-read-email user-read-private user-modify-playback-state'
const random = () => randomBytes(32).toString('base64url')
const hash = value => createHash('sha256').update(value).digest('hex')
const fail = (status, reason) => Object.assign(new Error(reason), { status, reason })
const secretString = value => typeof value === 'string' && value.length > 0 && value.length <= 16384
const plain = value => value && typeof value === 'object' && !Array.isArray(value)

function originsFrom(value) {
  const values = Array.isArray(value) ? value : String(value || '').split(/[\s,]+/).filter(Boolean)
  return new Set(values.map(value => {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/')
      throw new Error('Spotify playback origins must be HTTPS origins without paths.')
    return url.origin
  }))
}

function browserCookie(req) {
  const entries = String(req.headers.cookie || '').split(';').map(value => value.trim()).filter(value => value.startsWith(COOKIE + '='))
  const value = entries.length === 1 ? entries[0].slice(COOKIE.length + 1) : ''
  return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : ''
}

function reply(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
    Pragma: 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' })
  res.end(JSON.stringify(value))
}

async function body(req, optional = false) {
  if (Number(req.headers['content-length']) > 4096) throw fail(413, 'body_too_large')
  let size = 0
  const parts = []
  const timer = setTimeout(() => req.destroy(fail(408, 'request_timeout')), 10000)
  timer.unref?.()
  try {
    for await (const chunk of req) {
      size += Buffer.byteLength(chunk)
      if (size > 4096) throw fail(413, 'body_too_large')
      parts.push(Buffer.from(chunk))
    }
  } finally { clearTimeout(timer) }
  if (!size && optional) return {}
  if (!/^application\/json(?:\s*;|$)/i.test(String(req.headers['content-type'] || '')))
    throw fail(415, 'json_required')
  try {
    const value = JSON.parse(Buffer.concat(parts).toString())
    if (!plain(value)) throw new Error()
    return value
  } catch { throw fail(400, 'invalid_json') }
}

export function createSpotifyPlayback({
  fetchImpl = fetch,
  clientId = process.env.DISCOVERY_SPOTIFY_CLIENT_ID || '',
  clientSecret = process.env.DISCOVERY_SPOTIFY_CLIENT_SECRET || '',
  cacheDir = process.env.DISCOVERY_CACHE || '',
  allowedOrigins = process.env.DISCOVERY_SPOTIFY_ORIGINS || [],
  // A clock injection keeps expiry tests offline without exposing a test HTTP route.
  now = Date.now,
} = {}) {
  const origins = originsFrom(allowedOrigins)
  const configured = Boolean(clientId && clientSecret && cacheDir && origins.size)
  const states = new Map(), access = new Map(), locks = new Map(), rates = new Map()
  const directory = path.join(cacheDir, 'spotify-playback')
  const filename = key => path.join(directory, key + '.json')
  const binding = (owner, browser) => hash(JSON.stringify([owner, browser]))
  const encryptionKey = key => hkdfSync('sha256', clientSecret, clientId, 'navidrome-spotify-playback-v1:' + key, 32)
  function originFor(req, requireOrigin = false) {
    const host = req.headers['x-forwarded-host'] || req.headers.host
    const proto = req.headers['x-forwarded-proto'] || 'https'
    if (typeof host !== 'string' || typeof proto !== 'string' || !origins.has(`${proto}://${host}`))
      throw fail(403, 'origin_not_allowed')
    const origin = `${proto}://${host}`
    if ((requireOrigin && !req.headers.origin) || (req.headers.origin && req.headers.origin !== origin))
      throw fail(403, 'origin_not_allowed')
    if (req.headers['sec-fetch-site'] === 'cross-site' && req.headers.origin) throw fail(403, 'origin_not_allowed')
    return origin
  }
  function prune() {
    for (const [id, state] of states) if (state.expiresAt <= now()) states.delete(id)
    for (const [id, token] of access) if (token.expiresAt <= now()) access.delete(id)
    for (const [id, rate] of rates) if (rate.until <= now()) rates.delete(id)
  }
  function rateLimit(key, limit = 60) {
    let rate = rates.get(key)
    if (!rate || rate.until <= now()) {
      if (rates.size >= 2000) throw fail(429, 'too_many_requests')
      rate = { count: 0, until: now() + 60000 }; rates.set(key, rate)
    }
    if (++rate.count > limit) throw fail(429, 'too_many_requests')
  }
  async function locked(key, action) {
    const previous = locks.get(key) || Promise.resolve()
    const pending = previous.catch(() => {}).then(action)
    locks.set(key, pending)
    try { return await pending } finally { if (locks.get(key) === pending) locks.delete(key) }
  }
  async function read(key) {
    try {
      const info = await fs.stat(filename(key))
      if (!info.isFile() || info.size > 32768) throw new Error()
      const wrapped = JSON.parse(await fs.readFile(filename(key), 'utf8'))
      if (wrapped.version !== 1) throw new Error()
      const decipher = createDecipheriv('aes-256-gcm', encryptionKey(key), Buffer.from(wrapped.iv, 'base64url'))
      decipher.setAAD(Buffer.from(key)); decipher.setAuthTag(Buffer.from(wrapped.tag, 'base64url'))
      const value = JSON.parse(Buffer.concat([decipher.update(Buffer.from(wrapped.data, 'base64url')), decipher.final()]).toString())
      if (!secretString(value.refreshToken)) throw new Error()
      return value
    } catch (error) {
      if (error.code === 'ENOENT') return null
      throw fail(503, 'credential_storage_unavailable')
    }
  }
  async function write(key, value) {
    const temp = filename(key) + '.' + random() + '.tmp'
    try {
      await fs.mkdir(directory, { recursive: true, mode: 0o700 })
      const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', encryptionKey(key), iv)
      cipher.setAAD(Buffer.from(key))
      const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()])
      await fs.writeFile(temp, JSON.stringify({ version: 1, iv: iv.toString('base64url'), tag: cipher.getAuthTag().toString('base64url'),
        data: data.toString('base64url') }), { mode: 0o600, flag: 'wx' })
      await fs.rename(temp, filename(key))
    } catch { throw fail(503, 'credential_storage_unavailable') }
    finally { await fs.unlink(temp).catch(() => {}) }
  }
  async function remove(key) {
    try { await fs.unlink(filename(key)) } catch (error) {
      if (error.code !== 'ENOENT') throw fail(503, 'credential_storage_unavailable')
    }
    access.delete(key)
  }
  async function spotify(url, init) {
    let response
    try { response = await fetchImpl(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(10000) }) }
    catch { throw fail(502, 'spotify_unavailable') }
    let data = {}
    try {
      if (response.status !== 204) {
        const reader = response.body?.getReader(), parts = []
        let size = 0
        try {
          if (reader) for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            size += value.length
            if (size > 65536) throw new Error()
            parts.push(value)
          }
        } finally { await reader?.cancel().catch(() => {}) }
        const raw = Buffer.concat(parts).toString()
        if (raw) data = JSON.parse(raw)
      }
    } catch { throw fail(502, 'spotify_invalid_response') }
    if (!response.ok) {
      const reason = response.status === 401 ? 'spotify_unauthorized' :
        data.error === 'invalid_grant' ? 'spotify_reconnect_required' :
        response.status === 403 ? 'spotify_playback_forbidden' :
        response.status === 404 ? 'spotify_device_unavailable' :
        response.status === 429 ? 'spotify_rate_limited' : 'spotify_unavailable'
      throw fail(response.status === 429 ? 429 : reason === 'spotify_reconnect_required' ? 401 : 502, reason)
    }
    return data
  }
  async function exchange(params) {
    // Follow the PKCE contract: client_id + verifier, never credentials in the browser.
    const result = await spotify('https://accounts.spotify.com/api/token', { method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: clientId, ...params }).toString() })
    if (!secretString(result.access_token) || !Number.isFinite(result.expires_in) || result.expires_in <= 0 ||
      result.expires_in > 86400 || String(result.token_type).toLowerCase() !== 'bearer') throw fail(502, 'spotify_invalid_response')
    if (typeof result.scope === 'string' && SCOPES.split(' ').some(scope => !result.scope.split(' ').includes(scope)))
      throw fail(403, 'spotify_missing_scopes')
    return result
  }
  function remember(key, result) {
    if (!access.has(key) && access.size >= 1000) access.delete(access.keys().next().value)
    const token = { accessToken: result.access_token, expiresAt: now() + result.expires_in * 1000 }
    access.set(key, token)
    return token
  }
  async function token(key, force = false) {
    const current = access.get(key)
    if (!force && current && current.expiresAt > now() + 45000) return current
    const record = await read(key)
    if (!record) throw fail(401, 'spotify_not_connected')
    let result
    try { result = await exchange({ grant_type: 'refresh_token', refresh_token: record.refreshToken }) }
    catch (error) {
      if (error.reason === 'spotify_reconnect_required' || error.reason === 'spotify_missing_scopes') await remove(key)
      throw error
    }
    if (result.refresh_token !== undefined) {
      if (!secretString(result.refresh_token)) throw fail(502, 'spotify_invalid_response')
      await write(key, { ...record, refreshToken: result.refresh_token })
    }
    return remember(key, result)
  }
  function callbackPage(res, origin, error) {
    const nonce = random(), message = { type: 'navidrome-spotify-auth', success: !error, ...(error ? { error } : {}) }
    const script = origin ? `if(window.opener){window.opener.postMessage(${JSON.stringify(message)},${JSON.stringify(origin)});}window.close();` : ''
    res.writeHead(error ? 400 : 200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
      Pragma: 'no-cache', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'` })
    res.end(`<!doctype html><html lang="ru"><meta charset="utf-8"><title>Spotify</title><p>${error ? 'Не удалось подключить Spotify. Вернитесь в Navidrome и повторите вход.' : 'Spotify подключён. Можно вернуться в Navidrome.'}</p><script nonce="${nonce}">${script}</script></html>`)
  }
  async function callback(req, res, url) {
    let origin
    try {
      if (req.method !== 'GET') throw fail(405, 'method_not_allowed')
      if (!configured) throw fail(503, 'spotify_not_configured')
      origin = originFor(req)
      const id = url.searchParams.get('state'), browser = browserCookie(req), state = states.get(id)
      if (url.searchParams.getAll('state').length !== 1 || !state || !browser || state.browser !== browser ||
        state.origin !== origin || state.expiresAt <= now()) throw fail(400, 'oauth_state_invalid')
      states.delete(id) // One use, including a rejected authorization or failed exchange.
      if (url.searchParams.has('error')) throw fail(400, 'spotify_authorization_denied')
      const code = url.searchParams.get('code')
      if (url.searchParams.getAll('code').length !== 1 || !secretString(code)) throw fail(400, 'oauth_code_missing')
      await locked(state.key, async () => {
        const result = await exchange({ grant_type: 'authorization_code', code, redirect_uri: state.redirectUri, code_verifier: state.verifier })
        if (!secretString(result.refresh_token)) throw fail(502, 'spotify_invalid_response')
        const profile = await spotify('https://api.spotify.com/v1/me', { headers: { Authorization: `Bearer ${result.access_token}` } })
        if (!plain(profile)) throw fail(502, 'spotify_invalid_response')
        // Dev Mode removed /me.product in February 2026. An absent field is
        // unknown, not Free; SDK account_error/playback still enforce Premium.
        if (profile.product === 'free' || profile.product === 'open') throw fail(403, 'spotify_premium_required')
        await write(state.key, { refreshToken: result.refresh_token, connectedAt: now() })
        remember(state.key, result)
      })
      callbackPage(res, origin)
    } catch (error) { callbackPage(res, origin, error.reason || 'spotify_connection_failed') }
    return true
  }
  return { async handle(req, res, { owner } = {}) {
    let url
    try { url = new URL(req.url, 'https://local') } catch { return false }
    if (!(url.pathname === API || url.pathname.startsWith(API + '/'))) return false
    prune()
    if (url.pathname === API + '/callback') return callback(req, res, url)
    try {
      if (typeof owner !== 'string' || !owner || owner.length > 300) throw fail(401, 'navidrome_auth_required')
      const origin = originFor(req, req.method !== 'GET')
      const route = url.pathname.slice(API.length)
      const methods = { '/status': 'GET', '/authorize': 'POST', '/token': 'POST', '/play': 'POST', '/disconnect': 'DELETE' }
      if (!Object.hasOwn(methods, route)) throw fail(404, 'not_found')
      if (req.method !== methods[route]) throw fail(405, 'method_not_allowed')
      const browser = browserCookie(req), key = browser ? binding(owner, browser) : ''
      rateLimit('owner:' + hash(owner))
      const redirectUri = origin + API + '/callback'
      if (route === '/status') {
        const record = configured && key ? await locked(key, () => read(key)) : null
        reply(res, 200, { configured, connected: Boolean(record), redirectUri,
          ...(record && access.has(key) ? { expiresAt: access.get(key).expiresAt } : {}),
          ...(!configured ? { reason: 'spotify_not_configured' } : !record ? { reason: 'spotify_not_connected' } : {}) })
      } else {
        if (!configured) throw fail(503, 'spotify_not_configured')
        if (route === '/authorize') {
          await body(req, true)
          rateLimit('authorize:' + hash(owner), 10)
          if (states.size >= 1000) throw fail(429, 'too_many_requests')
          const device = browser || random(), boundKey = binding(owner, device)
          for (const [id, state] of states) if (state.key === boundKey) states.delete(id)
          const state = random(), verifier = randomBytes(48).toString('base64url')
          states.set(state, { key: boundKey, browser: device, origin, redirectUri, verifier, expiresAt: now() + 600000 })
          if (!browser) res.setHeader('Set-Cookie', `${COOKIE}=${device}; Path=/; HttpOnly; Secure; SameSite=Lax`)
          const params = new URLSearchParams({ client_id: clientId, response_type: 'code', redirect_uri: redirectUri, scope: SCOPES,
            state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' })
          reply(res, 200, { authorizeUrl: 'https://accounts.spotify.com/authorize?' + params })
        } else if (route === '/disconnect') {
          if (key) {
            for (const [id, state] of states) if (state.key === key) states.delete(id)
            await locked(key, () => remove(key))
          }
          reply(res, 200, { ok: true })
        } else {
          const input = await body(req, route === '/token')
          if (!key) throw fail(401, 'spotify_not_connected')
          if (route === '/token') {
            const value = await locked(key, () => token(key))
            reply(res, 200, { accessToken: value.accessToken, expiresIn: Math.max(0, Math.floor((value.expiresAt - now()) / 1000)) })
          } else {
            if (typeof input.deviceId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(input.deviceId) ||
              typeof input.spotifyUri !== 'string' || !/^spotify:track:[A-Za-z0-9]{22}$/.test(input.spotifyUri)) throw fail(400, 'invalid_playback_target')
            await locked(key, async () => {
              const play = async value => spotify('https://api.spotify.com/v1/me/player/play?' + new URLSearchParams({ device_id: input.deviceId }), {
                method: 'PUT', headers: { Authorization: `Bearer ${value.accessToken}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ uris: [input.spotifyUri] }) })
              try { await play(await token(key)) } catch (error) {
                if (error.reason !== 'spotify_unauthorized') throw error
                await play(await token(key, true)) // Exactly one refresh/retry for an expired server-side bearer.
              }
            })
            reply(res, 200, { ok: true })
          }
        }
      }
    } catch (error) { reply(res, error.status || 500, { error: error.reason || 'spotify_playback_failed' }) }
    return true
  } }
}
