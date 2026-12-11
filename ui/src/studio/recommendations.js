// The server supplies collaborative recommendations. Local metadata fills gaps
// for tracks without MusicBrainz/Last.fm matches, using only the selected library.
const normal = (value) =>
  String(value || '')
    .trim()
    .toLocaleLowerCase()
const tokens = (values) =>
  new Set(
    (Array.isArray(values) ? values : [values])
      .flatMap((value) => normal(value?.name || value).split(/[,;/|]+/))
      .map((v) => v.trim())
      .filter(Boolean),
  )
const overlap = (a, b) => [...a].some((value) => b.has(value))
const artistKey = (song) => normal(song.artistId || song.artist)
const albumKey = (song) =>
  song.albumId
    ? `id:${song.albumId}`
    : normal(song.album)
      ? `${normal(song.albumArtist || song.artist)}:${normal(song.album)}`
      : ''

export function rankRecommendations({
  songs,
  seed,
  excludedIds = [],
  similarIds = [],
  playlistSongIds = [],
  libraryFallback = false,
  includeSeedAlbum = false,
  limit = 10,
}) {
  const excluded = new Set(
    [...excludedIds, seed.mediaFileId || seed.id].map(String),
  )
  const seen = new Set()
  const seedAlbum = albumKey(seed)
  const genres = tokens([...(seed.genres || []), seed.genre])
  const moods = tokens(seed.tags?.mood)
  const playlist = new Set(playlistSongIds.map(String))
  const external = new Map(
    similarIds.map((id, index) => [String(id), Math.max(16, 28 - index / 3)]),
  )
  const candidates = songs
    .filter((song) => {
      const id = String(song.mediaFileId || song.id)
      if (
        !song.id ||
        song.missing ||
        song.isRadio ||
        (!includeSeedAlbum && seedAlbum && albumKey(song) === seedAlbum) ||
        excluded.has(id) ||
        seen.has(id)
      )
        return false
      seen.add(id)
      return true
    })
    .map((song) => {
      const id = String(song.mediaFileId || song.id)
      const sameArtist =
        !!artistKey(seed) && artistKey(seed) === artistKey(song)
      let similarity =
        (external.get(id) || 0) +
        (sameArtist ? 12 : 0) +
        (playlist.has(id) ? 14 : 0)
      if (
        genres.size &&
        overlap(genres, tokens([...(song.genres || []), song.genre]))
      )
        similarity += 10
      if (moods.size && overlap(moods, tokens(song.tags?.mood))) similarity += 8
      // Year and popularity alone are not evidence that two songs sound alike.
      if (!similarity)
        return { song, score: libraryFallback ? 1 + Math.random() : 0 }
      if (seed.bpm > 0 && song.bpm > 0)
        similarity += Math.max(0, 5 - Math.abs(seed.bpm - song.bpm) / 5)
      if (seed.year > 0 && song.year > 0)
        similarity += Math.max(0, 3 - Math.abs(seed.year - song.year) / 5)
      return {
        song:
          playlist.has(id) && !external.has(id)
            ? { ...song, smartRecommendationSource: 'playlist' }
            : song,
        score:
          similarity +
          (song.starred ? 3 : 0) +
          Math.min(2, (song.rating || 0) / 2),
      }
    })
    .filter((item) => item.score > 0)
  const result = []
  const artists = new Map()
  const albums = new Set()
  let previousArtist = artistKey(seed)
  while (candidates.length && result.length < limit) {
    // Similar-song providers can return an artist's whole album. A score
    // penalty alone still lets it fill the queue, so enforce batch limits.
    const eligible = candidates.filter(
      ({ song }) =>
        (!artistKey(song) || (artists.get(artistKey(song)) || 0) < 2) &&
        (!albumKey(song) || !albums.has(albumKey(song))),
    )
    if (!eligible.length) break
    const differentArtist = eligible.filter(
      ({ song }) =>
        !previousArtist ||
        !artistKey(song) ||
        artistKey(song) !== previousArtist,
    )
    const pool = differentArtist.length ? differentArtist : eligible
    const score = ({ song, score }) =>
      score - (artists.get(artistKey(song)) || 0) * 10
    pool.sort(
      (a, b) =>
        score(b) - score(a) ||
        String(a.song.id).localeCompare(String(b.song.id)),
    )
    const selected = pool[0]
    candidates.splice(candidates.indexOf(selected), 1)
    const { song } = selected
    result.push(song)
    const artist = artistKey(song)
    const album = albumKey(song)
    if (artist) artists.set(artist, (artists.get(artist) || 0) + 1)
    if (album) albums.add(album)
    previousArtist = artist
  }
  return result
}

export async function loadRecommendations({
  provider,
  subsonic,
  seed,
  excludedIds,
  libraries = [],
  externalEnabled = true,
  signal,
}) {
  const externalController = new AbortController()
  const cancel = () => externalController.abort()
  signal?.addEventListener('abort', cancel, { once: true })
  const timeout = setTimeout(cancel, 8000)
  const similar = externalEnabled
    ? subsonic
        .getSimilarSongs2(seed.mediaFileId || seed.id, 60, {
          signal: externalController.signal,
        })
        .then((res) => {
          const response = res.json?.['subsonic-response']
          if (response?.status !== 'ok')
            throw new Error('Similar songs unavailable')
          return response.similarSongs2?.song || []
        })
        .catch((error) => {
          if (signal?.aborted) throw error
          return []
        })
    : Promise.resolve([])
  let library, matches
  try {
    ;[library, matches] = await Promise.all([
      provider.getList('song', {
        pagination: { page: 1, perPage: 0 },
        sort: { field: 'title', order: 'ASC' },
        filter: libraries.length ? { library_id: libraries } : {},
      }),
      similar,
    ])
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', cancel)
  }
  if (signal?.aborted) return []
  const options = {
    songs: library.data,
    seed,
    excludedIds,
    similarIds: matches.map((song) => song.id),
  }
  let result = rankRecommendations(options)
  if (result.length >= 3) return result

  // A listener's own playlists supply context when track tags or external
  // matches are sparse. Always resolve their rows through the selected library.
  if (provider.getPlaylists) {
    try {
      const { data: playlists } = await provider.getPlaylists(
        seed.mediaFileId || seed.id,
      )
      if (signal?.aborted) return []
      const lists = await Promise.allSettled(
        playlists
          .filter((playlist) => playlist.id)
          .slice(0, 6)
          .map((playlist) =>
            provider.getList('playlistTrack', {
              pagination: { page: 1, perPage: 0 },
              sort: { field: 'id', order: 'ASC' },
              filter: { playlist_id: playlist.id },
            }),
          ),
      )
      if (signal?.aborted) return []
      options.playlistSongIds = lists.flatMap((list) =>
        list.status === 'fulfilled'
          ? list.value.data.map((song) => song.mediaFileId || song.id)
          : [],
      )
      result = rankRecommendations(options)
    } catch {
      // The library request above must succeed. Optional playlist context may
      // fail without turning a playable library into a dead-end queue.
    }
  }
  if (signal?.aborted) return []
  if (result.length) return result

  // Keep infinite playback alive when there is no similarity evidence. Mark
  // exploration explicitly, retaining exclusions and the same diversity caps.
  result = rankRecommendations({ ...options, libraryFallback: true })
  if (!result.length) {
    // A collection may contain only the starting album. Admit a single song
    // from it as a last resort, never queue the entire album as recommendations.
    result = rankRecommendations({
      ...options,
      libraryFallback: true,
      includeSeedAlbum: true,
    })
  }
  return result.map((song) => ({
    ...song,
    smartRecommendationSource: 'library',
  }))
}
