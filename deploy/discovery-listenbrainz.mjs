// Public, anonymous radio only. No listens, feedback or user profile are sent.
// API contracts: https://listenbrainz.readthedocs.io/en/latest/users/api/core.html
// https://listenbrainz.readthedocs.io/en/latest/users/api/metadata.html
const ORIGIN = 'https://api.listenbrainz.org'
const MAX_BODY = 2 * 1024 * 1024
const text = value => typeof value === 'string' ? value.trim().slice(0, 300) : ''
export const isMusicBrainzId = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)
const isrc = value => text(value).toUpperCase().replace(/-/g, '')
const validIsrc = value => /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(value)
const problem = message => Object.assign(new Error(message), { source: 'ListenBrainz' })

export function seedArtistMbid(seed) {
  const values = [seed?.mbzArtistId, seed?.artistMbid, seed?.musicBrainzArtistId,
    ...(Array.isArray(seed?.artistMbids) ? seed.artistMbids : []),
    ...(Array.isArray(seed?.participants?.artist) ? seed.participants.artist.map(value => value?.mbzArtistId) : [])]
  return values.find(isMusicBrainzId)?.toLowerCase()
}

function interleave(groups) {
  const result = []
  for (let row = 0; row < Math.max(0, ...groups.map(group => group.length)); row++)
    for (const group of groups) if (group[row]) result.push(group[row])
  return result
}

