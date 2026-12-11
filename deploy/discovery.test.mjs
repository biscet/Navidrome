import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { createDiscovery, boundedBytes, cosine, makePreview, makeFragment, makeWaveform } from './discovery.mjs'
import { createSpotifyPlayback } from './spotify-playback.mjs'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createDiscoveryProviders } from './discovery-providers.mjs'

const bearer = (uid) => `Bearer e30.${Buffer.from(JSON.stringify({ uid })).toString('base64url')}.test-signature`
const response = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const vector = (values, model = 'clap', revision = 'r1', bytes) => ({ embedding: values, model, dimension: values.length, modelId: `test-${model}`, revision, embeddingVersion: '2', ...(bytes ? {audioSha256:sha(bytes), durationSeconds:60, analysis:{sourceDurationSeconds:200,analyzedDurationSeconds:60,segments:[{startSeconds:0,durationSeconds:10},{startSeconds:190,durationSeconds:10}]}} : {}) })
const textInput = { mode: 'text', model: 'clap', text: 'dark atmospheric techno' }
const nextTurn = () => new Promise(resolve => setImmediate(resolve))

function harness({ fetchOverride, encode = async bytes => bytes, options = {} } = {}) {
  const calls = []
  const fetchImpl = async (input, init = {}) => {
    const url = new URL(input)
    calls.push({ url, init })
    const custom = await fetchOverride?.(url, init, calls)
    if (custom !== undefined) return custom
    if (url.hostname === 'navidrome.test') {
      if (url.pathname === '/api/song') return response([])
      if (url.pathname === '/api/song/local-song') return response({ id: 'local-song', title: 'Local reference', artist:'Local artist', genre: 'Techno' })
      if (url.pathname === '/rest/stream') return new Response('local-reference', { headers: { 'Content-Type': 'audio/mpeg' } })
    }
    if (url.hostname === 'worker.test') {
      assert.equal(init.headers.Authorization, 'Bearer worker-secret')
      if (url.pathname === '/health') return response({ ready: true, version:2 })
      if (url.pathname === '/embed/text') return response(vector([1, 0]))
      if (url.pathname === '/embed/audio') {
        const label = Buffer.from(init.body).toString()
        return response(vector(label === 'orthogonal.mp3' ? [0, 2] : [3, 0], url.searchParams.get('model'), 'r1', init.body))
      }
    }
    if (url.hostname === 'preview.test') return new Response(url.pathname.slice(1), {headers:{'Content-Type':'audio/mpeg'}})
    throw new Error(`Unexpected fetch: ${url}`)
  }
  const sourceTracks = ['parallel', 'orthogonal'].map((name, i) => ({ id: String(i + 1).padStart(32, '0'), title: name, artist: 'External artist', source:'Deezer', url:`https://www.deezer.com/track/${i + 1}`, audioUrl:`https://preview.test/${name}.mp3`, audioEligible:true }))
  const providers = {
    status: () => ({name:'Deezer'}), validateTrack: t => !!t.id && t.source === 'Deezer',
    search: async input => { calls.push({url:new URL('https://catalog.test/search'), init:{input}}); return {tracks:sourceTracks, warnings:[]} },
    fetchAudio: async (t, signal) => Buffer.from(await (await fetchImpl(t.audioUrl, {signal})).arrayBuffer()),
  }
  const handler = createDiscovery({ upstream: 'http://navidrome.test', workerUrl: 'http://worker.test', token: 'worker-secret', cacheDir: '', fetchImpl, previewEncoder: encode, providers, spotify:{enabled:false,status:()=>({configured:false})}, profileEnabled:false, ...options })
  async function request(route, { method = 'GET', owner = 'alice', authorization, body, rawBody, headers = {} } = {}) {
    const payload = rawBody ?? (body === undefined ? undefined : JSON.stringify(body))
    const req = Readable.from(payload === undefined ? [] : [Buffer.from(payload)])
    Object.assign(req, { url: route, method, headers: { ...(owner === null ? {} : { 'x-nd-authorization': authorization ?? bearer(owner) }), ...(payload === undefined ? {} : { 'content-type': 'application/json' }), ...headers } })
    const res = new EventEmitter()
    let bytes = Buffer.alloc(0)
    res.headersSent = false
    res.writeHead = (status, resultHeaders) => { res.status = status; res.headers = resultHeaders; res.headersSent = true }
    res.end = (data = '') => { bytes = Buffer.from(data); res.ended = true }
    res.destroy = () => { res.destroyed = true }
    const handled = await handler(req, res)
    return { handled, status: res.status, headers: res.headers, bytes, data: res.headers?.['Content-Type']?.startsWith('application/json') ? JSON.parse(bytes.toString()) : undefined }
  }
  const start = (body = textInput, owner = 'alice') => request('/api/discovery/jobs', { method: 'POST', owner, body })
  const get = (id, owner = 'alice') => request(`/api/discovery/jobs/${id}`, { owner })
  async function done(id, owner = 'alice') {
    for (let n = 0; n < 100; n++) {
      const result = await get(id, owner)
      if (['done', 'error', 'cancelled'].includes(result.data?.state)) return result.data
      await nextTurn()
    }
    assert.fail('Job did not reach a terminal state')
  }
  return { request, start, get, done, calls }
}

test('discovery leaves unrelated routes to the proxy and never starts unauthenticated work', async () => {
  const h = harness()
  assert.equal((await h.request('/api/album', { owner: null })).handled, false)
  assert.equal((await h.start(textInput, null)).status, 401)
  assert.equal(h.calls.length, 0)
  assert.equal((await h.request('/api/discovery/status', { authorization: 'Bearer invalid token' })).status, 401)
  assert.equal(h.calls.length, 0)
})

test('upstream rejection is authoritative even when the token contains a plausible uid', async () => {
  const h = harness({ fetchOverride: url => url.hostname === 'navidrome.test' ? response({ error: 'Forbidden' }, 403) : undefined })
  assert.equal((await h.start()).status, 403)
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0].init.headers['X-ND-Authorization'], bearer('alice'))
})

test('a successful upstream response cannot authorize a token without a string uid', async () => {
  const h = harness()
  for (const uid of [null, 42, '', {}]) {
    const r = await h.request('/api/discovery/status', { authorization: bearer(uid) })
    assert.equal(r.status, 401)
  }
  assert.ok(h.calls.every(c => c.url.hostname === 'navidrome.test'))
})

test('API validates modes, text limits, content type, malformed JSON and request size', async () => {
  const h = harness()
  for (const body of [{ ...textInput, model: 'mert' }, { ...textInput, text: ' ' }, { ...textInput, text: 'a'.repeat(501) }, { mode: 'track', model: 'mert', referenceId: '../invalid' }]) {
    assert.equal((await h.start(body)).status, 400)
  }
  assert.equal((await h.request('/api/discovery/jobs', { method: 'POST', rawBody: '{' })).status, 400)
  assert.equal((await h.request('/api/discovery/jobs', { method: 'POST', body: textInput, headers: { 'content-type': 'text/plain' } })).status, 415)
  assert.equal((await h.request('/api/discovery/jobs', { method: 'POST', rawBody: 'a'.repeat(8193) })).status, 413)
  assert.ok(h.calls.every(c => c.url.hostname === 'navidrome.test'))
})

