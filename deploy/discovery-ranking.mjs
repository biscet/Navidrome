// Search budgets count recordings, not neural-network calls. Hybrid uses two
// encoders per recording, sequentially, within the worker's single inference slot.
export const SEARCH_DEPTHS = Object.freeze({
  fast: { candidates: 72, analyze: 24, results: 12 },
  balanced: { candidates: 200, analyze: 64, results: 24 },
  deep: { candidates: 400, analyze: 120, results: 36 },
})
export const normalizedName = value => String(value || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
export const identity = track => `${normalizedName(track.artist?.name || track.artist)}:${normalizedName(track.title || track.name)}`
export function cosine(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || !a.length || a.length !== b.length || [...a, ...b].some(v => !Number.isFinite(v)))
    throw Object.assign(new Error('Модель вернула несовместимые эмбеддинги.'), { status: 502 })
  let dot = 0, na = 0, nb = 0
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] ** 2; nb += b[i] ** 2 }
  if (!na || !nb) throw Object.assign(new Error('Модель вернула пустой вектор.'), { status: 502 })
  return Math.max(-1, Math.min(1, dot / Math.sqrt(na * nb)))
}

export function windowSimilarity(query, candidate) {
  const centroid = cosine(query.embedding || query.values, candidate.embedding || candidate.values)
  const a = query.segmentEmbeddings || [], b = candidate.segmentEmbeddings || []
  if (!a.length || !b.length) return centroid
  // Each candidate window must agree with more than an isolated seed fragment.
  const coverage = b.map(segment => {
    const best = a.map(q => cosine(q.embedding, segment.embedding)).sort((x, y) => y - x).slice(0, 2)
    return best.reduce((sum, value) => sum + value, 0) / best.length
  })
  return .65 * centroid + .35 * coverage.reduce((sum, value) => sum + value, 0) / coverage.length
}

export function preferenceScore(features, preferences = {}) {
  let score = 0
  if (Number.isFinite(features?.tempoBpm) && features.tempoConfidence >= .35 && preferences.tempo) {
    const [low, high] = { slow: [0, 90], moderate: [90, 125], fast: [125, 250] }[preferences.tempo] || [0, 300]
    const bpm = features.tempoBpm
    score += bpm >= low && bpm <= high ? 1 : -Math.min(1, Math.min(Math.abs(bpm - low), Math.abs(bpm - high)) / 50)
  }
  if (Number.isFinite(features?.vocals?.score) && preferences.vocals === 'vocals') {
    // Vocals remain a preference; instrumental is a separate eligibility filter.
    score += Math.max(-1, Math.min(1, features.vocals.score * 5))
  }
  return score
}

export function hasVocalAssessment(features, model = features?.vocals?.model) {
  const vocals = features?.vocals
  return ['clap', 'music-clap', 'muq'].includes(model) && vocals?.model === model &&
    vocals.method === 'music-text-prototype-cosine-margin-v1' && vocals.calibrated === false && Number.isFinite(vocals.score)
}

export function matchesInstrumentalFilter(track) {
  // Zero is undecided. A negative signed margin supports instrumental audio;
  // it is not a probability or a guarantee about the unobserved full recording.
  return track.matchType === 'audio' && hasVocalAssessment(track.acousticFeatures) && track.acousticFeatures.vocals.score < 0
}

function sharedSimilarity(first, second, keys) {
  const values = []
  for (const key of keys) {
    const a = first[key], b = second[key]
    if (!a?.version || a.version !== b?.version || !a.values || !b.values) continue
    // Historical entries may have been evicted, superseded or damaged. Such
    // entries provide no affinity evidence; they cannot invalidate this search.
    try { values.push(cosine(a.values, b.values)) } catch { /* incompatible cache */ }
  }
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null
}

