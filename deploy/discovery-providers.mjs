import { createHash } from 'node:crypto'
import { createListenBrainz, isMusicBrainzId } from './discovery-listenbrainz.mjs'

const DEEZER = 'https://api.deezer.com'
const LASTFM = 'https://ws.audioscrobbler.com/2.0/'
const MAX_JSON = 4 * 1024 * 1024
const MAX_AUDIO = 2 * 1024 * 1024
const text = (value) => String(value || '').trim().slice(0, 300)
const key = (value) => text(value).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
const trackId = (id) => createHash('sha256').update(`deezer:${id}`).digest('hex').slice(0, 32)
const numericId = (id) => /^\d{1,20}$/.test(String(id || ''))
const error = (message, status = 502) => Object.assign(new Error(message), { status })
const alive = (signal) => signal?.throwIfAborted()
const combinedSignal = (signal, timeout) => signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout)
const GENRES = ['trip hop', 'hip hop', 'drum and bass', 'deep house', 'progressive house', 'post rock', 'alternative rock', 'synth pop', 'electronic', 'electronica', 'techno', 'ambient', 'house', 'jazz', 'rock', 'metal', 'classical', 'piano', 'drone', 'dub', 'funk', 'soul', 'pop', 'folk', 'trance', 'downtempo', 'experimental', 'acoustic', 'breakbeat', 'reggae', 'indie', 'blues', 'disco', 'punk', 'country', 'soundtrack']
const validIsrc = value => typeof value === 'string' && /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(value)
const normalizedIsrc = value => text(value).toUpperCase().replace(/-/g, '')
export const recordingIdentity = track => `${key(typeof track?.artist === 'object' ? track.artist.name : track?.artist)}:${key(track?.title)}`

export function discoveryGenreTerms(profile, query = '') {
  const values = Array.isArray(profile) ? profile : profile?.genres || []
  const genres = values.filter((value) => value && text(value.genre) && (!('score' in value) || Number.isFinite(value.score)))
    .slice().sort((a, b) => Number(b.score || 0) - Number(a.score || 0)).map((value) => text(value.genre).toLowerCase())
  const normalized = ` ${text(query).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')} `
  const explicit = GENRES.filter((genre) => normalized.includes(` ${genre} `))
    .filter(genre => !GENRES.some(other => other !== genre && other.includes(genre) && normalized.includes(` ${other} `)))
  const seen = new Set()
  return [...explicit, ...genres].filter((genre) => {
    const identity = key(genre)
    if (!identity || identity === 'music' || seen.has(identity)) return false
    seen.add(identity)
    return true
  }).slice(0, 2)
}

function safeUrl(value, predicate) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.port && !url.username && !url.password && predicate(url) ? url : null
  } catch { return null }
}

export function isDeezerPreviewUrl(value) {
  return !!safeUrl(value, (url) => /^(?:cdnt-preview|cdns-preview-[a-z0-9]+|preview)\.dzcdn\.net$/.test(url.hostname) && url.pathname.endsWith('.mp3'))
}

// A catalogue match only discovers candidates. The reference remains the user's
// own audio, and a catalogue score must never be represented as an audio cosine.
export function sameRecording(seed, candidate) {
  const title = key(seed?.title), artist = key(seed?.artist)
  const artists = [candidate?.artist?.name, ...(candidate?.contributors || []).map((a) => a.name)]
  if (!title || !artist || !artists.some((name) => key(name) === artist)) return false
  // title_short can drop "Remix" or "Live"; accepting it would silently resolve
  // a different recording. Punctuation/case differences are the only relaxation.
  if (key(candidate?.title) !== title) return false
  const duration = Number(seed.duration), other = Number(candidate.duration)
  return !(duration > 0 && other > 0 && Math.abs(duration - other) > Math.max(12, duration * 0.08))
}

async function boundedBody(response, limit) {
  if (!response.body) throw error('Музыкальный каталог вернул пустой ответ.')
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body.cancel().catch(() => {})
    throw error('Ответ музыкального каталога слишком большой.', 413)
  }
  const reader = response.body.getReader(), parts = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.length
      if (size > limit) throw error('Ответ музыкального каталога слишком большой.', 413)
      parts.push(value)
    }
  } finally { await reader.cancel().catch(() => {}) }
  return Buffer.concat(parts, size)
}