test('job flow ranks supplied audio embeddings and keeps model vectors and source audio private', async () => {
  const h = harness()
  const created = await h.start()
  assert.equal(created.status, 202)
  const job = await h.done(created.data.id)
  assert.equal(job.state, 'done')
  assert.equal(job.total, 2)
  assert.equal(job.processed, 2)
  assert.equal(job.corpusSize, 2)
  assert.deepEqual(job.results.map(t => [t.title, t.score]), [['parallel', 1], ['orthogonal', 0]])
  assert.ok(job.results.every(t => t.source === 'Deezer' && t.matchType === 'audio' && !('audioUrl' in t) && !('embeddings' in t)))
  assert.ok(job.results.every(t => t.previewSeconds === 30))
  assert.ok(h.calls.filter(c => c.url.hostname === 'preview.test').every(c => !c.init.headers?.Authorization))
  const preview = await h.request(job.results[0].previewUrl)
  assert.equal(preview.status, 200)
  assert.equal(preview.headers['Content-Type'], 'audio/mpeg')
  assert.equal(preview.bytes.toString(), 'parallel.mp3')
  assert.equal((await h.request(job.results[0].previewUrl, { owner: null })).status, 401)
})

test('only the exact Spotify callback bypasses Navidrome authentication and no index is loaded', async t => {
  let reads = 0
  t.mock.method(fs, 'readFile', async () => { reads++; throw new Error('No index should be read') })
  const dispatched = []
  const spotifyPlayback = { async handle(req, res, context) {
    dispatched.push({ url: req.url, context })
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ callback: true })); return true
  } }
  const h = harness({ options: { spotifyPlayback, cacheDir: '/unused-discovery-test-cache' } })
  const result = await h.request('/api/discovery/spotify/callback?state=opaque&code=opaque', { owner: null })
  assert.equal(result.status, 200)
  assert.equal(dispatched.length, 1)
  assert.equal(dispatched[0].context, undefined)
  assert.equal(h.calls.length, 0)
  assert.equal(reads, 0)
  for (const route of ['/api/discovery/spotify/status', '/api/discovery/spotify/token', '/api/discovery/spotify/callback/'])
    assert.equal((await h.request(route, { owner: null })).status, 401)
  assert.equal(dispatched.length, 1)
  assert.equal(h.calls.length, 0)
})

test('Spotify protected routes receive only an upstream-verified owner and skip the discovery index', async t => {
  let reads = 0
  t.mock.method(fs, 'readFile', async () => { reads++; throw new Error('No index should be read') })
  const dispatched = []
  const spotifyPlayback = { async handle(req, res, context) {
    dispatched.push({ url: req.url, context })
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ connected: false })); return true
  } }
  const h = harness({ options: { spotifyPlayback, cacheDir: '/unused-discovery-test-cache' } })
  const result = await h.request('/api/discovery/spotify/status')
  assert.equal(result.status, 200)
  assert.deepEqual(dispatched[0].context, { owner: 'alice', authorization: bearer('alice') })
  assert.equal(reads, 0)
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0].url.hostname, 'navidrome.test')
  const rejected = harness({ options: { spotifyPlayback }, fetchOverride: url => url.hostname === 'navidrome.test' ? response({}, 403) : undefined })
  assert.equal((await rejected.request('/api/discovery/spotify/status')).status, 403)
  assert.equal(dispatched.length, 1)
})

test('real Spotify callback rejects missing state publicly while status stays authenticated', async () => {
  const spotifyPlayback = createSpotifyPlayback({ clientId: 'test', clientSecret: 'test-secret', cacheDir: '/unused-discovery-test-cache', allowedOrigins: ['https://192.0.2.10:8443'],
    fetchImpl: async () => { throw new Error('No Spotify request expected') } })
  const h = harness({ options: { spotifyPlayback } })
  const callback = await h.request('/api/discovery/spotify/callback?code=untrusted', { owner: null, headers: { host: '192.0.2.10:8443' } })
  assert.equal(callback.status, 400)
  assert.match(callback.bytes.toString(), /oauth_state_invalid/)
  assert.equal(h.calls.length, 0)
  const status = await h.request('/api/discovery/spotify/status', { headers: { host: '192.0.2.10:8443' } })
  assert.equal(status.status, 200)
  assert.equal(status.data.redirectUri, 'https://192.0.2.10:8443/api/discovery/spotify/callback')
  assert.equal(status.data.connected, false)
  assert.equal(h.calls.length, 1)
})

test('preview encoder returns approximately 30 seconds from a longer synthetic source', async t => {
  const run = (command, args, input) => new Promise((resolve, reject) => {
    const proc = execFile(command, args, { timeout: 30000, maxBuffer: 1024 * 1024 }, (error, stdout) => error ? reject(error) : resolve(stdout))
    proc.stdin.on('error', () => {})
    proc.stdin.end(input)
  })
  try {
    await run(process.env.DISCOVERY_FFMPEG || 'ffmpeg', ['-version'])
    await run('ffprobe', ['-version'])
  } catch (error) {
    if (error.code === 'ENOENT') return t.skip('FFmpeg/ffprobe are unavailable; metadata duration is covered separately.')
    throw error
  }
  const sampleRate = 8000, samples = 45 * sampleRate, wav = Buffer.alloc(44 + samples * 2)
  wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(sampleRate, 24); wav.writeUInt32LE(sampleRate * 2, 28)
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40)
  for (let index = 0; index < samples; index++) wav.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 220 * index / sampleRate) * 2000), 44 + index * 2)
  const preview = await makePreview(wav)
  const parsed = JSON.parse(await run('ffprobe', ['-v', 'error', '-show_packets', '-select_streams', 'a:0', '-show_entries', 'packet=duration_time', '-of', 'json', 'pipe:0'], preview))
  const seconds = parsed.packets.reduce((sum, packet) => sum + Number(packet.duration_time), 0)
  assert.ok(seconds >= 29.9 && seconds <= 30.1, `Encoded preview lasts ${seconds} seconds`)
})

test('job ownership is checked for both read and cancellation', async () => {
  const h = harness()
  const { data: { id } } = await h.start()
  for (const method of ['GET', 'DELETE']) {
    assert.equal((await h.request(`/api/discovery/jobs/${id}`, { method, owner: 'bob' })).status, 404)
  }
  assert.equal((await h.done(id)).state, 'done')
})

test('a completed search reuses compatible audio embeddings without re-downloading or re-encoding', async () => {
  const h = harness()
  const first = await h.start()
  assert.equal((await h.done(first.data.id)).state, 'done')
  const firstEmbeds = h.calls.filter(c => c.url.pathname === '/embed/audio').length
  const second = await h.start({ ...textInput, text: 'minimal techno' })
  assert.equal((await h.done(second.data.id)).state, 'done')
  assert.equal(h.calls.filter(c => c.url.pathname === '/embed/audio').length, firstEmbeds)
  assert.equal(h.calls.filter(c => c.url.hostname === 'preview.test').length, 2)
})

