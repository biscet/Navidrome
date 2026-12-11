import { test } from 'node:test'
import assert from 'node:assert/strict'
import { evaluateDiscovery } from './discovery-evaluation.mjs'

const track = (id, artist = id, matchType = 'audio') => ({ id, artist, matchType })
const dataset = () => ({ version: 1, queries: [{ id: 'q1', candidateIds: ['a', 'b', 'c', 'd'] }],
  judgments: { q1: { complete: true, grades: { a: 3, b: 1, c: 0, d: 2 } } },
  runs: { baseline: { q1: [track('a', 'Artist A'), track('c', 'Artist A', 'catalog'), track('b')] },
    candidate: { q1: [track('a', 'Artist A'), track('d', 'Artist D'), track('b')] } } })

test('known human grades yield hand-calculated Recall@K, NDCG@K, artist diversity and coverage', () => {
  const result = evaluateDiscovery(dataset(), { ks: [2] })
  const before = result.runs.baseline.at[2].queries[0], after = result.runs.candidate.at[2].queries[0]
  assert.equal(before.precision, 1 / 2)
  assert.equal(after.precision, 1)
  assert.equal(before.recall, 1 / 3)
  assert.equal(after.recall, 2 / 3)
  assert.ok(Math.abs(before.ndcg - 7 / (7 + 3 / Math.log2(3))) < 1e-12)
  assert.equal(after.ndcg, 1)
  assert.equal(before.artistDiversity, .5)
  assert.equal(after.artistDiversity, 1)
  assert.equal(before.audioCoverage, .5)
  assert.equal(after.audioCoverage, 1)
  assert.equal(before.resultCoverage, 1)
  assert.equal(before.judgmentCoverage, 1)
  assert.equal(result.runs.baseline.queryCoverage, 1)
  assert.equal(result.comparisons[0].metrics.recall.delta, 1 / 3)
  assert.equal(result.comparisons[0].metrics.precision.delta, 1 / 2)
})

test('Precision@K keeps K as denominator for short and empty completed rankings', () => {
  const input = dataset()
  input.runs.baseline.q1 = [track('a'), track('c')]
  input.runs.candidate.q1 = []
  const result = evaluateDiscovery(input, { ks: [2, 10] })
  assert.equal(result.runs.baseline.at[2].queries[0].precision, 1 / 2)
  assert.equal(result.runs.baseline.at[10].queries[0].precision, 1 / 10)
  assert.equal(result.runs.baseline.at[10].queries[0].resultCoverage, 2 / 10)
  assert.equal(result.runs.candidate.at[10].queries[0].precision, 0)
  assert.equal(result.comparisons.find(value => value.k === 10).metrics.precision.delta, -1 / 10)
})

test('absent human judgments remain unknown and never produce a zero-quality winner', () => {
  const input = dataset()
  delete input.judgments
  const result = evaluateDiscovery(input, { ks: [2] })
  const row = result.runs.baseline.at[2].queries[0]
  assert.equal(row.precision, null)
  assert.equal(row.recall, null)
  assert.equal(row.ndcg, null)
  assert.equal(row.relevanceReason, 'missing_human_judgments')
  assert.equal(row.judgmentCoverage, 0)
  assert.equal(result.runs.baseline.at[2].summary.recall.mean, null)
  assert.equal(result.runs.baseline.at[2].summary.recall.unknownQueries, 1)
  assert.equal(result.comparisons[0].metrics.recall.pairedQueries, 0)
  assert.equal(result.comparisons[0].metrics.recall.delta, null)
  assert.equal(result.runs.baseline.at[2].summary.precision.unknownQueries, 1)
  assert.equal(result.comparisons[0].metrics.precision.pairedQueries, 0)
  assert.equal(result.comparisons[0].metrics.precision.delta, null)
})

test('partial judgments and newly retrieved unjudged recordings are not treated as irrelevant', () => {
  const input = dataset()
  input.judgments.q1.complete = false
  assert.equal(evaluateDiscovery(input, { ks: [2] }).runs.baseline.at[2].queries[0].relevanceReason, 'incomplete_judgment_pool')
  assert.equal(evaluateDiscovery(input, { ks: [2] }).runs.baseline.at[2].queries[0].precision, null)
  input.judgments.q1.complete = true
  input.runs.candidate.q1 = [track('a'), track('outside-judgment-pool')]
  const result = evaluateDiscovery(input, { ks: [2] })
  assert.equal(result.runs.candidate.at[2].queries[0].relevanceReason, 'unjudged_retrieved_recordings')
  assert.equal(result.runs.candidate.at[2].queries[0].recall, null)
  assert.equal(result.runs.candidate.at[2].queries[0].precision, null)
  assert.equal(result.runs.candidate.at[2].queries[0].judgmentCoverage, .5)
  assert.equal(result.comparisons[0].metrics.ndcg.pairedQueries, 0)
})

test('a missing run query is unknown; an explicitly empty ranking is a real zero recall', () => {
  const input = { version: 1, queries: ['q1', 'q2'], judgments: {
    q1: { complete: true, grades: { a: 3 } }, q2: { complete: true, grades: { a: 3 } } },
    runs: { baseline: { q1: [track('a')], q2: [track('a')] }, candidate: { q1: [] } } }
  const result = evaluateDiscovery(input, { ks: [1] })
  const [empty, missing] = result.runs.candidate.at[1].queries
  assert.equal(empty.recall, 0)
  assert.equal(empty.precision, 0)
  assert.equal(empty.ndcg, 0)
  assert.equal(empty.resultCoverage, 0)
  assert.equal(missing.recall, null)
  assert.equal(missing.precision, null)
  assert.equal(missing.relevanceReason, 'missing_ranking')
  assert.equal(result.runs.candidate.queryCoverage, .5)
  assert.deepEqual(result.comparisons[0].metrics.recall.queryIds, ['q1'])
  assert.equal(result.comparisons[0].metrics.recall.delta, -1)
})