async function mapLimit(values, limit, callback) {
  const results = new Array(values.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, async () => {
    for (;;) {
      const i = next++
      if (i >= values.length) break
      results[i] = await callback(values[i], i)
    }
  }))
  return results
}

function interleave(groups) {
  const result = []
  for (let row = 0; row < Math.max(0, ...groups.map(group => group.length)); row++)
    for (const group of groups) if (group[row]) result.push(group[row])
  return result
}

function balancedCandidates(pool, sources, wanted, explicitGenres) {
  const priority = source => {
    const genre = source.includes(':') ? source.slice(source.indexOf(':') + 1) : ''
    if (explicitGenres.includes(genre)) return explicitGenres.indexOf(genre)
    const index = ['lastfm-track', 'lastfm-artist', 'listenbrainz-artist', 'deezer-related'].indexOf(source)
    return index < 0 ? 20 : index + 10
  }
  const lists = [...sources].sort(([a], [b]) => priority(a) - priority(b) || a.localeCompare(b))
    .map(([, identities]) => identities.map(identity => pool.get(identity)))
  const ordered = [...new Map(interleave(lists).map(track => [track.id, track])).values()]
  const result = [], seen = new Set(), artists = new Map(), albums = new Map()
  // Each nonempty source receives a round-robin quota; unused quota is naturally
  // redistributed. Diversity is a soft first-pass cap, so sparse pools can fill.
  for (const audioEligible of [true, false]) for (const cap of [true, false]) {
    for (const track of ordered) {
      if (result.length >= wanted) return result
      if (seen.has(track.id) || track.audioEligible !== audioEligible) continue
      const artist = key(track.artist), album = `${artist}:${key(track.album)}`
      if (cap && ((artists.get(artist) || 0) >= Math.max(3, Math.ceil(wanted / 12)) ||
        (track.album && (albums.get(album) || 0) >= Math.max(2, Math.ceil(wanted / 24))))) continue
      seen.add(track.id)
      artists.set(artist, (artists.get(artist) || 0) + 1)
      albums.set(album, (albums.get(album) || 0) + 1)
      result.push(track)
    }
  }
  return result
}