test('MERT reads the authorized local track and submits the audio to the selected model', async () => {
  const h = harness()
  const created = await h.start({ mode: 'track', model: 'mert', referenceId: 'local-song', subsonic: { u: 'local-user', t: 'test-md5', s: 'test-salt' } })
  const job = await h.done(created.data.id)
  assert.equal(job.state, 'done')
  assert.equal(job.model, 'mert')
  assert.equal(job.catalogQuery, 'Techno')
  const stream = h.calls.find(c => c.url.pathname === '/rest/stream')
  assert.equal(stream.init.method, 'POST')
  assert.equal(stream.url.search, '')
  const form = new URLSearchParams(stream.init.body)
  assert.equal(form.get('id'), 'local-song')
  assert.equal(form.get('u'), 'local-user')
  assert.equal(form.get('t'), 'test-md5')
  assert.ok(h.calls.filter(c => c.url.pathname === '/embed/audio').every(c => c.url.searchParams.get('model') === 'mert'))
  assert.ok(!JSON.stringify(job).includes('test-md5'))
})

test('model revision mismatch never receives a similarity score', async () => {
  const h = harness({ fetchOverride: (url, init) => url.hostname === 'worker.test' && url.pathname === '/embed/audio' ? response(vector([1, 0], 'clap', 'r2', init.body)) : undefined })
  const created = await h.start()
  const job = await h.done(created.data.id)
  assert.equal(job.state, 'error')
  assert.equal(job.results.length, 0)
  assert.equal(job.corpusSize, 0)
  assert.equal(job.warnings.filter(w => w.includes('Версия модели изменилась')).length, 2)
})

test('malformed candidate vectors are skipped while valid candidates still complete', async () => {
  const h = harness({ fetchOverride: (url, init) => url.pathname === '/embed/audio' && Buffer.from(init.body).toString() === 'orthogonal.mp3' ? response(vector([1, 0, 0], 'clap', 'r1', init.body)) : undefined })
  const created = await h.start()
  const job = await h.done(created.data.id)
  assert.equal(job.state, 'done')
  assert.deepEqual(job.results.map(t => t.title), ['parallel'])
  assert.ok(job.warnings.some(w => w.includes('несовместимые эмбеддинги')))
})

test('active work is cancellable and owner and global queue limits are enforced', async () => {
  let announceStarted
  const started = new Promise(resolve => { announceStarted = resolve })
  const h = harness({ fetchOverride: (url, init) => {
    if (url.pathname !== '/embed/text') return undefined
    announceStarted()
    return new Promise((resolve, reject) => {
      if (init.signal.aborted) return reject(init.signal.reason)
      init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true })
    })
  } })
  const first = await h.start()
  await started
  assert.equal((await h.start()).status, 409)
  const second = await h.start(textInput, 'bob')
  const third = await h.start(textInput, 'carol')
  assert.equal(second.status, 202)
  assert.equal(third.status, 202)
  assert.equal((await h.start(textInput, 'dave')).status, 429)
  for (const [id, owner] of [[second.data.id, 'bob'], [third.data.id, 'carol'], [first.data.id, 'alice']]) {
    const cancelled = await h.request(`/api/discovery/jobs/${id}`, { method: 'DELETE', owner })
    assert.equal(cancelled.data.state, 'cancelled')
  }
  assert.equal((await h.done(first.data.id)).state, 'cancelled')
  await nextTurn()
  assert.equal(h.calls.filter(c => c.url.pathname === '/embed/text').length, 1)
  assert.equal(h.calls.filter(c => c.url.hostname === 'archive.org').length, 0)
})

test('cancelling during worker health releases the queue for another owner', async () => {
  let announceStarted
  const started = new Promise(resolve => { announceStarted = resolve })
  let held = false
  const h = harness({ fetchOverride: (url, init) => {
    if (url.hostname !== 'worker.test' || url.pathname !== '/health' || held) return undefined
    held = true
    announceStarted()
    return new Promise((resolve, reject) => {
      if (init.signal.aborted) return reject(init.signal.reason)
      init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true })
    })
  } })
  const first = await h.start()
  await started
  const second = await h.start(textInput, 'bob')
  await h.request(`/api/discovery/jobs/${first.data.id}`, { method: 'DELETE' })
  assert.equal((await h.done(second.data.id, 'bob')).state, 'done')
  assert.equal((await h.get(first.data.id)).data.state, 'cancelled')
})

test('bounded responses truncate audio at the exact limit and reject oversized metadata', async () => {
  let cancelled = 0
  const body = () => new ReadableStream({ start(controller) { controller.enqueue(Uint8Array.from([1, 2, 3])); controller.enqueue(Uint8Array.from([4, 5, 6])); }, cancel() { cancelled++ } })
  assert.deepEqual(await boundedBytes(new Response(body()), 4, true), Buffer.from([1, 2, 3, 4]))
  await assert.rejects(boundedBytes(new Response(body()), 4), error => error.status === 413)
  assert.equal(cancelled, 2)
  await assert.rejects(boundedBytes(response({}, 500), 100), error => error.status === 502)
})

test('cosine rejects dimensional mismatch, zero and non-finite vectors', () => {
  assert.equal(cosine([2, 0], [3, 0]), 1)
  assert.equal(cosine([1, 0], [-1, 0]), -1)
  for (const [a, b] of [[[], []], [[0, 0], [1, 1]], [[1], [1, 2]], [[NaN], [1]], [[Infinity], [1]]]) assert.throws(() => cosine(a, b), error => error.status === 502)
})

const trackInput = {mode:'track', model:'mert', referenceId:'local-song', subsonic:{u:'local-user',t:'test-md5',s:'test-salt'}}
test('each search recomputes the exact selected full audio and publishes verifiable provenance', async () => {
  let content = 'local-reference'
  const h = harness({fetchOverride:(url) => url.pathname === '/rest/stream' ? new Response(content,{headers:{'Content-Type':'audio/mpeg'}}) : undefined})
  const first = await h.done((await h.start(trackInput)).data.id)
  assert.equal(first.state,'done')
  assert.equal(first.reference.id,trackInput.referenceId)
  assert.equal(first.reference.audioSha256,sha(content))
  assert.equal(first.reference.dimension,2)
  assert.equal(first.reference.analysis.sourceDurationSeconds,200)
  assert.equal(first.reference.durationSeconds,200)
  assert.equal(first.reference.analysis.analyzedDurationSeconds,60)
  assert.equal(first.reference.analysis.segments.at(-1).startSeconds,190)
  content = 'changed-real-audio'
  const second = await h.done((await h.start(trackInput)).data.id)
  assert.equal(second.state,'done')
  assert.notEqual(second.reference.audioSha256,first.reference.audioSha256)
  const streams=h.calls.filter(c=>c.url.pathname==='/rest/stream')
  assert.equal(streams.length,2)
  assert.ok(streams.every(c=>!c.init.headers.Range))
  assert.ok(!JSON.stringify(second).includes('test-md5'))
})
test('incorrect metadata id, partial reference stream, and substituted worker hash fail before catalog lookup', async () => {
  for (const scenario of ['id','partial','hash']) {
    const h=harness({fetchOverride:(url,init)=>{
      if(scenario==='id' && url.pathname==='/api/song/local-song') return response({id:'someone-else'})
      if(scenario==='partial' && url.pathname==='/rest/stream') return new Response('partial',{status:206,headers:{'Content-Type':'audio/mpeg'}})
      if(scenario==='hash' && url.pathname==='/embed/audio') return response(vector([1,0],'mert','r1',Buffer.from('different file')))
    }})
    const job=await h.done((await h.start(trackInput)).data.id)
    assert.equal(job.state,'error',scenario)
    assert.equal(h.calls.filter(c=>c.url.hostname==='catalog.test').length,0,scenario)
  }
})
test('a later query cannot return unrelated historical index entries', async()=>{
  let count=0
  const providers={status:()=>({}),validateTrack:()=>true,
    search:async()=>({tracks:[{id:String(++count).padStart(32,'0'),title:'Result '+count,artist:'Artist',audioUrl:'https://preview.test/parallel.mp3',audioEligible:true}]}),
    fetchAudio:async()=>Buffer.from('parallel.mp3')}
  const h=harness({options:{providers}})
  const one=await h.done((await h.start()).data.id)
  const two=await h.done((await h.start()).data.id)
  assert.equal(one.results[0].title,'Result 1')
  assert.deepEqual(two.results.map(t=>t.title),['Result 2'])
  assert.equal(two.corpusSize,1)
})
test('catalog-only tracks never receive a fabricated audio score or preview', async()=>{
  const providers={status:()=>({}),validateTrack:()=>true,
    search:async()=>({tracks:[{id:'1'.repeat(32),title:'No audio',artist:'Artist',audioEligible:false,catalogScore:0.9}]}),
    fetchAudio:async()=>{assert.fail('Must not fetch unavailable audio')}}
  const h=harness({options:{providers}})
  const job=await h.done((await h.start()).data.id)
  assert.equal(job.state,'done')
  assert.equal(job.results[0].score,null)
  assert.equal(job.results[0].matchType,'catalog')
  assert.equal(job.results[0].previewUrl,undefined)
  assert.equal(job.corpusSize,0)
})
test('audio profile is derived from the same local bytes and passed to candidate retrieval',async()=>{
  const h=harness({options:{profileEnabled:true}})
  const job=await h.done((await h.start(trackInput)).data.id)
  assert.equal(job.state,'done')
  assert.equal(job.profile.length,3)
  const clap=h.calls.find(c=>c.url.pathname==='/embed/audio' && c.url.searchParams.get('model')==='clap')
  assert.equal(Buffer.from(clap.init.body).toString(),'local-reference')
  const search=h.calls.find(c=>c.url.hostname==='catalog.test')
  assert.deepEqual(search.init.input.profile,job.profile)
  assert.equal(search.init.input.seed.id,'local-song')
})

