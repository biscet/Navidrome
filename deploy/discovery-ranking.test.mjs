import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rankRecordings, windowSimilarity, preferenceScore, hasVocalAssessment, matchesInstrumentalFilter } from './discovery-ranking.mjs'

const track = (id, score, extra = {}) => ({ id, artist: `Artist ${id}`, title: id, album: `Album ${id}`,
  matchType: 'audio', score, similarities: { mert: score }, ...extra })
const vector = (values, version = 'mert@revision:pool-v3') => ({ values, version })

test('plain model ranking uses window similarity while preserving the displayed centroid cosine', () => {
  const tracks = [track('centroid-best', .9, { similarities: { mert: .2 } }), track('windows-best', .7, { similarities: { mert: .95 } })]
  const result = rankRecordings(tracks, { model: 'mert', diversity: 'close' })
  assert.deepEqual(result.map(t => t.id), ['windows-best', 'centroid-best'])
  assert.equal(result[0].score, .7)
  assert.equal(result[0].rankScore, .95)
})

test('window matching combines centroid and support from two seed segments, and falls back for a legacy cache', () => {
  const query = { embedding: [1, 1], segmentEmbeddings: [{ embedding: [1, 0] }, { embedding: [0, 1] }] }
  const candidate = { values: [1, 0], segmentEmbeddings: [{ embedding: [1, 0] }] }
  assert.ok(Math.abs(windowSimilarity(query, candidate) - (.65 / Math.sqrt(2) + .35 * .5)) < 1e-12)
  assert.ok(Math.abs(windowSimilarity(query, { values: [1, 0] }) - 1 / Math.sqrt(2)) < 1e-12)
})

test('irrelevant evicted likes add no affinity signal and cannot promote catalog insertion order', () => {
  const tracks = [track('first-in-catalog', .8), ...Array.from({ length: 19 }, (_, i) => track(`other${i}`, .7 - i * .01)), track('best-audio', .9)]
  const baseline = rankRecordings(tracks, { model: 'mert', diversity: 'close', limit: 3 })
  const feedback = [{ id: 'evicted', artist: 'Unrelated artist', rating: 'like' }]
  const actual = rankRecordings(tracks, { model: 'mert', diversity: 'close', limit: 3, feedback })
  assert.deepEqual(actual.map(t => t.id), baseline.map(t => t.id))
  assert.equal(actual[0].id, 'best-audio')
})

test('uninformative likes remain neutral when fusion is already active', () => {
  const tracks = [track('a', .7, { similarities: { clap: .3, mert: .7 }, catalogScore: .2 }),
    track('b', .9, { similarities: { clap: .8, mert: .9 }, catalogScore: .9 })]
  const options = { model: 'hybrid', diversity: 'close' }
  const baseline = rankRecordings(tracks, options)
  const actual = rankRecordings(tracks, { ...options, feedback: [{ id: 'missing', artist: 'Not a candidate artist', rating: 'like' }] })
  assert.deepEqual(actual, baseline)
})

test('neutral likes cannot activate catalog fusion or change MMR scaling for a single model', () => {
  const tracks = [track('first', .8, { catalogScore: 1 }),
    ...Array.from({ length: 19 }, (_, i) => track(`other${i}`, .7 - i * .01, { catalogScore: .9 - i * .01 })),
    track('best-audio', .9, { catalogScore: 0 })]
  const vectors = new Map(tracks.map(t => [t.id, { mert: vector(t.id === 'best-audio' ? [1, 0] : [0, 1]) }]))
  const options = { model: 'mert', diversity: 'balanced', vectors }
  const baseline = rankRecordings(tracks, options)
  const actual = rankRecordings(tracks, { ...options, feedback: [{ id: 'absent', artist: 'Unrelated artist', rating: 'like' }] })
  assert.deepEqual(actual, baseline)
})

test('tied audio, catalog, preference and feedback scores receive identical RRF contributions', () => {
  const tracks = [track('a', .8, { catalogRanks: { radio: 1 }, acousticFeatures: { tempoBpm: 150, tempoConfidence: .8 } }),
    track('b', .8, { catalogRanks: { radio: 1 }, acousticFeatures: { tempoBpm: 160, tempoConfidence: .8 } }),
    track('c', .7, { catalogRanks: { radio: 2 }, acousticFeatures: { tempoBpm: 60, tempoConfidence: .8 } })]
  const vectors = new Map([['a', { mert: vector([1, 0]) }], ['b', { mert: vector([1, 0]) }],
    ['c', { mert: vector([-1, 0]) }], ['liked', { mert: vector([1, 0]) }]])
  const options = { model: 'mert', preferences: { tempo: 'fast' }, diversity: 'close', vectors,
    feedback: [{ id: 'liked', artist: 'Liked artist', rating: 'like' }] }
  const rankMap = values => new Map(rankRecordings(values, options).map(t => [t.id, t.rankScore]))
  const first = rankMap(tracks), reversed = rankMap([...tracks].reverse())
  assert.equal(first.get('a'), first.get('b'))
  assert.ok(first.get('a') > first.get('c'))
  for (const [id, score] of first) assert.equal(reversed.get(id), score)
})

test('hybrid disagreement fuses model ranks without treating raw CLAP and MERT scales as interchangeable', () => {
  const tracks = [track('clap-best', .99, { similarities: { clap: .60, mert: .94 } }),
    track('mert-best', .01, { similarities: { clap: .59, mert: .99 } }),
    track('weak-both', 1, { similarities: { clap: .10, mert: .90 } })]
  const result = rankRecordings(tracks, { model: 'hybrid', diversity: 'close' })
  assert.equal(result[0].rankScore, result[1].rankScore)
  assert.equal(result[2].id, 'weak-both')
  assert.ok(result[0].rankScore > result[2].rankScore)
})

