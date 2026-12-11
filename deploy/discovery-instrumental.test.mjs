import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createDiscovery } from './discovery.mjs'

const models = ['clap', 'music-clap', 'muq', 'mert', 'hybrid']
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const response = data => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })
const assessment = (model, score) => ({ score, model, method: 'music-text-prototype-cosine-margin-v1', calibrated: false, confidence: 'low' })
const candidate = (name, extra = {}) => ({ id: sha(name).slice(0, 32), title: name, artist: `Artist ${name}`, album: `Album ${name}`,
  source: 'Test catalog', url: `https://catalog.test/${name}`, audioUrl: `https://audio.test/${name}`, audioEligible: true, ...extra })
const defaultTracks = [candidate('vocal'), candidate('near', { catalogScore: 0 }), candidate('far', { catalogScore: 1 }),
  candidate('neutral'), candidate('unknown'), candidate('catalog', { audioEligible: false })]
const trackInput = { mode: 'track', model: 'mert', referenceId: 'reference', subsonic: { u: 'user', t: 'token', s: 'salt' }, depth: 'fast', options: { diversity: 'close' } }
const instrumental = { vocals: 'instrumental' }
const fragment = { startSeconds: 80, endSeconds: 105 }

function harness({ tracks = defaultTracks, cacheDir = '', configure = {} } = {}) {
  const calls = [], searches = [], downloads = []
  const state = { revision: {}, generation: 1, scores: { vocal: .2, near: -.000001, far: -.4, neutral: 0 }, ...configure }
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(input)
    if (url.hostname === 'navidrome.test') {
      if (url.pathname === '/api/song') return response([])
      if (url.pathname === '/api/song/reference') return response({ id: 'reference', title: 'Original reference', artist: 'Original artist', genre: 'Original genre', duration: 240 })
      if (url.pathname === '/rest/stream') return new Response('full reference', { headers: { 'Content-Type': 'audio/mpeg' } })
    }
    assert.equal(url.hostname, 'worker.test')
    if (url.pathname === '/health') return response({ version: 3, ready: true, models: Object.fromEntries(models.filter(m => m !== 'hybrid').map(m => [m, { enabled: !state.disabled?.includes(m), state: 'ready' }])) })
    const model = url.searchParams.get('model') || JSON.parse(init.body).model
    const label = url.pathname === '/embed/audio' ? Buffer.from(init.body).toString() : JSON.parse(init.body).text
    calls.push({ model, label, path: url.pathname })
    const name = label.split(':')[0]
    const values = name === 'far' ? [.6, .8] : name === 'near' ? [.98, .2] : [1, 0]
    const revision = state.revision[model] || 'r1'
    const result = { model, modelId: `test-${model}`, revision, embeddingVersion: 'pool-v2', dimension: 2, embedding: values }
    if (url.pathname === '/embed/audio') {
      Object.assign(result, { audioSha256: sha(init.body), analysis: { sourceDurationSeconds: 30, analyzedDurationSeconds: 30, segments: [{ startSeconds: 0, durationSeconds: 30 }] } })
      const vocals = model === 'mert' || state.scores[name] === undefined ? null : assessment(model, state.scores[name])
      result.acousticFeatures = { vocals: state.vocalsOverride?.(name, model, vocals) ?? vocals }
    }
    if (state.embedOverride) state.embedOverride(result, { model, label, name })
    return response(result)
  }
  const providers = { status: () => ({}), validateTrack: track => Boolean(track.id),
    search: async input => { searches.push(input); return { tracks, warnings: [] } },
    fetchAudio: async track => { downloads.push(track.title); return Buffer.from(`${track.title}:${state.generation}`) } }
  const handler = createDiscovery({ upstream: 'https://navidrome.test', workerUrl: 'https://worker.test', token: 'worker-secret',
    cacheDir, fetchImpl, providers, profileEnabled: false, spotify: { enabled: false }, spotifyPlayback: {},
    fragmentEncoder: async (bytes, selection) => { assert.equal(bytes.toString(), 'full reference'); assert.deepEqual(selection, fragment); return Buffer.from('cropped reference') } })
  async function request(route, body) {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
    Object.assign(req, { url: route, method: body === undefined ? 'GET' : 'POST', headers: {
      'x-nd-authorization': `Bearer e30.${Buffer.from(JSON.stringify({ uid: 'alice' })).toString('base64url')}.signature`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }) } })
    const res = new EventEmitter()
    res.writeHead = status => { res.status = status; res.headersSent = true }
    res.end = bytes => { res.data = JSON.parse(bytes); res.ended = true }
    await handler(req, res)
    return res
  }
  async function run(input) {
    const created = await request('/api/discovery/jobs', input)
    assert.equal(created.status, 202, JSON.stringify(created.data))
    for (let turn = 0; turn < 2000; turn++) {
      const job = (await request(`/api/discovery/jobs/${created.data.id}`)).data
      if (['done', 'error', 'cancelled'].includes(job.state)) return job
      await new Promise(resolve => setImmediate(resolve))
    }
    assert.fail('Discovery job did not complete')
  }
  return { run, calls, searches, downloads, state }
}