test('cancellation while saving the index stays cancelled after queued work completes', async (t) => {
  let announceSaving, resumeSaving
  const saving = new Promise(resolve => { announceSaving = resolve })
  const resume = new Promise(resolve => { resumeSaving = resolve })
  // Keep this race deterministic and avoid writing any real cache or library.
  t.mock.method(fs, 'readFile', async () => { throw Object.assign(new Error('No cache'), { code: 'ENOENT' }) })
  t.mock.method(fs, 'mkdir', async () => {})
  t.mock.method(fs, 'rename', async () => {})
  let writes = 0
  t.mock.method(fs, 'writeFile', async () => {
    if (++writes === 1) {
      announceSaving()
      await resume
    }
  })
  const h = harness({ options: { cacheDir: '/mock-discovery-cache' } })
  const first = await h.start()
  await saving
  try {
    const cancelled = await h.request(`/api/discovery/jobs/${first.data.id}`, { method: 'DELETE' })
    assert.equal(cancelled.data.state, 'cancelled')
    const next = await h.start(textInput, 'bob')
    assert.equal(next.status, 202)
    resumeSaving()
    // The second job can finish only after the first has fully left runJob.
    assert.equal((await h.done(next.data.id, 'bob')).state, 'done')
    const eventual = (await h.get(first.data.id)).data
    assert.equal(eventual.state, 'cancelled')
    assert.deepEqual(eventual.results, [])
  } finally {
    resumeSaving()
  }
})

for (const changed of ['audio URL', 'model revision']) {
  test(`preview cache refreshes after the candidate's ${changed} changes`, async () => {
    let generation = 1
    const providers = {
      status: () => ({}),
      validateTrack: () => true,
      search: async () => ({ tracks: [{
        id: '1'.repeat(32), title: 'Same recording', artist: 'Artist', audioEligible: true,
        audioUrl: `https://preview.test/version${changed === 'audio URL' ? generation : 1}.mp3`,
      }] }),
      fetchAudio: async () => Buffer.from(`audio-generation-${generation}`),
    }
    const encoded = []
    const h = harness({
      options: { providers },
      encode: async bytes => { encoded.push(bytes.toString()); return bytes },
      fetchOverride: (url, init) => {
        if (url.hostname !== 'worker.test' || !url.pathname.startsWith('/embed/')) return undefined
        const revision = changed === 'model revision' ? `r${generation}` : 'r1'
        return response(vector([1, 0], 'clap', revision, url.pathname === '/embed/audio' ? init.body : undefined))
      },
    })
    const first = await h.done((await h.start()).data.id)
    assert.equal(first.state, 'done')
    assert.equal((await h.request(first.results[0].previewUrl)).bytes.toString(), 'audio-generation-1')
    assert.equal((await h.request(first.results[0].previewUrl)).bytes.toString(), 'audio-generation-1')
    assert.equal(encoded.length, 1, 'unchanged previews should reuse the existing clip')
    generation = 2
    const second = await h.done((await h.start()).data.id)
    assert.equal(second.state, 'done')
    assert.equal(second.results[0].id, first.results[0].id)
    const analyzed = h.calls.filter(call => call.url.pathname === '/embed/audio')
    assert.equal(analyzed.length, 2)
    assert.equal(Buffer.from(analyzed.at(-1).init.body).toString(), 'audio-generation-2')
    assert.equal((await h.request(second.results[0].previewUrl)).bytes.toString(), 'audio-generation-2')
    assert.deepEqual(encoded, ['audio-generation-1', 'audio-generation-2'])
  })
}

test('free-form CLAP text derives catalog directions even without an explicit genre word',async()=>{
  const h=harness({options:{profileEnabled:true}})
  const job=await h.done((await h.start({...textInput,text:'music for a rainy night'})).data.id)
  assert.equal(job.state,'done')
  assert.equal(job.profile.length,3)
  assert.equal(h.calls.filter(c=>c.url.pathname==='/embed/audio').length,2)
  const search=h.calls.find(c=>c.url.hostname==='catalog.test')
  assert.equal(search.init.input.query,'music for a rainy night')
  assert.deepEqual(search.init.input.profile,job.profile)
})

test('search depths use different real candidate, analysis and result budgets', async () => {
  for (const [depth, count, analyze, output] of [['fast',72,24,12],['balanced',200,64,24],['deep',400,120,36]]) {
    let requested, calls = 0
    const providers = { status:()=>({}),validateTrack:()=>true,search:async input=>{requested=input.limit;return {tracks:Array.from({length:400},(_,i)=>({id:String(i+1).padStart(32,'0'),title:`Song ${i}`,artist:`Artist ${i}`,album:`Album ${i}`,audioUrl:`https://preview.test/${i}.mp3`,audioEligible:true}))}},fetchAudio:async()=>{calls++;return Buffer.from('parallel.mp3')}}
    const h=harness({options:{providers}})
    const job=await h.done((await h.start({...textInput,depth})).data.id)
    assert.equal(job.state,'done',job.error);assert.equal(requested,count);assert.equal(calls,analyze)
    assert.equal(job.stats.analyzedCount,analyze);assert.equal(job.results.length,output)
  }
})

