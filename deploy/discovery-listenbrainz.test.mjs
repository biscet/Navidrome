import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createListenBrainz, seedArtistMbid } from './discovery-listenbrainz.mjs'

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
const mbid = value => `00000000-0000-0000-0000-${String(value).padStart(12, '0')}`
const artistMbid = '8f6bd1e4-fbe1-4f50-aa9b-94c450ec0f11'
const metadata = id => ({ recording: { name: `Recording ${id}`, length: 238000, isrcs: ['GBAQT9400061'] },
  artist: { name: 'Portishead', artists: [{ artist_mbid: artistMbid }] } })

test('public artist/tag radio and batch recording metadata obey the official contract without authentication', async () => {
  const calls = []
  const provider = createListenBrainz({ fetchImpl: async (input, init) => {
    const url = new URL(input)
    calls.push({ url, init })
    assert.equal(url.origin, 'https://api.listenbrainz.org')
    assert.equal(init.headers.Authorization, undefined)
    assert.equal(init.headers['X-ND-Authorization'], undefined)
    assert.equal(init.redirect, 'manual')
    if (url.pathname === `/1/lb-radio/artist/${artistMbid}`) {
      assert.equal(url.searchParams.get('mode'), 'medium')
      assert.equal(url.searchParams.get('pop_begin'), '0')
      assert.equal(url.searchParams.get('pop_end'), '100')
      assert.ok(Number(url.searchParams.get('max_recordings_per_artist')) <= 4)
      return json({ [artistMbid]: [{ recording_mbid: mbid(1), similar_artist_mbid: artistMbid, similar_artist_name: 'Portishead', total_listen_count: 100 },
        { recording_mbid: mbid(2), similar_artist_mbid: artistMbid, similar_artist_name: 'Portishead', total_listen_count: 80 }] })
    }
    if (url.pathname === '/1/lb-radio/tags') {
      assert.equal(url.searchParams.get('tag'), 'trip hop')
      assert.equal(url.searchParams.get('operator'), 'OR')
      return json([{ recording_mbid: mbid(2), percent: 100, source: 'recording', tag_count: 2 }, { recording_mbid: mbid(3), percent: 80 }])
    }
    if (url.pathname === '/1/metadata/recording/') {
      assert.equal(url.searchParams.get('inc'), 'artist')
      return json(Object.fromEntries(url.searchParams.get('recording_mbids').split(',').map(id => [id, metadata(id)])))
    }
    assert.fail('Unexpected public endpoint')
  } })
  const result = await provider.search({ seed: { mbzArtistId: artistMbid }, genres: ['trip hop'], limit: 12 })
  assert.equal(result.tracks.length, 3)
  assert.deepEqual(result.warnings, [])
  const shared = result.tracks.find(track => track.recordingMbid === mbid(2))
  assert.deepEqual(shared.candidateSources.sort(), ['listenbrainz-artist', 'listenbrainz-tag:trip hop'])
  assert.deepEqual(shared.catalogRanks, { 'listenbrainz-artist': 2, 'listenbrainz-tag:trip hop': 1 })
  assert.deepEqual(shared.artistMbids, [artistMbid])
  assert.deepEqual(shared.isrcs, ['GBAQT9400061'])
  assert.equal(shared.duration, 238)
  assert.ok(calls.every(({ url }) => !url.pathname.includes('/lookup') && !url.pathname.includes('/user/')))
})

test('metadata lookups are bounded to 96 descriptors and 50 MBIDs per request', async () => {
  const batches = []
  const provider = createListenBrainz({ fetchImpl: async input => {
    const url = new URL(input)
    if (url.pathname === '/1/lb-radio/tags') {
      assert.equal(url.searchParams.get('count'), '96')
      return json(Array.from({ length: 150 }, (_, i) => ({ recording_mbid: mbid(i) })))
    }
    const ids = url.searchParams.get('recording_mbids').split(',')
    batches.push(ids)
    return json(Object.fromEntries(ids.map(id => [id, metadata(id)])))
  } })
  const result = await provider.search({ genres: ['jazz'], limit: 9999 })
  assert.equal(result.tracks.length, 96)
  assert.deepEqual(batches.map(batch => batch.length), [50, 46])
})

test('one radio failure is visible and does not discard the independent radio branch', async () => {
  const provider = createListenBrainz({ fetchImpl: async input => {
    const url = new URL(input)
    if (url.pathname.includes('/artist/')) return json({}, 503)
    if (url.pathname === '/1/lb-radio/tags') return json([{ recording_mbid: mbid(1) }])
    return json({ [mbid(1)]: metadata(1) })
  } })
  const result = await provider.search({ seed: { mbzArtistId: artistMbid }, genres: ['jazz'] })
  assert.equal(result.tracks.length, 1)
  assert.ok(result.warnings.some(warning => warning.includes('HTTP 503')))
})

test('unknown MBIDs, malformed radio/metadata, oversized responses and missing metadata fail visibly', async () => {
  for (const variant of ['shape', 'metadata', 'large', 'missing']) {
    const provider = createListenBrainz({ fetchImpl: async input => {
      const url = new URL(input)
      if (url.pathname === '/1/lb-radio/tags') {
        if (variant === 'shape') return json({ error: 'changed schema' })
        if (variant === 'large') return new Response('[]', { headers: { 'content-length': String(3 * 1024 * 1024) } })
        return json([{ recording_mbid: mbid(1) }, { recording_mbid: 'https://evil.example' }])
      }
      return json(variant === 'metadata' ? [] : {})
    } })
    const result = await provider.search({ genres: ['jazz'] })
    assert.equal(result.tracks.length, 0, variant)
    assert.ok(result.warnings.length, variant)
  }
})

test('cancellation propagates during radio and never becomes a successful empty result', async () => {
  const controller = new AbortController()
  const provider = createListenBrainz({ fetchImpl: async () => {
    controller.abort(new Error('cancelled-radio'))
    throw controller.signal.reason
  } })
  await assert.rejects(provider.search({ genres: ['jazz'], signal: controller.signal }), /cancelled-radio/)
})

test('radio timeout is bounded and visible; disabled provider performs no request', async () => {
  const provider = createListenBrainz({ timeoutMs: 5, fetchImpl: async (input, init) => new Promise((resolve, reject) => {
    const timeout = setTimeout(() => resolve(json([])), 500)
    init.signal.addEventListener('abort', () => { clearTimeout(timeout); reject(init.signal.reason) }, { once: true })
  }) })
  const result = await provider.search({ genres: ['jazz'] })
  assert.equal(result.tracks.length, 0)
  assert.ok(result.warnings.some(warning => warning.includes('вовремя')))
  const disabled = createListenBrainz({ enabled: false, fetchImpl: () => assert.fail('Must not fetch') })
  assert.deepEqual(await disabled.search({ genres: ['jazz'] }), { tracks: [], warnings: [] })
})

test('artist radio uses a provided valid MBID and does not guess an artist from its name', async () => {
  assert.equal(seedArtistMbid({ mbzArtistId: artistMbid }), artistMbid)
  assert.equal(seedArtistMbid({ mbzArtistId: 'invalid', artistMbids: [artistMbid] }), artistMbid)
  const provider = createListenBrainz({ fetchImpl: () => assert.fail('No MBID or tag to query') })
  const result = await provider.search({ seed: { artist: 'Ambiguous artist name' } })
  assert.equal(result.tracks.length, 0)
  assert.ok(result.warnings.some(warning => warning.includes('MusicBrainz ID')))
})