export function createListenBrainz({
  fetchImpl = fetch,
  enabled = process.env.DISCOVERY_LISTENBRAINZ_ENABLED !== '0',
  userAgent = 'NavidromeStudio-Discovery/3.0 (personal music discovery)',
  timeoutMs = 12000,
} = {}) {
  async function request(path, params, signal) {
    signal?.throwIfAborted()
    const url = new URL(path, ORIGIN)
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, String(value))
    let response
    try {
      response = await fetchImpl(url, {
        redirect: 'manual',
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
        headers: { Accept: 'application/json', 'User-Agent': userAgent },
      })
    } catch {
      signal?.throwIfAborted()
      throw problem('ListenBrainz: запрос не выполнен вовремя или сеть недоступна.')
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      throw problem(`ListenBrainz недоступен (HTTP ${response.status}).`)
    }
    if (!response.body) throw problem('ListenBrainz вернул пустой ответ.')
    if (Number(response.headers.get('content-length')) > MAX_BODY) {
      await response.body.cancel().catch(() => {})
      throw problem('ListenBrainz: ответ превышает допустимый размер.')
    }
    const reader = response.body.getReader(), parts = []
    let size = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.length
        if (size > MAX_BODY) throw problem('ListenBrainz: ответ превышает допустимый размер.')
        parts.push(value)
      }
    } finally { await reader.cancel().catch(() => {}) }
    try { return JSON.parse(Buffer.concat(parts).toString()) }
    catch { throw problem('ListenBrainz вернул некорректный JSON.') }
  }

  return {
    enabled: !!enabled,
    status: () => ({ id: 'listenbrainz', name: 'ListenBrainz', enabled: !!enabled,
      configured: !!enabled, audio: false, role: 'candidate-discovery', authentication: 'none' }),
    async search({ seed, genres = [], limit = 24, signal } = {}) {
      signal?.throwIfAborted()
      if (!enabled) return { tracks: [], warnings: [] }
      const wanted = Math.max(1, Math.min(96, Math.floor(Number(limit) || 24)))
      const artistMbid = seedArtistMbid(seed)
      const tags = [...new Set(genres.map(text).filter(Boolean))].slice(0, 2)
      const warnings = [], groups = []
      const branches = []
      if (artistMbid) branches.push(async () => {
        const data = await request(`/1/lb-radio/artist/${artistMbid}`, {
          mode: 'medium', max_similar_artists: Math.min(12, Math.max(4, Math.ceil(wanted / 4))),
          max_recordings_per_artist: 4, pop_begin: 0, pop_end: 100,
        }, signal)
        if (!data || typeof data !== 'object' || Array.isArray(data))
          throw problem('ListenBrainz: неверный формат artist radio.')
        const artistGroups = Object.entries(data).filter(([id]) => isMusicBrainzId(id)).slice(0, 16).map(([, rows]) => {
          if (!Array.isArray(rows)) throw problem('ListenBrainz: неверный формат artist radio.')
          return rows.slice(0, 8).filter(row => isMusicBrainzId(row?.recording_mbid))
        })
        groups.push({ source: 'listenbrainz-artist', rows: interleave(artistGroups).slice(0, wanted) })
      })
      for (const tag of tags) branches.push(async () => {
        const data = await request('/1/lb-radio/tags', {
          tag, operator: 'OR', count: wanted, pop_begin: 0, pop_end: 100,
        }, signal)
        if (!Array.isArray(data)) throw problem('ListenBrainz: неверный формат tag radio.')
        groups.push({ source: `listenbrainz-tag:${tag}`, rows: data.slice(0, wanted).filter(row => isMusicBrainzId(row?.recording_mbid)) })
      })
      const results = await Promise.allSettled(branches.map(run => run()))
      for (const result of results) if (result.status === 'rejected') {
        signal?.throwIfAborted()
        warnings.push(result.reason?.source === 'ListenBrainz' ? result.reason.message : 'ListenBrainz: не удалось получить часть радиоподбора.')
      }
      if (!artistMbid && seed?.artist && !tags.length)
        warnings.push('ListenBrainz: для artist radio нужен MusicBrainz ID исполнителя; подходящих жанров для tag radio нет.')
      // Sorting makes source quotas stable even if radio requests finish in a different order.
      groups.sort((a, b) => a.source.localeCompare(b.source))
      const seen = new Map()
      for (const row of interleave(groups.map(group => group.rows.map((row, index) => ({ ...row, source: group.source, rank: index + 1 }))))) {
        const id = row.recording_mbid.toLowerCase()
        if (!seen.has(id)) seen.set(id, { recordingMbid: id, candidateSources: [], catalogRanks: {} })
        const entry = seen.get(id)
        if (!entry.candidateSources.includes(row.source)) entry.candidateSources.push(row.source)
        entry.catalogRanks[row.source] = Math.min(entry.catalogRanks[row.source] || Infinity, row.rank)
      }
      const selected = [...seen.values()].slice(0, wanted)
      const tracks = []
      // Metadata is a public lookup of known MBIDs. The name-to-MBID lookup API
      // now requires authentication and is intentionally not used here.
      for (let start = 0; start < selected.length; start += 50) {
        signal?.throwIfAborted()
        const batch = selected.slice(start, start + 50)
        try {
          const metadata = await request('/1/metadata/recording/', {
            recording_mbids: batch.map(row => row.recordingMbid).join(','), inc: 'artist',
          }, signal)
          if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata))
            throw problem('ListenBrainz: неверный формат метаданных записей.')
          let missing = 0
          for (const row of batch) {
            const item = metadata[row.recordingMbid], title = text(item?.recording?.name), artist = text(item?.artist?.name)
            if (!title || !artist) { missing++; continue }
            const isrcs = [...new Set((Array.isArray(item.recording.isrcs) ? item.recording.isrcs : []).map(isrc).filter(validIsrc))].slice(0, 8)
            const artistMbids = (Array.isArray(item.artist.artists) ? item.artist.artists : []).map(value => value.artist_mbid).filter(isMusicBrainzId).slice(0, 8)
            tracks.push({ ...row, title, artist, duration: Math.max(0, Number(item.recording.length) || 0) / 1000,
              artistMbids, ...(isrcs.length ? { isrc: isrcs[0], isrcs } : {}) })
          }
          if (missing) warnings.push(`ListenBrainz: у ${missing} записей нет метаданных для точного сопоставления.`)
        } catch (cause) {
          signal?.throwIfAborted()
          warnings.push(cause?.source === 'ListenBrainz' ? cause.message : 'ListenBrainz: не удалось загрузить метаданные записей.')
        }
      }
      return { tracks, warnings: [...new Set(warnings)].slice(0, 8) }
    },
  }
}