test('known library filtering and delivered history are owner scoped; feedback is authenticated and reversible', async () => {
  const h=harness({fetchOverride:url=>url.hostname==='navidrome.test' && url.pathname==='/api/song' && url.searchParams.get('_end')==='500' ? response([{title:'parallel',artist:'External artist'}]) : undefined})
  const job=await h.done((await h.start({...textInput,depth:'fast',options:{excludeKnown:true,excludeSeen:true}})).data.id)
  assert.deepEqual(job.results.map(t=>t.title),['orthogonal']);assert.equal(job.stats.excludedKnown,1)
  const id=job.results[0].id
  assert.equal((await h.request('/api/discovery/feedback',{method:'POST',owner:'bob',body:{trackId:id,rating:'known'}})).status,404)
  assert.equal((await h.request('/api/discovery/feedback',{method:'POST',body:{trackId:id,rating:'known'}})).data.rating,'known')
  assert.equal((await h.request('/api/discovery/feedback',{method:'POST',body:{trackId:id,rating:null}})).data.rating,null)
  const again=await h.done((await h.start({...textInput,options:{excludeSeen:true}})).data.id)
  assert.deepEqual(again.results.map(t=>t.title),['parallel']);assert.equal(again.stats.excludedSeen,1)
  const bob=await h.done((await h.start(textInput,'bob')).data.id,'bob')
  assert.equal(bob.results.length,2)
})

test('hybrid analyzes the exact same bytes with both models and never returns private vectors', async () => {
  const h=harness()
  const job=await h.done((await h.start({...trackInput,model:'hybrid',depth:'fast'})).data.id)
  assert.equal(job.state,'done',job.error)
  const embeds=h.calls.filter(c=>c.url.pathname==='/embed/audio')
  assert.deepEqual([...new Set(embeds.map(c=>c.url.searchParams.get('model')))].sort(),['clap','mert'])
  assert.equal(job.reference.audioSha256,sha('local-reference'))
  assert.ok(job.results.every(t=>Number.isFinite(t.similarities.clap)&&Number.isFinite(t.similarities.mert)&&t.scoreType==='hybrid'))
  assert.ok(!JSON.stringify(job.results).includes('embedding'))
})

test('selected model error and text token errors surface before searching candidates', async () => {
  for (const scenario of ['model','tokens']) {
    const h=harness({fetchOverride:(url)=>{
      if(scenario==='model'&&url.pathname==='/health')return response({version:3,models:{clap:{state:'error',error:'weights missing'}}})
      if(scenario==='tokens'&&url.pathname==='/embed/text')return response({error:{message:'Описание длиннее 77 токенов.'}},422)
    }})
    const job=await h.done((await h.start()).data.id)
    assert.equal(job.state,'error');assert.match(job.error,scenario==='model'?/weights missing/:/77 токенов/)
    assert.equal(h.calls.filter(c=>c.url.hostname==='catalog.test').length,0)
  }
})

test('bad depth and structured options are rejected before neural work', async () => {
  const h=harness()
  for(const extra of [{depth:'infinite'},{options:{excludeKnown:'yes'}},{preferences:{vocals:'anything'}},{libraryIds:['../bad']}])
    assert.equal((await h.start({...textInput,...extra})).status,400)
})

test('audio failures backfill from later unique candidates within the pool', async () => {
  const h=harness({options:{providers:{status:()=>({}),validateTrack:()=>true,search:async()=>({tracks:Array.from({length:30},(_,i)=>({id:String(i+1).padStart(32,'0'),title:`T${i}`,artist:`A${i}`,audioEligible:true,audioUrl:`https://preview.test/${i}`}))}),fetchAudio:async t=>{if(t.title==='T0')throw new Error('expired');return Buffer.from('parallel.mp3')}}}})
  const job=await h.done((await h.start({...textInput,depth:'fast'})).data.id)
  assert.equal(job.state,'done');assert.equal(job.stats.failedCount,1);assert.equal(job.stats.analyzedCount,24)
})

for (const sameUrl of [false, true]) test(`refreshing one hybrid model invalidates sibling vectors when preview bytes change (${sameUrl ? 'stable' : 'new'} URL)`, async () => {
  let generation = 1
  const providers = { status:()=>({}), validateTrack:()=>true,
    search:async()=>({tracks:[{id:'9'.repeat(32),title:'Candidate',artist:'External',audioEligible:true,audioUrl:`https://preview.test/${sameUrl ? 1 : generation}.mp3`}]}),
    fetchAudio:async()=>Buffer.from(`generation-${generation}`) }
  const h = harness({ options:{providers}, fetchOverride:(url,init)=> {
    if(url.hostname !== 'worker.test' || !url.pathname.startsWith('/embed/')) return undefined
    const model = url.searchParams.get('model') || 'clap'
    return response(vector([1,0], model, model === 'mert' ? `r${generation}` : 'r1', url.pathname === '/embed/audio' ? init.body : undefined))
  }})
  assert.equal((await h.done((await h.start({...trackInput,model:'hybrid'})).data.id)).state,'done')
  generation = 2
  assert.equal((await h.done((await h.start({...trackInput,model:'mert'})).data.id)).state,'done')
  const before = h.calls.length
  assert.equal((await h.done((await h.start({...trackInput,model:'hybrid'})).data.id)).state,'done')
  const refreshed = h.calls.slice(before).filter(c=>c.url.pathname==='/embed/audio' && c.url.searchParams.get('model')==='clap' && Buffer.from(c.init.body).toString()==='generation-2')
  assert.equal(refreshed.length,1,'CLAP must recompute from the new bytes after a MERT-only refresh')
})

test('known identities are passed before the provider fills its candidate budget', async () => {
  let searchInput
  const h = harness({ fetchOverride:url=>url.hostname==='navidrome.test' && url.pathname==='/api/song' && url.searchParams.get('_end')==='500' ? response([{artist:'Known artist',title:'Known song'}]) : undefined,
    options:{providers:{status:()=>({}),validateTrack:()=>true,search:async input=>{searchInput=input;return {stats:{excludedIdentities:['knownartist:knownsong']},tracks:[{id:'8'.repeat(32),artist:'New artist',title:'New song',audioEligible:true,audioUrl:'https://preview.test/new'}]}},fetchAudio:async()=>Buffer.from('parallel.mp3')}} })
  const job=await h.done((await h.start({...textInput,depth:'fast',options:{excludeKnown:true}})).data.id)
  assert.equal(job.state,'done'); assert.ok(searchInput.excludeIdentities.has('knownartist:knownsong'))
  assert.equal(job.stats.excludedKnown,1); assert.equal(job.stats.analyzedCount,1)
})

