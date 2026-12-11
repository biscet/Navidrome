// Spotify is used only for exact catalog links, after acoustic inference/ranking.
// Spotify content is never used as model input or stored in the embedding index.
const normalize = value => String(value || '').normalize('NFKC').toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
export function createSpotifyCatalog({
  fetchImpl = fetch,
  clientId = process.env.DISCOVERY_SPOTIFY_CLIENT_ID || '',
  clientSecret = process.env.DISCOVERY_SPOTIFY_CLIENT_SECRET || '',
} = {}) {
  const enabled = Boolean(clientId && clientSecret)
  let access, expires = 0
  async function readJson(url, init, signal) {
    const r = await fetchImpl(url, { ...init, redirect: 'error',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000) })
    if (!r.ok) {
      await r.body?.cancel()
      throw new Error(`Spotify HTTP ${r.status}`)
    }
    const reader = r.body.getReader(), parts = []
    let size = 0
    try {
      for (;;) {
        const {value, done} = await reader.read()
        if (done) break
        size += value.length
        if (size > 512 * 1024) throw new Error('Spotify response too large')
        parts.push(value)
      }
    } finally { await reader.cancel().catch(() => {}) }
    return JSON.parse(Buffer.concat(parts).toString())
  }
  async function token(signal) {
    if (access && Date.now() < expires) return access
    const result = await readJson('https://accounts.spotify.com/api/token', {
      method: 'POST', headers: {
        Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      }, body: 'grant_type=client_credentials',
    }, signal)
    if (!result.access_token || !Number.isFinite(result.expires_in)) throw new Error('Spotify authentication failed')
    access = result.access_token
    expires = Date.now() + Math.max(0, result.expires_in - 60) * 1000
    return access
  }
  return {
    enabled,
    status: () => ({ configured: enabled, enabled,
      description: 'Spotify: ссылки на найденные песни. Аудио Spotify не передаётся моделям.' }),
    async enrich(tracks, signal) {
      if (!enabled) return {tracks, warnings: []}
      const result = [], warnings = []
      try {
        const bearer = await token(signal)
        for (const track of tracks) {
          signal?.throwIfAborted()
          const q = `track:${String(track.title).replace(/["\\]/g, ' ')} artist:${String(track.artist).replace(/["\\]/g, ' ')}`
          const data = await readJson('https://api.spotify.com/v1/search?' + new URLSearchParams({q, type:'track', limit:'5'}),
            {headers: {Authorization:`Bearer ${bearer}`}}, signal)
          const match = data.tracks?.items?.find(item =>
            normalize(item.name) === normalize(track.title) &&
            item.artists?.some(artist => normalize(artist.name) === normalize(track.artist)))
          const url = match?.external_urls?.spotify
          result.push(url && /^https:\/\/open\.spotify\.com\/track\/[A-Za-z0-9]+$/.test(url)
            ? {...track, spotifyUrl: url} : track)
        }
      } catch {
        signal?.throwIfAborted()
        warnings.push('Ссылки Spotify временно недоступны; результаты сравнения аудио сохранены.')
        result.push(...tracks.slice(result.length))
      }
      return {tracks: result, warnings}
    },
  }
}