for (const model of models) for (const selectedFragment of [undefined, fragment]) {
  test(`${model} ${selectedFragment ? 'fragment' : 'whole track'} combines instrumental filtering with the original reference`, async () => {
    const h = harness()
    const input = { ...trackInput, model, ...(selectedFragment ? { fragment: selectedFragment } : {}) }
    const baseline = await h.run(input)
    assert.equal(baseline.state, 'done', baseline.error)
    assert.ok(baseline.results.some(t => t.title === 'vocal'))
    assert.ok(baseline.results.some(t => t.title === 'catalog'))
    const before = h.calls.length
    const filtered = await h.run({ ...input, preferences: instrumental })
    assert.equal(filtered.state, 'done', filtered.error)
    assert.deepEqual(filtered.results.map(t => t.title), ['near', 'far'])
    assert.equal(filtered.stats.excludedVocals, 1)
    assert.equal(filtered.stats.excludedUnassessed, 3)
    assert.equal(filtered.stats.analyzedCount, 5)
    assert.ok(filtered.warnings.some(w => /доступное аудио/.test(w)))
    assert.equal(filtered.reference.audioSha256, baseline.reference.audioSha256)
    assert.deepEqual(filtered.reference.models, model === 'hybrid' ? ['clap', 'mert'] : [model])
    assert.equal(filtered.catalogQuery, baseline.catalogQuery)
    assert.equal(h.searches[1].query, h.searches[0].query)
    assert.deepEqual(h.searches[1].seed, h.searches[0].seed)
    assert.deepEqual(h.searches[1].profile, h.searches[0].profile)
    const referenceCalls = h.calls.slice(before).filter(c => c.path === '/embed/audio' && c.label.includes('reference'))
    assert.ok(referenceCalls.length)
    assert.ok(referenceCalls.every(c => c.label === (selectedFragment ? 'cropped reference' : 'full reference')))
    for (const result of filtered.results) {
      assert.deepEqual(Object.keys(result.similarities), model === 'hybrid' ? ['clap', 'mert'] : [model])
      if (model !== 'hybrid') assert.equal(result.rankScore, result.similarities[model])
      assert.equal(result.acousticFeatures.vocals.model, ['mert', 'hybrid'].includes(model) ? 'clap' : model)
      assert.ok(!('embeddings' in result) && !('audioUrl' in result))
    }
    if (model === 'mert') for (const name of ['near', 'far']) {
      const analyses = h.calls.filter(c => c.path === '/embed/audio' && c.label === `${name}:1`)
      assert.deepEqual(analyses.map(c => c.model).sort(), ['clap', 'mert'])
    }
  })
}