test('liked tracks API is authenticated, owner scoped, newest first, reversible and keeps the original text search', async t => {
  let now = 1000
  t.mock.method(Date, 'now', () => now)
  const h = harness()
  assert.equal((await h.request('/api/discovery/likes', { owner: null })).status, 401)
  const input = { ...textInput, depth: 'fast', preferences: { mood: 'dark' }, options: { diversity: 'close' }, libraryIds: ['one'] }
  const job = await h.done((await h.start(input)).data.id)
  assert.equal(job.state, 'done')
  const rate = (id, rating) => h.request('/api/discovery/feedback', { method: 'POST', body: { trackId: id, rating } })
  now = 2000
  assert.equal((await rate(job.results[0].id, 'like')).status, 200)
  now = 3000
  await rate(job.results[1].id, 'like')
  const first = await h.request('/api/discovery/likes')
  assert.equal(first.status, 200)
  assert.deepEqual(first.data.tracks.map(t => t.id), [job.results[1].id, job.results[0].id])
  assert.ok(first.data.tracks.every(t => t.feedback === 'like' && t.source === 'Deezer' && t.previewSeconds === 30))
  assert.deepEqual(first.data.tracks[0].discovery, { foundAt: 1000, input, reference: null })
  assert.deepEqual((await h.request('/api/discovery/likes', { owner: 'bob' })).data, { tracks: [] })
  assert.equal((await h.request(job.results[0].previewUrl, { owner: 'bob' })).status, 404)
  now = 4000
  assert.equal((await h.done((await h.start({ ...textInput, text: 'changed search' })).data.id)).state, 'done')
  await h.get(job.id)
  assert.deepEqual((await h.request('/api/discovery/likes')).data, first.data)
  await rate(job.results[1].id, null)
  assert.deepEqual((await h.request('/api/discovery/likes')).data.tracks.map(t => t.id), [job.results[0].id])
})

test('liked reference metadata and preview survive restart and index eviction without storing credentials or vectors', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'discovery-likes-api-'))
  try {
    const song = { id: 'local-song', title: 'Local reference', artist: 'Local artist', album: 'Local album', albumId: 'album-one', duration: 201,
      token: 'reference-secret', path: '/private/library/reference.flac' }
    const h = harness({ options: { cacheDir: dir }, fetchOverride: url => url.pathname === '/api/song/local-song' ? response(song) : undefined })
    const input = { ...trackInput, depth: 'fast', catalogQuery: 'rock', preferences: { mood: 'energetic' },
      options: { diversity: 'explore', excludeKnown: false, authorization: 'option-secret' }, libraryIds: ['library-one'], token: 'input-secret' }
    const job = await h.done((await h.start(input)).data.id)
    assert.equal(job.state, 'done', job.error)
    const track = job.results[0]
    await h.request('/api/discovery/feedback', { method: 'POST', body: { trackId: track.id, rating: 'like', discovery: { input: { text: 'forged context' } } } })
    const saved = (await h.request('/api/discovery/likes')).data.tracks[0]
    assert.deepEqual(saved.discovery.reference, { id: song.id, title: song.title, artist: song.artist, album: song.album, albumId: song.albumId, duration: song.duration })
    assert.equal(saved.discovery.input.mode, 'track')
    assert.equal(saved.discovery.input.model, 'mert')
    assert.equal(saved.discovery.input.catalogQuery, 'rock')
    const files = await fs.readdir(path.join(dir, 'users'))
    const persisted = await fs.readFile(path.join(dir, 'users', files[0]), 'utf8')
    for (const secret of ['test-md5', 'test-salt', 'local-user', 'worker-secret', 'reference-secret', 'option-secret', 'input-secret', '/private/library', 'audioSha256', 'embeddings', 'forged context']) assert.ok(!persisted.includes(secret), secret)
    for (const privateField of ['audioUrl', 'embeddings', 'audioSha256', 'subsonic', 'authorization']) assert.ok(!JSON.stringify(saved).includes(privateField), privateField)
    await fs.rm(path.join(dir, 'index-v2.json'))
    const restarted = harness({ options: { cacheDir: dir } })
    assert.deepEqual((await restarted.request('/api/discovery/likes')).data.tracks, [saved])
    const preview = await restarted.request(saved.previewUrl)
    assert.equal(preview.status, 200)
    assert.equal(preview.bytes.toString(), 'parallel.mp3')
    assert.equal((await restarted.request(saved.previewUrl, { owner: 'bob' })).status, 404)
    assert.ok(!restarted.calls.some(c => c.url.hostname === 'worker.test' || c.url.hostname === 'catalog.test'))
    await restarted.request('/api/discovery/feedback', { method: 'POST', body: { trackId: saved.id, rating: null } })
    assert.deepEqual((await harness({ options: { cacheDir: dir } }).request('/api/discovery/likes')).data, { tracks: [] })
    assert.equal((await restarted.request(saved.previewUrl)).status, 404, 'unliked snapshots cannot supply an evicted preview')
  } finally { await fs.rm(dir, { recursive: true, force: true }) }
})

test('legacy likes retain unknown provenance, enrich from a validated index and persist preview metadata', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'discovery-likes-legacy-'))
  try {
    const h = harness({ options: { cacheDir: dir } })
    const job = await h.done((await h.start()).data.id)
    assert.equal(job.state, 'done', job.error)
    const id = job.results[0].id
    const records = [
      { id, artist: 'External artist', title: 'parallel', identity: 'externalartist:parallel', rating: 'like', ratedAt: 100 },
      { id: 'f'.repeat(32), artist: 'Older artist', title: 'Older song', identity: 'olderartist:oldersong', rating: 'like', ratedAt: 200 },
    ]
    const historyFile = path.join(dir, 'users', sha('alice') + '.json')
    await fs.writeFile(historyFile, JSON.stringify({ version: 1, records }))
    const restarted = harness({ options: { cacheDir: dir } })
    const likes = (await restarted.request('/api/discovery/likes')).data.tracks
    assert.deepEqual(likes.map(t => t.title), ['Older song', 'parallel'])
    assert.ok(likes.every(t => t.discovery === null))
    assert.equal(likes[0].previewUrl, undefined)
    assert.equal(likes[1].source, 'Deezer')
    assert.equal(likes[1].url, job.results[0].url)
    assert.ok(likes[1].previewUrl)
    await fs.rm(path.join(dir, 'index-v2.json'))
    const evicted = harness({ options: { cacheDir: dir } })
    assert.deepEqual((await evicted.request('/api/discovery/likes')).data.tracks, likes)
    assert.equal((await evicted.request(likes[1].previewUrl)).bytes.toString(), 'parallel.mp3')
  } finally { await fs.rm(dir, { recursive: true, force: true }) }
})

test('saved preview fallback revalidates catalog policy and never fetches an invalid source', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'discovery-likes-invalid-'))
  try {
    const id = sha('deezer:1').slice(0, 32)
    const track = { id, title: 'Song', artist: 'Artist', provider: 'deezer', providerTrackId: '1', source: 'Deezer',
      url: 'https://www.deezer.com/track/1', audioPolicy: 'personal-preview', audioEligible: true }
    await fs.mkdir(path.join(dir, 'users'))
    await fs.writeFile(path.join(dir, 'users', sha('alice') + '.json'), JSON.stringify({ version: 1, records: [
      { id, title: track.title, artist: track.artist, identity: 'artist:song', rating: 'like', ratedAt: 1, track,
        playback: { ...track, audioUrl: 'http://127.0.0.1/private' }, discovery: null },
    ] }))
    let audioFetches = 0
    const providers = createDiscoveryProviders({ fetchImpl: async () => { audioFetches++; throw new Error('must not fetch') } })
    const h = harness({ options: { cacheDir: dir, providers } })
    assert.equal((await h.request('/api/discovery/likes')).data.tracks[0].previewUrl, undefined)
    assert.equal((await h.request(`/api/discovery/preview/${id}`)).status, 404)
    assert.equal(audioFetches, 0)
  } finally { await fs.rm(dir, { recursive: true, force: true }) }
})