test('comparisons pair exactly the same judged queries instead of comparing different known subsets', () => {
  const input = { version: 1, queries: ['q1', 'q2'], judgments: {
    q1: { complete: true, grades: { a: 3 } }, q2: { complete: true, grades: { a: 3 } } },
    runs: { baseline: { q1: [track('a')], q2: [track('unjudged')] }, candidate: { q1: [track('unjudged')], q2: [track('a')] } } }
  const result = evaluateDiscovery(input, { ks: [1] })
  assert.equal(result.runs.baseline.at[1].summary.recall.mean, 1)
  assert.equal(result.runs.candidate.at[1].summary.recall.mean, 1)
  assert.equal(result.comparisons[0].metrics.recall.pairedQueries, 0)
  assert.equal(result.comparisons[0].metrics.recall.baselineMean, null)
  assert.equal(result.comparisons[0].metrics.recall.delta, null)
  assert.equal(result.comparisons[0].metrics.precision.pairedQueries, 0)
})

test('no relevant judgments make recall and NDCG undefined rather than zero', () => {
  const input = dataset()
  input.judgments.q1.grades = { a: 0, b: 0, c: 0, d: 0 }
  const row = evaluateDiscovery(input, { ks: [2] }).runs.baseline.at[2].queries[0]
  assert.equal(row.recall, null)
  assert.equal(row.precision, 0)
  assert.equal(row.ndcg, null)
  assert.equal(row.relevanceReason, 'no_relevant_judgments')
})

test('album diversity uses normalized album artist and title, with explicit metadata coverage', () => {
  const input = dataset()
  input.runs.baseline.q1 = [
    { ...track('a', 'Singer A'), album: 'Best Óf', albumArtist: 'Various Artists' },
    { ...track('b', 'Singer B'), album: { name: 'best.of' }, albumArtist: { name: 'Various Artists' } },
  ]
  input.runs.candidate.q1 = [
    { ...track('a', 'Singer A'), album: 'Best Of' },
    { ...track('b', 'Singer B'), album: 'Best Of' },
  ]
  const result = evaluateDiscovery(input, { ks: [2] })
  const first = result.runs.baseline.at[2].queries[0], second = result.runs.candidate.at[2].queries[0]
  assert.equal(first.albumCount, 1)
  assert.equal(first.albumDiversity, .5)
  assert.equal(first.albumMetadataCoverage, 1)
  assert.equal(second.albumCount, 2)
  assert.equal(second.albumDiversity, 1)
  assert.equal(result.comparisons[0].metrics.albumDiversity.delta, .5)
  delete input.runs.candidate.q1[1].album
  const missing = evaluateDiscovery(input, { ks: [2] }).runs.candidate.at[2].queries[0]
  assert.equal(missing.albumMetadataCoverage, .5)
  assert.equal(missing.albumCount, null)
  assert.equal(missing.albumDiversity, null)
})

test('artist identity normalization avoids inflated diversity and missing metadata stays unknown', () => {
  const input = dataset()
  input.runs.baseline.q1 = [track('a', 'DJ Fóo'), track('b', 'dj.foo')]
  input.runs.candidate.q1 = [{ id: 'a' }, { id: 'b' }]
  const result = evaluateDiscovery(input, { ks: [2] })
  assert.equal(result.runs.baseline.at[2].queries[0].artistDiversity, .5)
  assert.equal(result.runs.candidate.at[2].queries[0].artistDiversity, null)
  assert.equal(result.runs.candidate.at[2].queries[0].audioCoverage, null)
  assert.ok(Number.isFinite(result.runs.candidate.at[2].queries[0].recall))
})

test('duplicate rankings and mismatched query universes are rejected before metrics can be inflated', () => {
  const duplicate = dataset()
  duplicate.runs.baseline.q1 = [track('a'), track('a')]
  assert.throws(() => evaluateDiscovery(duplicate), /Duplicate recording IDs/)
  const extra = dataset()
  extra.runs.candidate.unplanned = []
  assert.throws(() => evaluateDiscovery(extra), /outside the declared universe/)
  const duplicateQuery = dataset()
  duplicateQuery.queries.push('q1')
  assert.throws(() => evaluateDiscovery(duplicateQuery), /Query IDs must be unique/)
})

test('a complete pool must actually be fully judged, and grades cannot masquerade as model scores', () => {
  const input = dataset()
  delete input.judgments.q1.grades.d
  assert.throws(() => evaluateDiscovery(input), /Complete judgments have missing/)
  input.judgments.q1.grades.d = .92
  assert.throws(() => evaluateDiscovery(input), /Grades must be integers 0–3/)
})

test('recall relevance threshold is explicit and does not rescale graded NDCG', () => {
  const first = evaluateDiscovery(dataset(), { ks: [3], relevantGrade: 1 }).runs.baseline.at[3].queries[0]
  const second = evaluateDiscovery(dataset(), { ks: [3], relevantGrade: 2 }).runs.baseline.at[3].queries[0]
  assert.equal(first.recall, 2 / 3)
  assert.equal(second.recall, 1 / 2)
  assert.equal(first.precision, 2 / 3)
  assert.equal(second.precision, 1 / 3)
  assert.equal(first.ndcg, second.ndcg)
})