for (const model of ['clap', 'music-clap', 'muq']) test(`${model} text search retains its original prompt and catalog direction with the filter`, async () => {
  const h = harness()
  const originalText = 'Rainy evening with muted brass'
  const job = await h.run({ mode: 'text', model, text: originalText, preferences: instrumental, depth: 'fast', options: { diversity: 'close' } })
  assert.equal(job.state, 'done', job.error)
  assert.deepEqual(job.results.map(t => t.title), ['near', 'far'])
  assert.equal(h.searches[0].query, originalText)
  assert.equal(h.searches[0].seed, undefined)
  assert.deepEqual(h.calls.filter(c => c.path === '/embed/text'), [{ path: '/embed/text', model, label: originalText }])
})

test('MERT instrumental cache survives restart and fragment changes, without reanalyzing compatible candidate audio', async t => {
  const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'discovery-instrumental-'))
  t.after(() => fs.rm(cacheDir, { recursive: true, force: true }))
  const tracks = [candidate('near'), candidate('far')]
  const first = harness({ cacheDir, tracks })
  assert.equal((await first.run({ ...trackInput, preferences: instrumental })).state, 'done')
  const restarted = harness({ cacheDir, tracks })
  const job = await restarted.run({ ...trackInput, fragment, preferences: instrumental })
  assert.equal(job.state, 'done', job.error)
  assert.deepEqual(job.results.map(t => t.title), ['near', 'far'])
  assert.deepEqual(restarted.downloads, [])
  assert.ok(restarted.calls.filter(c => c.path === '/embed/audio').every(c => c.label === 'cropped reference'))
})

for (const model of ['clap', 'mert']) test(`refreshing the ${model} cache binds both MERT and vocal analysis to updated bytes at a stable URL`, async () => {
  const h = harness({ tracks: [candidate('near')] })
  const input = { ...trackInput, preferences: instrumental }
  assert.equal((await h.run(input)).state, 'done')
  h.state.revision[model] = 'r2'
  h.state.generation = 2
  h.state.scores.near = .3
  const before = h.calls.length
  const job = await h.run(input)
  assert.equal(job.state, 'error')
  assert.deepEqual(job.results, [])
  assert.match(job.error, /Без слов/)
  assert.deepEqual(h.calls.slice(before).filter(c => c.label === 'near:2').map(c => c.model).sort(), ['clap', 'mert'])
  assert.equal(job.stats.excludedVocals, 1)
})

test('legacy embeddings without a vocal assessment are refreshed even at the current embedding version', async () => {
  const h = harness({ tracks: [candidate('near')], configure: { scores: {} } })
  assert.equal((await h.run({ ...trackInput, model: 'clap' })).state, 'done')
  h.state.scores.near = -.1
  const job = await h.run({ ...trackInput, model: 'clap', preferences: instrumental })
  assert.equal(job.state, 'done', job.error)
  assert.equal(job.results[0].title, 'near')
  assert.equal(h.calls.filter(c => c.label === 'near:1').length, 2)
})

for (const invalid of ['wrong-method', 'wrong-model', 'calibrated', 'non-number', 'missing']) test(`instrumental filtering excludes ${invalid} vocal evidence`, async () => {
  const h = harness({ tracks: [candidate('near')], configure: { vocalsOverride: (name, model, vocals) => {
    if (name !== 'near') return vocals
    return { ...vocals, ...({ 'wrong-method': { method: 'probability' }, 'wrong-model': { model: 'muq' }, calibrated: { calibrated: true }, 'non-number': { score: '-0.2' }, missing: { score: null } }[invalid]) }
  } } })
  const job = await h.run({ ...trackInput, model: 'clap', preferences: instrumental })
  assert.equal(job.state, 'error')
  assert.match(job.error, /Без слов/)
  assert.deepEqual(job.results, [])
  assert.equal(job.stats.excludedUnassessed, 1)
})

test('MERT filtering fails clearly when the required CLAP model is unavailable', async () => {
  const h = harness({ configure: { disabled: ['clap'] } })
  const job = await h.run({ ...trackInput, preferences: instrumental })
  assert.equal(job.state, 'error')
  assert.match(job.error, /clap недоступна/)
  assert.deepEqual(h.searches, [])
})