test('MMR favors another sound over a near duplicate, while close mode preserves acoustic order', () => {
  const tracks = [track('seed-like', .99), track('near-duplicate', .985), track('different', .97)]
  const vectors = new Map([['seed-like', { mert: vector([1, 0]) }], ['near-duplicate', { mert: vector([1, 0]) }], ['different', { mert: vector([0, 1]) }]])
  const close = rankRecordings(tracks, { model: 'mert', diversity: 'close', vectors })
  const balanced = rankRecordings(tracks, { model: 'mert', diversity: 'balanced', vectors })
  assert.deepEqual(close.map(t => t.id), ['seed-like', 'near-duplicate', 'different'])
  assert.deepEqual(balanced.map(t => t.id), ['seed-like', 'different', 'near-duplicate'])
})

test('missing albums do not exhaust the audio tier or let a catalog score outrank remaining audio', () => {
  const tracks = [track('a', .9, { artist: 'Same artist', album: '' }), track('b', .8, { artist: 'Same artist', album: '' }),
    track('c', .7, { artist: 'Same artist', album: '' }),
    { id: 'catalog', artist: 'Catalog artist', title: 'Catalog', matchType: 'catalog', score: null, catalogScore: 1 }]
  const result = rankRecordings(tracks, { model: 'mert', diversity: 'close' })
  assert.deepEqual(result.map(t => t.id), ['a', 'b', 'c', 'catalog'])
})

test('diversity caps artists and real albums without mixing catalog and acoustic tiers', () => {
  const tracks = [track('a1', .9, { artist: 'A', album: 'First' }), track('a2', .89, { artist: 'A', album: 'First' }),
    track('a3', .88, { artist: 'A', album: 'First' }), track('a4', .87, { artist: 'A', album: 'Second' }),
    track('b', -.2, { artist: 'B' }),
    { id: 'catalog', artist: 'C', title: 'Catalog', matchType: 'catalog', catalogScore: 1 }]
  const balanced = rankRecordings(tracks, { model: 'mert', diversity: 'balanced' })
  assert.deepEqual(balanced.map(t => t.id), ['a1', 'a2', 'a4', 'b', 'catalog'])
  const explore = rankRecordings(tracks, { model: 'mert', diversity: 'explore' })
  assert.deepEqual(explore.map(t => t.id), ['a1', 'b', 'catalog'])
})

test('incompatible or malformed historical embeddings cannot poison feedback or redundancy ranking', () => {
  const tracks = [track('a', .9), track('b', .8)]
  const vectors = new Map([['a', { mert: vector([1, 0]) }], ['b', { mert: vector([1, 0], 'different-revision') }],
    ['damaged-like', { mert: vector([NaN]) }]])
  const result = rankRecordings(tracks, { model: 'mert', diversity: 'balanced', vectors,
    feedback: [{ id: 'damaged-like', artist: 'Other artist', rating: 'like' }] })
  assert.deepEqual(result.map(t => t.id), ['a', 'b'])
  assert.ok(result.every(t => Number.isFinite(t.rankScore)))
})

test('tempo requires confidence and only the vocals choice remains a soft preference', () => {
  assert.equal(preferenceScore({ tempoBpm: 150, tempoConfidence: .2 }, { tempo: 'slow' }), 0)
  assert.equal(preferenceScore({ tempoBpm: 150, tempoConfidence: .8 }, { tempo: 'fast' }), 1)
  assert.equal(preferenceScore({ vocals: { score: .8 } }, { vocals: 'vocals' }), 1)
  assert.equal(preferenceScore({ vocals: { score: .8 } }, { vocals: 'instrumental' }), 0)
})

const assessed = score => ({ vocals: { score, method: 'music-text-prototype-cosine-margin-v1', model: 'clap', calibrated: false } })

test('instrumental eligibility requires a known negative margin from analyzed audio', () => {
  assert.equal(matchesInstrumentalFilter(track('instrumental', .8, { acousticFeatures: assessed(-.000001) })), true)
  for (const score of [0, .01, NaN, Infinity, null, '-0.3'])
    assert.equal(matchesInstrumentalFilter(track('unknown-or-vocal', .9, { acousticFeatures: assessed(score) })), false)
  assert.equal(matchesInstrumentalFilter({ matchType: 'catalog', acousticFeatures: assessed(-.2) }), false)
  assert.equal(matchesInstrumentalFilter(track('missing', .9)), false)
  assert.equal(hasVocalAssessment({ vocals: { ...assessed(-.2).vocals, method: 'probability' } }), false)
  assert.equal(hasVocalAssessment(assessed(-.2), 'muq'), false)
})

test('instrumental filtering preserves similarity ranking and cannot activate catalog fusion', () => {
  const tracks = [track('vocals', 1, { acousticFeatures: assessed(.2) }),
    track('less-similar', .8, { catalogScore: 1, acousticFeatures: assessed(-.5) }),
    track('best-match', .9, { catalogScore: .1, acousticFeatures: assessed(-.000001) }),
    { id: 'catalog-only', matchType: 'catalog', catalogScore: 1 }]
  const result = rankRecordings(tracks, { model: 'mert', diversity: 'close', preferences: { vocals: 'instrumental' } })
  assert.deepEqual(result.map(t => [t.id, t.rankScore]), [['best-match', .9], ['less-similar', .8]])
})