export function rankRecordings(tracks, { model, diversity = 'balanced', limit = 24, preferences = {}, feedback = [], vectors = new Map() } = {}) {
  if (preferences.vocals === 'instrumental') {
    tracks = tracks.filter(matchesInstrumentalFilter)
    // Filtering must not introduce preference/catalog fusion or favor a larger
    // negative vocal margin over a better match to the user's reference.
    preferences = { ...preferences, vocals: '' }
  }
  const audio = tracks.filter(t => t.matchType === 'audio')
  const keys = [...new Set(audio.flatMap(t => Object.keys(t.similarities || {})))]
  const hasPreferences = Object.values(preferences).some(Boolean)
  const liked = feedback.filter(t => t.rating === 'like').slice(-20)
  const affinities = new Map()
  if (liked.length) for (const track of audio) {
    const own = vectors.get(track.id) || {}
    const affinity = liked.reduce((sum, like) => {
      const known = vectors.get(like.id) || {}
      const similarity = sharedSimilarity(own, known, keys), artist = normalizedName(like.artist)
      return sum + (similarity ?? (artist && artist === normalizedName(track.artist) ? .6 : 0))
    }, 0) / liked.length
    affinities.set(track.id, affinity)
  }
  const hasAffinity = new Set(affinities.values()).size > 1
  // An unusable/flat like must not even switch a single model into fusion:
  // doing so would activate catalog RRF and change the diversity score scale.
  const fuse = model === 'hybrid' || hasPreferences || hasAffinity
  const ranks = new Map(tracks.map(t => [t.id, 0]))
  const addRanking = (items, weight, score) => {
    const ordered = items.map(track => ({ track, value: score(track) }))
      .filter(item => Number.isFinite(item.value)).sort((a, b) => b.value - a.value)
    for (let start = 0; start < ordered.length;) {
      let end = start + 1
      while (end < ordered.length && ordered[end].value === ordered[start].value) end++
      // Give every member of a tie its average rank. Catalog insertion order
      // must not fabricate a preference between equal scores.
      const contribution = weight / (20 + (start + 1 + end) / 2)
      for (let index = start; index < end; index++) {
        const id = ordered[index].track.id
        ranks.set(id, ranks.get(id) + contribution)
      }
      start = end
    }
  }
  if (fuse) {
    for (const key of keys) addRanking(audio, 1, t => t.similarities?.[key])
    const catalog = audio.filter(t => Number.isFinite(t.catalogScore) || Object.keys(t.catalogRanks || {}).length)
    if (catalog.length) addRanking(catalog, .3, t => Number.isFinite(t.catalogScore) ? t.catalogScore :
      Math.max(0, ...Object.values(t.catalogRanks || {}).filter(rank => Number.isFinite(rank) && rank > 0).map(rank => 1 / rank)))
    const preferencesRanked = audio.map(t => ({ track: t, value: preferenceScore(t.acousticFeatures, preferences) }))
    if (hasPreferences && new Set(preferencesRanked.map(t => t.value)).size > 1)
      addRanking(audio, .35, t => preferenceScore(t.acousticFeatures, preferences))
    if (hasAffinity) addRanking(audio, .2, t => affinities.get(t.id))
  }
  const candidates = tracks.map(t => ({ ...t, rankScore: fuse ? ranks.get(t.id) : t.similarities?.[model] ?? t.score ?? t.catalogScore ?? 0 }))
    .sort((a, b) => Number(b.matchType === 'audio') - Number(a.matchType === 'audio') || b.rankScore - a.rankScore)
  const chosen = [], artists = new Map(), albums = new Map()
  const cap = { close: 4, balanced: 3, explore: 1 }[diversity] || 3
  while (candidates.length && chosen.length < limit) {
    // Re-rank redundancy within the acoustic tier; catalog entries never outrank analyzed audio.
    let best = -1, bestValue = -Infinity
    const hasAudio = candidates.some(t => t.matchType === 'audio' && (artists.get(normalizedName(t.artist)) || 0) < cap && (!t.album || (albums.get(`${normalizedName(t.artist)}:${normalizedName(t.album)}`) || 0) < 2))
    for (let i = 0; i < candidates.length; i++) {
      const t = candidates[i], artist = normalizedName(t.artist), album = `${artist}:${normalizedName(t.album)}`
      if ((artists.get(artist) || 0) >= cap || (t.album && (albums.get(album) || 0) >= 2) || (hasAudio && t.matchType !== 'audio')) continue
      const similarityToChosen = chosen.map(previous => {
        const own = vectors.get(t.id) || {}, selected = vectors.get(previous.id) || {}
        return sharedSimilarity(own, selected, keys) ?? 0
      })
      const redundancy = Math.max(0, ...similarityToChosen)
      const penalty = diversity === 'close' ? 0 : (artists.get(artist) || 0) * (fuse ? .003 : .015) +
        (diversity === 'explore' ? .18 : .04) * redundancy * (fuse ? .05 : 1)
      const value = t.rankScore - penalty
      if (value > bestValue) { best = i; bestValue = value }
    }
    if (best < 0) break
    const [track] = candidates.splice(best, 1), artist = normalizedName(track.artist), album = `${artist}:${normalizedName(track.album)}`
    artists.set(artist, (artists.get(artist) || 0) + 1); albums.set(album, (albums.get(album) || 0) + 1)
    chosen.push(track)
  }
  return chosen
}