test('feedback pins the specified owned search when another tab has shown the same recording later', async () => {
  const h = harness()
  const original = await h.done((await h.start({ ...textInput, text: 'original open tab' })).data.id)
  const newer = await h.done((await h.start({ ...textInput, text: 'newer open tab' })).data.id)
  const bob = await h.done((await h.start(textInput, 'bob')).data.id, 'bob')
  const trackId = original.results[0].id
  const rate = jobId => h.request('/api/discovery/feedback', { method: 'POST', body: { trackId, rating: 'like', jobId } })
  assert.equal((await rate(bob.id)).status, 404)
  assert.equal((await rate('../invalid')).status, 400)
  assert.equal((await rate('missing-search')).status, 404)
  assert.equal((await rate(original.id)).status, 200)
  const liked = (await h.request('/api/discovery/likes')).data.tracks[0]
  assert.equal(liked.discovery.input.text, 'original open tab')
  assert.equal((await rate(newer.id)).status, 200)
  await h.get(newer.id)
  assert.deepEqual((await h.request('/api/discovery/likes')).data.tracks[0], liked)
})

test('fragment inputs reject malformed, reversed, too short, oversized and text-mode ranges before audio work', async () => {
  const h = harness()
  for (const fragment of [null, [], '0:30', {}, { startSeconds: -1, endSeconds: 25 },
    { startSeconds: 30, endSeconds: 20 }, { startSeconds: 20, endSeconds: 20.9 },
    { startSeconds: 0, endSeconds: 121 }, { startSeconds: 1799, endSeconds: 1801 },
    { startSeconds: '20', endSeconds: 30 }, { startSeconds: 20, endSeconds: 30, arbitrary: true }])
    assert.equal((await h.start({ ...trackInput, fragment })).status, 400, JSON.stringify(fragment))
  assert.equal((await h.start({ ...textInput, fragment: { startSeconds: 0, endSeconds: 25 } })).status, 400)
  assert.ok(h.calls.every(call => call.url.hostname === 'navidrome.test' && call.url.pathname === '/api/song'))
})

test('fragment beyond reference duration fails before stream download or catalog lookup', async () => {
  const h = harness({ fetchOverride: url => url.pathname === '/api/song/local-song'
    ? response({ id: 'local-song', title: 'Reference', artist: 'Artist', duration: 100 }) : undefined })
  const job = await h.done((await h.start({ ...trackInput, fragment: { startSeconds: 80, endSeconds: 105 } })).data.id)
  assert.equal(job.state, 'error')
  assert.match(job.error, /границы выбранного трека/)
  assert.ok(!h.calls.some(call => ['/rest/stream', '/embed/audio'].includes(call.url.pathname) || call.url.hostname === 'catalog.test'))
})

test('different fragments change both catalog direction and sound ranking using the same cropped bytes for every model', async () => {
  const encoded = []
  const h = harness({ options: { fragmentEncoder: async (bytes, fragment, signal) => {
    assert.equal(bytes.toString(), 'local-reference'); assert.equal(signal.aborted, false)
    const crop = Buffer.from(`selected:${fragment.startSeconds}-${fragment.endSeconds}`)
    encoded.push(crop); return crop
  } }, fetchOverride: (url, init) => {
    if (url.pathname === '/api/song/local-song') return response({ id: 'local-song', title: 'Reference', artist: 'Artist', genre: 'Whole-song metal', duration: 240 })
    if (url.pathname === '/embed/text') {
      const input = JSON.parse(init.body)
      return response(vector(input.text === 'This is a jazz music track.' ? [0, 1] : [1, 0], input.model))
    }
    if (url.pathname === '/embed/audio') {
      const label = Buffer.from(init.body).toString()
      return response(vector(label === 'selected:80-105' || label === 'orthogonal.mp3' ? [0, 1] : [1, 0], url.searchParams.get('model'), 'r1', init.body))
    }
  } })
  const first = await h.done((await h.start({ ...trackInput, model: 'hybrid', fragment: { startSeconds: 0, endSeconds: 25 } })).data.id)
  const second = await h.done((await h.start({ ...trackInput, model: 'hybrid', fragment: { startSeconds: 80, endSeconds: 105 } })).data.id)
  assert.equal(first.state, 'done', first.error); assert.equal(second.state, 'done', second.error)
  assert.equal(first.results[0].title, 'parallel'); assert.equal(second.results[0].title, 'orthogonal')
  assert.equal(first.profile[0].genre, 'ambient'); assert.equal(second.profile[0].genre, 'jazz')
  assert.notEqual(first.catalogQuery, second.catalogQuery)
  for (const [index, job] of [first, second].entries()) {
    const calls = h.calls.filter(call => call.url.pathname === '/embed/audio' && Buffer.from(call.init.body).equals(encoded[index]))
    assert.deepEqual(calls.map(call => call.url.searchParams.get('model')).sort(), ['clap', 'mert'])
    assert.equal(job.reference.audioSha256, sha(encoded[index]))
    assert.deepEqual(job.reference.fragment, job.input.fragment)
    assert.equal(job.reference.sourceDurationSeconds, 240)
  }
  const searches = h.calls.filter(call => call.url.hostname === 'catalog.test')
  assert.ok(searches.every(call => call.init.input.seed === undefined && !call.init.input.query.includes('Whole-song metal')))
  assert.deepEqual(searches.map(call => call.init.input.profile), [first.profile, second.profile])
})

test('a fragment requiring a separate CLAP profile never sends full-song audio to that model', async () => {
  const h = harness({ options: { fragmentEncoder: async () => Buffer.from('selected fragment') } })
  const job = await h.done((await h.start({ ...trackInput, model: 'mert', fragment: { startSeconds: 80, endSeconds: 105 } })).data.id)
  assert.equal(job.state, 'done', job.error)
  const calls = h.calls.filter(call => call.url.pathname === '/embed/audio')
  assert.deepEqual(calls.filter(call => Buffer.from(call.init.body).toString() === 'selected fragment').map(call => call.url.searchParams.get('model')), ['mert', 'clap'])
  assert.ok(calls.every(call => Buffer.from(call.init.body).toString() !== 'local-reference'))
})

test('cancelling a fragment decoder cannot submit audio or publish results after it finishes', async () => {
  let entered, release
  const started = new Promise(resolve => { entered = resolve })
  const resume = new Promise(resolve => { release = resolve })
  const h = harness({ options: { fragmentEncoder: async (bytes, fragment, signal) => {
    entered(); await resume; assert.equal(signal.aborted, true); return Buffer.from('cancelled fragment')
  } } })
  const created = await h.start({ ...trackInput, fragment: { startSeconds: 0, endSeconds: 25 } })
  await started
  assert.equal((await h.request(`/api/discovery/jobs/${created.data.id}`, { method: 'DELETE' })).data.state, 'cancelled')
  release()
  // A subsequent queued job can run only after the cancelled decoder returns.
  assert.equal((await h.done((await h.start(textInput, 'bob')).data.id, 'bob')).state, 'done')
  const cancelled = (await h.get(created.data.id)).data
  assert.equal(cancelled.state, 'cancelled'); assert.deepEqual(cancelled.results, [])
  assert.ok(!h.calls.some(call => call.url.pathname === '/embed/audio' && Buffer.from(call.init.body).toString() === 'cancelled fragment'))
})