export function createDiscoveryProviders({
  fetchImpl = fetch,
  lastfmApiKey = process.env.DISCOVERY_LASTFM_API_KEY || process.env.LASTFM_API_KEY || '',
  userAgent = 'NavidromeStudio-Discovery/2.0 (personal music library)',
  listenbrainzEnabled = process.env.DISCOVERY_LISTENBRAINZ_ENABLED !== '0',
  listenbrainz = createListenBrainz({ fetchImpl, enabled: listenbrainzEnabled, userAgent }),
} = {}) {
  const credential = text(lastfmApiKey)

  function status() {
    return {
      name: 'Deezer',
      description: 'Кандидаты из Deezer и публичного радио ListenBrainz; звук сравнивается по доступным Deezer-превью. Last.fm расширяет подбор при настроенном ключе.',
      providers: [
        { id: 'deezer', name: 'Deezer', configured: true, enabled: true, audio: 'preview', policy: 'personal-preview', policyUrl: 'https://developers.deezer.com/termsofuse' },
        { id: 'lastfm', name: 'Last.fm', configured: !!credential, enabled: !!credential, audio: false, role: 'candidate-discovery' },
        listenbrainz.status(),
      ],
      requiredCredentials: [],
      optionalCredentials: credential ? [] : [{ provider: 'lastfm', name: 'Last.fm API key', environment: 'DISCOVERY_LASTFM_API_KEY', url: 'https://www.last.fm/api/account/create' }],
    }
  }

  async function requestJson(url, signal) {
    alive(signal)
    const response = await fetchImpl(url, { signal: combinedSignal(signal, 15000), redirect: 'manual', headers: { Accept: 'application/json', 'User-Agent': userAgent } })
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      throw error(`Музыкальный каталог недоступен (HTTP ${response.status}).`, response.status === 429 ? 429 : 502)
    }
    let result
    try { result = JSON.parse((await boundedBody(response, MAX_JSON)).toString()) }
    catch (cause) {
      if (cause.status) throw cause
      throw error('Музыкальный каталог вернул некорректный JSON.')
    }
    if (result?.error) {
      const code = Number(result.error?.code || result.error)
      // Do not echo provider error messages or request URLs: they may contain keys.
      throw Object.assign(error(code === 10 || code === 26 ? 'Last.fm отклонил ключ API.' : `Ошибка музыкального каталога (код ${code || 'unknown'}).`, [4, 29].includes(code) ? 429 : 502), { providerCode: code })
    }
    return result
  }

  const deezer = (pathname, params, signal) => {
    const url = new URL(pathname, DEEZER)
    for (const [name, value] of Object.entries(params || {})) url.searchParams.set(name, String(value))
    return requestJson(url, signal)
  }
  const lastfm = (method, params, signal) => {
    const url = new URL(LASTFM)
    for (const [name, value] of Object.entries({ method, api_key: credential, format: 'json', autocorrect: 1, ...params })) url.searchParams.set(name, String(value))
    return requestJson(url, signal)
  }

  function normalizeTrack(value, { matchType = 'catalog-search', catalogScore = null, discoveredBy = 'Deezer', metadata = {} } = {}) {
    if (!numericId(value?.id) || !text(value.title) || !text(value.artist?.name)) return null
    const id = String(value.id)
    const audioUrl = value.readable !== false && isDeezerPreviewUrl(value.preview) ? value.preview : undefined
    const artwork = safeUrl(value.album?.cover_medium || value.album?.cover_big, (url) => url.hostname === 'cdn-images.dzcdn.net')?.href || ''
    return {
      id: trackId(id), provider: 'deezer', providerTrackId: id,
      title: text(value.title), artist: text(value.artist.name), album: text(value.album?.title),
      duration: Number(value.duration) || 0, source: 'Deezer',
      url: `https://www.deezer.com/track/${id}`, artwork,
      ...(audioUrl ? { audioUrl } : {}), audioEligible: !!audioUrl,
      audioPolicy: 'personal-preview', previewSeconds: 30,
      matchType, catalogScore: Number.isFinite(catalogScore) ? Math.max(0, Math.min(1, catalogScore)) : null,
      discoveredBy,
      ...(validIsrc(normalizedIsrc(value.isrc)) ? { isrc: normalizedIsrc(value.isrc) } : {}),
      ...(isMusicBrainzId(metadata.recordingMbid) ? { recordingMbid: metadata.recordingMbid } : {}),
      ...(Array.isArray(metadata.artistMbids) ? { artistMbids: metadata.artistMbids.filter(isMusicBrainzId).slice(0, 8) } : {}),
      ...(Array.isArray(metadata.isrcs) ? { isrcs: metadata.isrcs.filter(validIsrc).slice(0, 8) } : {}),
    }
  }

  function validateTrack(entry) {
    return !!entry && entry.provider === 'deezer' && numericId(entry.providerTrackId) && entry.id === trackId(String(entry.providerTrackId)) &&
      !!text(entry.title) && !!text(entry.artist) && entry.source === 'Deezer' &&
      entry.url === `https://www.deezer.com/track/${entry.providerTrackId}` &&
      entry.audioPolicy === 'personal-preview' &&
      (!entry.audioEligible || isDeezerPreviewUrl(entry.audioUrl))
  }

  async function resolve(seed, signal, get = (pathname, params) => deezer(pathname, params, signal)) {
    if (!text(seed?.artist) || !text(seed?.title)) return null
    const recordingIsrc = normalizedIsrc(seed.isrc)
    if (validIsrc(recordingIsrc)) {
      try {
        const match = await get(`/track/isrc:${recordingIsrc}`, {})
        if (sameRecording(seed, match) && normalizedIsrc(match.isrc) === recordingIsrc) return match
      } catch (cause) {
        // An ISRC absent from Deezer is a normal miss, not an outage.
        if (cause.providerCode !== 800 && cause.status !== 404) throw cause
      }
    }
    const quote = (value) => text(value).replace(/["\\]/g, ' ')
    const strict = await get('/search', { q: `artist:"${quote(seed.artist)}" track:"${quote(seed.title)}"`, limit: 10 })
    const match = (strict.data || []).find((candidate) => sameRecording(seed, candidate))
    if (match) return match
    // The public search sometimes misses punctuation-heavy exact queries.
    const loose = await get('/search', { q: `${text(seed.artist)} ${text(seed.title)}`, limit: 15 })
    return (loose.data || []).find((candidate) => sameRecording(seed, candidate)) || null
  }

  async function search({ seed, query = '', explicitGenre = '', profile, limit = 48, signal, excludeIdentities = [] } = {}) {
    alive(signal)
    const wanted = Math.max(1, Math.min(400, Math.floor(Number(limit) || 48)))
    const manualGenre = typeof explicitGenre === 'string' ? explicitGenre.trim().toLowerCase().slice(0, 100) : ''
    const explicitGenres = manualGenre ? [manualGenre] : discoveryGenreTerms(null, query)
    const genreKeys = new Set()
    const genreTerms = [...explicitGenres, ...discoveryGenreTerms(profile, query)].filter(genre => {
      if (genreKeys.has(key(genre))) return false
      genreKeys.add(key(genre)); return true
    }).slice(0, 2)
    const warnings = [], used = new Set(['Deezer']), pool = new Map(), sourceLists = new Map()
    const ids = new Map(), isrcs = new Map(), streams = [], spareStreams = [], resolutions = new Map()
    const excluded = new Set(Array.from(excludeIdentities instanceof Set || Array.isArray(excludeIdentities) ? excludeIdentities : []).filter(value => typeof value === 'string'))
    if (seed) excluded.add(recordingIdentity(seed))
    const excludedMatches = new Set()
    const stats = { raw: 0, unique: 0, audioEligible: 0, excluded: 0, sourceCounts: {}, requests: 0 }
    const requestBudget = Math.min(240, 40 + Math.ceil(wanted / 2))
    const searchSignal = combinedSignal(signal, 90000)
    let inFlight = 0
    const waiting = []
    async function requestSlot(run) {
      alive(searchSignal)
      if (inFlight >= 3) await new Promise((resolve, reject) => {
        const waiter = { resolve: () => { searchSignal.removeEventListener('abort', abort); resolve() } }
        const abort = () => {
          const index = waiting.indexOf(waiter)
          if (index >= 0) waiting.splice(index, 1)
          reject(searchSignal.reason)
        }
        waiting.push(waiter)
        searchSignal.addEventListener('abort', abort, { once: true })
      })
      else inFlight++
      try {
        alive(searchSignal)
        if (stats.requests >= requestBudget) throw error('Достигнут лимит запросов к каталогам; показана доступная часть кандидатов.')
        stats.requests++
        return await run()
      } finally {
        const next = waiting.shift()
        if (next) next.resolve()
        else inFlight--
      }
    }
    const warn = cause => {
      alive(signal)
      const message = cause?.message || ''
      warnings.push(/^(Музыкальный каталог|Last.fm|ListenBrainz|Ошибка музыкального|Достигнут лимит)/.test(message)
        ? message : 'Не удалось получить часть кандидатов музыкального каталога.')
    }
    const get = (pathname, params) => requestSlot(() => deezer(pathname, params, searchSignal))
    const getLastfm = (method, params) => requestSlot(() => lastfm(method, params, searchSignal))
    const resolveOnce = value => {
      const identity = `${recordingIdentity(value)}:${normalizedIsrc(value.isrc)}:${value.duration || ''}`
      if (!resolutions.has(identity)) resolutions.set(identity, resolve(value, searchSignal, get))
      return resolutions.get(identity)
    }
    function add(value, source, rank, options = {}) {
      stats.raw++
      const track = normalizeTrack(value, options)
      if (!track) return
      const identity = recordingIdentity(track)
      if (excluded.has(identity) || excluded.has(track.id) ||
        [track.isrc, ...(track.isrcs || [])].some(code => code && excluded.has(`isrc:${code}`)) ||
        (track.recordingMbid && excluded.has(`mbid:${track.recordingMbid}`))) {
        stats.excluded++
        if (excludedMatches.size < 2000) excludedMatches.add(identity)
        return
      }
      const canonical = ids.get(track.id) || (track.isrc && isrcs.get(track.isrc)) || identity
      const previous = pool.get(canonical)
      const merged = previous ? { ...(track.audioEligible && !previous.audioEligible ? track : previous) } : track
      merged.candidateSources = [...new Set([...(previous?.candidateSources || []), source])]
      merged.catalogRanks = { ...previous?.catalogRanks, [source]: Math.min(previous?.catalogRanks?.[source] || Infinity, rank) }
      if (track.recordingMbid && !merged.recordingMbid) merged.recordingMbid = track.recordingMbid
      if (track.artistMbids?.length) merged.artistMbids = [...new Set([...(merged.artistMbids || []), ...track.artistMbids])]
      if (track.isrcs?.length) merged.isrcs = [...new Set([...(merged.isrcs || []), ...track.isrcs])]
      if (track.isrc && !merged.isrc) merged.isrc = track.isrc
      if (Number.isFinite(track.catalogScore)) merged.catalogScore = Math.max(previous?.catalogScore || 0, track.catalogScore)
      pool.set(canonical, merged)
      ids.set(track.id, canonical)
      if (track.isrc) isrcs.set(track.isrc, canonical)
      if (!sourceLists.has(source)) sourceLists.set(source, [])
      if (!sourceLists.get(source).includes(canonical)) sourceLists.get(source).push(canonical)
    }
    const audioCount = () => [...pool.values()].filter(track => track.audioEligible).length
    async function readStreams(batch) {
      const groups = await mapLimit(batch, 3, async stream => {
        try {
          const data = await get(stream.path, { ...stream.params, index: stream.offset || 0, limit: stream.limit })
          if (!Array.isArray(data.data)) throw error('Музыкальный каталог вернул некорректный список записей.')
          const rows = data.data.slice(0, stream.limit), offset = stream.offset || 0
          stream.offset = offset + rows.length
          stream.pages = (stream.pages || 0) + 1
          stream.exhausted = rows.length < stream.limit || data.total === 0 || (Number.isFinite(data.total) && stream.offset >= data.total)
          return rows.map((value, index) => ({ value, source: stream.source, rank: offset + index + 1, options: stream.options }))
        } catch (cause) { stream.exhausted = true; warn(cause); return [] }
      })
      for (const row of interleave(groups)) add(row.value, row.source, row.rank, row.options)
    }
    let resolved = null
    if (seed?.title && seed?.artist) {
      try { resolved = await resolveOnce(seed) } catch (cause) { warn(cause) }
      if (!resolved) warnings.push('Точный трек в Deezer не подтверждён; чужая запись не подставляется вместо вашего аудио.')
    }

    // Independent sources are always consulted, so a full related-artist list
    // cannot suppress an explicit genre, the sound profile, or public radio.
    const branches = []
    if (credential && seed?.title && seed?.artist) branches.push(async () => {
      const response = await getLastfm('track.getSimilar', { artist: seed.artist, track: seed.title, limit: Math.min(72, Math.max(12, Math.ceil(wanted / 3))) })
      used.add('Last.fm')
      const similar = Array.isArray(response.similartracks?.track) ? response.similartracks.track.slice(0, 72) : []
      const peak = Math.max(1, ...similar.map(track => Number(track.match) || 0))
      let matches = 0
      const values = await mapLimit(similar, 3, async (track, index) => {
        try {
          const metadata = { title: track.name, artist: track.artist?.name, recordingMbid: track.mbid,
            artistMbids: [track.artist?.mbid].filter(isMusicBrainzId) }
          const value = await resolveOnce(metadata)
          return value && { value, rank: index + 1, metadata, score: Number(track.match) / peak }
        } catch (cause) { warn(cause); return null }
      })
      for (const entry of values.filter(Boolean)) {
        matches++
        add(entry.value, 'lastfm-track', entry.rank, { matchType: 'similar-track', discoveredBy: 'Last.fm', catalogScore: entry.score, metadata: entry.metadata })
      }
      if (!matches) {
        const artists = await getLastfm('artist.getSimilar', { artist: seed.artist, limit: 6 })
        const related = Array.isArray(artists.similarartists?.artist) ? artists.similarartists.artist.slice(0, 6) : []
        for (const artist of related) {
          try {
            const top = await getLastfm('artist.getTopTracks', { artist: artist.name, limit: 3 })
            for (const [index, track] of (Array.isArray(top.toptracks?.track) ? top.toptracks.track.slice(0, 3) : []).entries()) {
              const metadata = { title: track.name, artist: artist.name, recordingMbid: track.mbid, artistMbids: [artist.mbid].filter(isMusicBrainzId) }
              const value = await resolveOnce(metadata)
              if (value) add(value, 'lastfm-artist', index + 1, { matchType: 'similar-artist', discoveredBy: 'Last.fm', metadata })
            }
          } catch (cause) { warn(cause) }
        }
      }
    })
    if (resolved && numericId(resolved.artist?.id)) branches.push(async () => {
      const artistLimit = wanted > 72 ? 12 : 8
      const data = await get(`/artist/${resolved.artist.id}/related`, { limit: artistLimit })
      if (!Array.isArray(data.data)) throw error('Музыкальный каталог вернул некорректный список исполнителей.')
      const artists = data.data.filter(artist => numericId(artist.id)).slice(0, artistLimit)
      const batch = artists.map(artist => ({ path: `/artist/${artist.id}/top`, params: {},
        source: 'deezer-related', limit: Math.min(100, Math.max(4, Math.ceil(wanted * 2 / Math.max(1, artists.length)))),
        options: { matchType: 'similar-artist' } }))
      streams.push(...batch)
      await readStreams(batch)
    })
    for (const genre of genreTerms) branches.push(async () => {
      const data = await get('/search/playlist', { q: genre, limit: 8 })
      if (!Array.isArray(data.data)) throw error('Музыкальный каталог вернул некорректный список плейлистов.')
      const seen = new Set()
      const playlists = data.data.filter(playlist => {
        if (!numericId(playlist.id) || playlist.public === false || !key(playlist.title).includes(key(genre)) || seen.has(String(playlist.id))) return false
        seen.add(String(playlist.id)); return true
      }).slice(0, 6)
      const source = `deezer-genre:${genre}`, first = wanted > 200 ? 4 : 2
      const batch = playlists.map(playlist => ({ path: `/playlist/${playlist.id}/tracks`, params: {}, source,
        limit: Math.min(100, Math.max(8, Math.ceil(wanted * 2 / (genreTerms.length * Math.max(1, Math.min(first, playlists.length)))))),
        options: { matchType: explicitGenres.includes(genre) ? 'genre-playlist' : 'audio-profile-search' } }))
      streams.push(...batch.slice(0, first))
      spareStreams.push(...batch.slice(first))
      await readStreams(batch.slice(0, first))
    })
    if (listenbrainz.enabled) branches.push(async () => {
      const result = await listenbrainz.search({ seed, genres: genreTerms, limit: Math.min(72, Math.max(8, Math.ceil(wanted / 4))), signal: searchSignal })
      warnings.push(...result.warnings)
      if (result.tracks.length) used.add('ListenBrainz')
      let misses = 0
      const values = await mapLimit(result.tracks, 3, async metadata => {
        try {
          const value = await resolveOnce(metadata)
          if (!value) misses++
          return value && { value, metadata }
        } catch (cause) { warn(cause); return null }
      })
      for (const entry of values.filter(Boolean)) for (const source of entry.metadata.candidateSources)
        add(entry.value, source, entry.metadata.catalogRanks[source], { discoveredBy: 'ListenBrainz', matchType: 'public-radio', metadata: entry.metadata })
      if (misses) warnings.push(`ListenBrainz: ${misses} записей не удалось точно сопоставить в Deezer.`)
    })
    if (!genreTerms.length && text(query) && key(query) !== 'music') branches.push(async () => {
      const stream = { path: '/search', params: { q: text(query) }, source: 'deezer-search', limit: Math.min(100, wanted * 2), options: { matchType: 'catalog-search' } }
      streams.push(stream)
      await readStreams([stream])
    })
    const results = await Promise.allSettled(branches.map(run => run()))
    for (const result of results) if (result.status === 'rejected') warn(result.reason)
    // Only unique usable previews satisfy the target. Overfetch and bounded
    // extra pages repair duplicate, excluded or metadata-only initial batches.
    for (let pass = 0; pass < 2 && audioCount() < wanted && !searchSignal.aborted && stats.requests < requestBudget; pass++) {
      const extra = spareStreams.splice(0, 4)
      const active = streams.filter(stream => !stream.exhausted && stream.pages < 3)
      streams.push(...extra)
      if (!extra.length && !active.length) break
      await readStreams([...extra, ...active])
    }
    alive(signal)
    if (searchSignal.aborted) warnings.push('Музыкальный каталог: время сбора кандидатов истекло; показана доступная часть.')
    const tracks = balancedCandidates(pool, sourceLists, wanted, explicitGenres)
    stats.unique = pool.size
    stats.audioEligible = audioCount()
    stats.selected = tracks.length
    stats.selectedAudioEligible = tracks.filter(track => track.audioEligible).length
    stats.excludedIdentities = [...excludedMatches]
    for (const track of tracks) for (const source of track.candidateSources) stats.sourceCounts[source] = (stats.sourceCounts[source] || 0) + 1
    return { tracks, warnings: [...new Set(warnings)].slice(0, 8), providers: [...used], requiredCredentials: [], stats }
  }

  async function fetchAudio(track, signal) {
    alive(signal)
    if (!validateTrack(track) || !track.audioEligible) throw error('Для этого трека нет доступного аудиопревью.', 422)
    let audioUrl = track.audioUrl
    for (let attempt = 0; attempt < 2; attempt++) {
      // CDN addresses are accepted only from the official preview endpoint.
      if (!isDeezerPreviewUrl(audioUrl)) throw error('Недопустимый адрес аудиопревью.')
      const response = await fetchImpl(audioUrl, { signal: combinedSignal(signal, 20000), redirect: 'manual', headers: { Accept: 'audio/mpeg', Range: `bytes=0-${MAX_AUDIO - 1}`, 'User-Agent': userAgent } })
      if ([403, 404, 410].includes(response.status) && attempt === 0) {
        await response.body?.cancel().catch(() => {})
        const fresh = await deezer(`/track/${track.providerTrackId}`, {}, signal)
        if (String(fresh.id) !== track.providerTrackId || !sameRecording({ title: track.title, artist: track.artist, duration: track.duration }, fresh) || !isDeezerPreviewUrl(fresh.preview) || fresh.readable === false) throw error('Аудиопревью больше недоступно.')
        audioUrl = fresh.preview
        continue
      }
      if (!response.ok || !/^audio\/(?:mpeg|mp3)(?:;|$)/i.test(response.headers.get('content-type') || '')) {
        await response.body?.cancel().catch(() => {})
        throw error(`Источник аудиопревью недоступен (HTTP ${response.status}).`)
      }
      const contentRange = response.headers.get('content-range')
      if (contentRange && !/^bytes 0-\d+\/\d+$/.test(contentRange)) {
        await response.body?.cancel().catch(() => {})
        throw error('Источник вернул другой фрагмент аудиопревью.')
      }
      const bytes = await boundedBody(response, MAX_AUDIO)
      if (bytes.length < 128) throw error('Источник вернул пустое аудиопревью.')
      return bytes
    }
    throw error('Аудиопревью недоступно.')
  }

  return { search, fetchAudio, validateTrack, status }
}
