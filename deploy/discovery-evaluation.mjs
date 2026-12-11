// Offline evaluation of saved rankings against explicit human judgments.
// No network, model inference, service access or library/database access.
import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const own = (value, key) => Object.hasOwn(value, key)
const object = value => value && typeof value === 'object' && !Array.isArray(value)
const validId = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 300
const check = (condition, message) => { if (!condition) throw new Error(message) }
const nameKey = value => String(value || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
const metadataName = value => nameKey(object(value) ? value.name : value)
const mean = values => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null
const dcg = grades => grades.reduce((sum, grade, index) => sum + (2 ** grade - 1) / Math.log2(index + 2), 0)
const METRICS = ['precision', 'recall', 'ndcg', 'artistDiversity', 'albumDiversity', 'albumMetadataCoverage', 'resultCoverage', 'judgmentCoverage', 'audioCoverage']

function validate(input, ks, relevantGrade) {
  check(object(input) && input.version === 1, 'Expected a version: 1 evaluation dataset.')
  check(Array.isArray(input.queries) && input.queries.length > 0 && input.queries.length <= 500, 'queries must contain 1–500 query IDs or query objects.')
  const queries = input.queries.map(value => typeof value === 'string' ? { id: value } : value)
  check(queries.every(query => object(query) && validId(query.id)), 'Every query needs a nonempty string id.')
  const ids = new Set(queries.map(query => query.id))
  check(ids.size === queries.length, 'Query IDs must be unique.')
  check(object(input.runs) && Object.keys(input.runs).length >= 1 && Object.keys(input.runs).length <= 20, 'runs must contain 1–20 named saved runs.')
  check(Array.isArray(ks) && ks.length > 0 && ks.length <= 20 && ks.every(k => Number.isInteger(k) && k > 0 && k <= 1000), 'K values must be integers between 1 and 1000.')
  check(Number.isInteger(relevantGrade) && relevantGrade >= 1 && relevantGrade <= 3, 'relevantGrade must be 1, 2 or 3.')
  const judgments = input.judgments || {}
  check(object(judgments) && Object.keys(judgments).every(id => ids.has(id)), 'judgments must use only declared query IDs.')
  for (const query of queries) {
    if (query.candidateIds !== undefined) {
      check(Array.isArray(query.candidateIds) && query.candidateIds.length <= 10000 && query.candidateIds.every(validId), `Invalid candidateIds for ${query.id}.`)
      check(new Set(query.candidateIds).size === query.candidateIds.length, `Duplicate candidateIds for ${query.id}.`)
    }
    if (!own(judgments, query.id)) continue
    const entry = judgments[query.id]
    check(object(entry) && object(entry.grades), `Judgments for ${query.id} need a grades object.`)
    check(entry.complete === undefined || typeof entry.complete === 'boolean', `complete must be boolean for ${query.id}.`)
    for (const [id, grade] of Object.entries(entry.grades)) {
      check(validId(id) && Number.isInteger(grade) && grade >= 0 && grade <= 3, `Grades must be integers 0–3 for ${query.id}.`)
      if (query.candidateIds) check(query.candidateIds.includes(id), `Judgment ${id} is outside candidateIds for ${query.id}.`)
    }
    if (entry.complete && query.candidateIds)
      check(query.candidateIds.every(id => own(entry.grades, id)), `Complete judgments have missing candidateIds for ${query.id}.`)
  }
  for (const [run, results] of Object.entries(input.runs)) {
    check(validId(run) && object(results), 'Each named run must map query IDs to ranked arrays.')
    check(Object.keys(results).every(id => ids.has(id)), `Run ${run} contains a query outside the declared universe.`)
    for (const [queryId, tracks] of Object.entries(results)) {
      check(Array.isArray(tracks) && tracks.length <= 1000 && tracks.every(track => object(track) && validId(track.id)), `Invalid ranked tracks for ${run}/${queryId}.`)
      check(new Set(tracks.map(track => track.id)).size === tracks.length, `Duplicate recording IDs in ${run}/${queryId}; deduplicate before evaluation.`)
    }
  }
  return { queries, judgments, ks: [...new Set(ks)].sort((a, b) => a - b) }
}

function perQuery(query, ranking, judgments, k, relevantGrade) {
  const result = { queryId: query.id, k, present: ranking !== undefined, returned: 0,
    precision: null, recall: null, ndcg: null, artistDiversity: null, artistCount: null,
    albumDiversity: null, albumCount: null, albumMetadataCoverage: null,
    resultCoverage: null, judgmentCoverage: null, audioCoverage: null, relevanceReason: null }
  if (ranking === undefined) return { ...result, relevanceReason: 'missing_ranking' }
  const top = ranking.slice(0, k), grades = judgments?.grades || {}
  result.returned = top.length
  result.resultCoverage = top.length / k
  if (top.length) {
    const artists = top.map(track => metadataName(track.artist))
    if (artists.every(Boolean)) {
      result.artistCount = new Set(artists).size
      result.artistDiversity = result.artistCount / top.length
    }
    const albums = top.map(track => {
      const title = metadataName(track.album), artist = metadataName(track.albumArtist) || metadataName(track.artist)
      return title && artist ? JSON.stringify([artist, title]) : null
    })
    result.albumMetadataCoverage = albums.filter(Boolean).length / top.length
    if (albums.every(Boolean)) {
      result.albumCount = new Set(albums).size
      result.albumDiversity = result.albumCount / top.length
    }
    result.judgmentCoverage = top.filter(track => own(grades, track.id)).length / top.length
    const analyzed = top.map(track => typeof track.analyzed === 'boolean' ? track.analyzed :
      track.matchType === 'audio' ? true : track.matchType === 'catalog' ? false : null)
    if (analyzed.every(value => value !== null)) result.audioCoverage = analyzed.filter(Boolean).length / top.length
  } else { result.artistCount = 0; result.albumCount = 0 }
  if (!judgments || !Object.keys(grades).length) return { ...result, relevanceReason: 'missing_human_judgments' }
  if (!judgments.complete) return { ...result, relevanceReason: 'incomplete_judgment_pool' }
  if (top.some(track => !own(grades, track.id))) return { ...result, relevanceReason: 'unjudged_retrieved_recordings' }
  const universe = query.candidateIds || Object.keys(grades)
  const relevant = universe.filter(id => grades[id] >= relevantGrade)
  const retrievedRelevant = top.filter(track => grades[track.id] >= relevantGrade).length
  // K stays the denominator even for a short ranking: unfilled slots receive no credit.
  result.precision = retrievedRelevant / k
  if (relevant.length) result.recall = retrievedRelevant / relevant.length
  const ideal = dcg(universe.map(id => grades[id]).sort((a, b) => b - a).slice(0, k))
  if (ideal > 0) result.ndcg = dcg(top.map(track => grades[track.id])) / ideal
  if (!relevant.length || ideal === 0) result.relevanceReason = 'no_relevant_judgments'
  return result
}

export function evaluateDiscovery(input, { ks = [5, 10, 20], relevantGrade = 1 } = {}) {
  const prepared = validate(input, ks, relevantGrade)
  const { queries, judgments } = prepared
  const output = { version: 1, scope: 'declared human-judged candidate pools; not whole-catalog recall',
    relevantGrade, queryIds: queries.map(query => query.id), ks: prepared.ks, runs: {}, comparisons: [] }
  for (const [name, results] of Object.entries(input.runs)) {
    const present = queries.filter(query => own(results, query.id)).length
    const run = { queryCoverage: present / queries.length, presentQueries: present, totalQueries: queries.length,
      nonemptyQueries: queries.filter(query => own(results, query.id) && results[query.id].length).length, at: {} }
    for (const k of prepared.ks) {
      const rows = queries.map(query => perQuery(query, own(results, query.id) ? results[query.id] : undefined,
        own(judgments, query.id) ? judgments[query.id] : undefined, k, relevantGrade))
      const summary = {}
      for (const metric of METRICS) {
        const known = rows.filter(row => Number.isFinite(row[metric]))
        summary[metric] = { mean: mean(known.map(row => row[metric])), evaluatedQueries: known.length,
          totalQueries: queries.length, unknownQueries: queries.length - known.length }
      }
      run.at[k] = { summary, queries: rows }
    }
    Object.defineProperty(output.runs, name, { value: run, enumerable: true })
  }
  // Pair only the SAME queries with known values in both runs. A missing query
  // or missing human grade is never coerced to zero or silently dropped from a
  // denominator: the paired IDs and availability are part of the result.
  const [baseline, ...candidates] = Object.keys(input.runs)
  for (const candidate of candidates) for (const k of prepared.ks) {
    const first = output.runs[baseline].at[k].queries, second = output.runs[candidate].at[k].queries
    const metrics = {}
    for (const metric of METRICS) {
      const paired = first.map((row, index) => ({ queryId: row.queryId, before: row[metric], after: second[index][metric] }))
        .filter(pair => Number.isFinite(pair.before) && Number.isFinite(pair.after))
      const baselineMean = mean(paired.map(pair => pair.before)), candidateMean = mean(paired.map(pair => pair.after))
      metrics[metric] = { baselineMean, candidateMean, delta: paired.length ? candidateMean - baselineMean : null,
        pairedQueries: paired.length, totalQueries: queries.length, queryIds: paired.map(pair => pair.queryId) }
    }
    output.comparisons.push({ baseline, candidate, k, metrics })
  }
  return output
}

async function main(args) {
  const inputPath = args.shift()
  check(inputPath && !inputPath.startsWith('--'), 'Usage: node deploy/discovery-evaluation.mjs dataset.json [--k 5,10,20] [--out result.json]')
  let outputPath, ks
  while (args.length) {
    const flag = args.shift(), value = args.shift()
    check(value && ['--k', '--out'].includes(flag), 'Only --k <comma-separated integers> and --out <path> are supported.')
    if (flag === '--k') ks = value.split(',').map(Number)
    else outputPath = value
  }
  check(!outputPath || path.resolve(outputPath) !== path.resolve(inputPath), 'The output must not overwrite the input dataset.')
  const info = await fs.stat(inputPath)
  check(info.isFile() && info.size <= 20 * 1024 * 1024, 'Input must be a regular JSON file no larger than 20 MiB.')
  const input = JSON.parse(await fs.readFile(inputPath, 'utf8'))
  const result = JSON.stringify(evaluateDiscovery(input, { ...(ks ? { ks } : {}) }), null, 2) + '\n'
  if (outputPath) await fs.writeFile(outputPath, result)
  else process.stdout.write(result)
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
  main(process.argv.slice(2)).catch(error => { process.stderr.write(`Discovery evaluation: ${error.message}\n`); process.exitCode = 1 })