test('waveform route verifies session and exact library track, uses private POST credentials and returns bounded peaks', async () => {
  let decodes = 0
  const waveform = { duration: 200.25, peaks: [0, 0.5, 1, 0.1] }
  const h = harness({ options: { waveformEncoder: async (bytes, signal) => {
    decodes++; assert.equal(bytes.toString(), 'local-reference'); assert.equal(signal.aborted, false); return waveform
  } } })
  const route = '/api/discovery/reference/local-song/waveform'
  const body = { subsonic: trackInput.subsonic }
  assert.equal((await h.request(route, { method: 'POST', body, owner: null })).status, 401)
  assert.equal(h.calls.length, 0)
  assert.equal((await h.request(route, { method: 'POST', body: {} })).status, 400)
  const result = await h.request(route, { method: 'POST', body })
  assert.equal(result.status, 200); assert.deepEqual(result.data, waveform); assert.equal(decodes, 1)
  assert.equal(result.headers['Cache-Control'], 'no-store')
  const stream = h.calls.find(call => call.url.pathname === '/rest/stream')
  assert.equal(stream.init.method, 'POST'); assert.equal(stream.url.search, '')
  assert.equal(new URLSearchParams(stream.init.body).get('id'), 'local-song')
  assert.ok(!JSON.stringify(result.data).includes('test-md5'))
  assert.ok(!h.calls.some(call => call.url.hostname === 'worker.test'))
  const wrongSong = harness({ options: { waveformEncoder: async () => { assert.fail('Must not decode an unrelated song') } },
    fetchOverride: url => url.pathname === '/api/song/local-song' ? response({ id: 'other-song' }) : undefined })
  assert.equal((await wrongSong.request(route, { method: 'POST', body })).status, 502)
  assert.ok(!wrongSong.calls.some(call => call.url.pathname === '/rest/stream'))
})

test('waveform concurrency is bounded and a completed request releases its slot', async () => {
  let entered, release
  const started = new Promise(resolve => { entered = resolve })
  const resume = new Promise(resolve => { release = resolve })
  const h = harness({ options: { waveformEncoder: async () => { entered(); await resume; return { duration: 25, peaks: [0.5] } } } })
  const route = '/api/discovery/reference/local-song/waveform', request = () => h.request(route, { method: 'POST', body: { subsonic: trackInput.subsonic } })
  const first = request(); await started
  assert.equal((await request()).status, 429)
  release(); assert.equal((await first).status, 200); assert.equal((await request()).status, 200)
})

test('FFmpeg waveform represents real amplitude and exact fractional crops contain only selected audio', async t => {
  try {
    await new Promise((resolve, reject) => execFile(process.env.DISCOVERY_FFMPEG || 'ffmpeg', ['-version'], error => error ? reject(error) : resolve()))
  } catch (error) { if (error.code === 'ENOENT') return t.skip('FFmpeg is unavailable'); throw error }
  const rate = 8000, samples = 4 * rate, wav = Buffer.alloc(44 + samples * 2)
  wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34)
  wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40)
  for (let sample = 0; sample < samples; sample++) {
    const loud = sample >= 2 * rate
    wav.writeInt16LE(Math.round(Math.sin(2 * Math.PI * (loud ? 880 : 220) * sample / rate) * (loud ? 16000 : 2000)), 44 + sample * 2)
  }
  const waveform = await makeWaveform(wav)
  assert.equal(waveform.duration, 4); assert.equal(waveform.peaks.length, 1536)
  assert.ok(waveform.peaks.every(peak => Number.isFinite(peak) && peak >= 0 && peak <= 1))
  assert.ok(Math.max(...waveform.peaks.slice(0, 700)) < 0.07)
  assert.ok(Math.min(...waveform.peaks.slice(800)) > 0.45)
  const metadataBounded = await makeWaveform(wav, undefined, 3.9)
  assert.equal(metadataBounded.duration, 3.9, 'MP3 padding beyond the library duration must not be selectable')
  const audioBounded = await makeWaveform(wav, undefined, 4.1)
  assert.equal(audioBounded.duration, 4, 'short audio cannot extend to an optimistic metadata duration')
  const first = await makeFragment(wav, { startSeconds: 0.25, endSeconds: 1.5 })
  const second = await makeFragment(wav, { startSeconds: 2.25, endSeconds: 3.5 })
  const frequency = bytes => {
    const count = bytes.readUInt32LE(40) / 2, sampleRate = bytes.readUInt32LE(24)
    let crossings = 0
    for (let sample = 1; sample < count; sample++) if (bytes.readInt16LE(44 + (sample - 1) * 2) <= 0 && bytes.readInt16LE(44 + sample * 2) > 0) crossings++
    return crossings / (count / sampleRate)
  }
  for (const crop of [first, second]) assert.equal(crop.readUInt32LE(40) / (crop.readUInt32LE(24) * 2), 1.25)
  assert.ok(Math.abs(frequency(first) - 220) < 1)
  assert.ok(Math.abs(frequency(second) - 880) < 1)
  assert.notEqual(sha(first), sha(second))
  await assert.rejects(makeFragment(wav, { startSeconds: 3, endSeconds: 5 }), { status: 400 })
  const controller = new AbortController(); controller.abort()
  await assert.rejects(makeFragment(wav, { startSeconds: 0, endSeconds: 1 }, controller.signal), { name: 'AbortError' })
})

test('saved fragment search retains its exact interval and reference across another search, later polls and server restart', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'discovery-fragment-likes-'))
  try {
    const options = { cacheDir: dir, fragmentEncoder: async (bytes, fragment) => Buffer.from(`selected ${fragment.startSeconds}`) }
    const h = harness({ options, fetchOverride: url => url.pathname === '/api/song/local-song'
      ? response({ id: 'local-song', title: 'Original song', artist: 'Original artist', duration: 240 }) : undefined })
    const first = await h.done((await h.start({ ...trackInput, fragment: { startSeconds: 80, endSeconds: 105 } })).data.id)
    assert.equal(first.state, 'done', first.error)
    const later = await h.done((await h.start({ ...trackInput, fragment: { startSeconds: 120, endSeconds: 150 } })).data.id)
    assert.equal(later.state, 'done', later.error)
    const result = await h.request('/api/discovery/feedback', { method: 'POST', body: {
      trackId: first.results[0].id, rating: 'like', jobId: first.id, fragment: { startSeconds: 1, endSeconds: 5 },
    } })
    assert.equal(result.status, 200)
    const saved = (await h.request('/api/discovery/likes')).data.tracks[0]
    assert.deepEqual(saved.discovery.input.fragment, { startSeconds: 80, endSeconds: 105 })
    assert.equal(saved.discovery.reference.title, 'Original song'); assert.equal(saved.discovery.reference.artist, 'Original artist')
    await h.get(later.id)
    const wholeTrack = await h.done((await h.start(trackInput)).data.id)
    assert.equal(wholeTrack.state, 'done', wholeTrack.error); assert.equal(wholeTrack.input.fragment, undefined)
    assert.deepEqual((await h.request('/api/discovery/likes')).data.tracks, [saved])
    assert.deepEqual((await harness({ options: { cacheDir: dir } }).request('/api/discovery/likes')).data.tracks, [saved])
  } finally { await fs.rm(dir, { recursive: true, force: true }) }
})
