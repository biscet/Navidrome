import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createDiscoveryProviders, sameRecording, isDeezerPreviewUrl, discoveryGenreTerms, recordingIdentity } from './discovery-providers.mjs'

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const seed = { title: 'Teardrop', artist: 'Massive Attack', duration: 327 }
const preview = (id) => `https://cdnt-preview.dzcdn.net/api/1/${id}.mp3?signature=expiring`
const song = (id, title = `Song ${id}`, artistId = 2, artist = `Artist ${artistId}`) => ({ id, title, duration: 327, artist: { id: artistId, name: artist }, preview: preview(id), readable: true, album: { title: 'Album', cover_medium: 'https://cdn-images.dzcdn.net/images/cover/a.jpg' } })
const reference = song(100, seed.title, 1, seed.artist)

function harness(override = () => undefined, options = {}) {
  const calls = []
  const providers = createDiscoveryProviders({
    listenbrainzEnabled: false,
    lastfmApiKey: '',
    ...options,
    fetchImpl: async (input, init) => {
      const url = new URL(input)
      calls.push({ url, init })
      const result = await override(url, init)
      if (result !== undefined) return result
      if (url.hostname === 'api.deezer.com') {
        if (url.pathname === '/search') return json({ data: [reference] })
        if (url.pathname === '/artist/1/related') return json({ data: [{ id: 2 }, { id: 3 }] })
        if (url.pathname === '/artist/2/top') return json({ data: [song(201), song(202)] })
        if (url.pathname === '/artist/3/top') return json({ data: [song(301, 'Song 301', 3), song(302, 'Song 302', 3)] })
      }
      if (url.hostname === 'cdnt-preview.dzcdn.net') return new Response(Buffer.alloc(1000, 1), { status: 206, headers: { 'Content-Type': 'audio/mpeg', 'Content-Range': 'bytes 0-999/1000' } })
      throw new Error('Unexpected mock request')
    },
  })
  return { providers, calls }
}

test('no-key discovery resolves the exact seed and interleaves related artists', async () => {
  const { providers, calls } = harness()
  const result = await providers.search({ seed, query: 'trip hop', limit: 4 })
  assert.deepEqual(result.tracks.map((track) => track.title), ['Song 201', 'Song 301', 'Song 202', 'Song 302'])
  assert.ok(result.tracks.every((track) => providers.validateTrack(track) && track.audioEligible && track.source === 'Deezer' && track.matchType === 'similar-artist' && track.catalogScore === null))
  assert.ok(calls.every(({ url, init }) => ['api.deezer.com'].includes(url.hostname) && init.redirect === 'manual' && !init.headers.Authorization && !init.headers['X-ND-Authorization']))
  assert.deepEqual(result.requiredCredentials, [])
  assert.equal(providers.status().providers.find((p) => p.id === 'lastfm').configured, false)
})

test('sameRecording does not resolve another artist, remix, live or very different duration', () => {
  assert.equal(sameRecording(seed, reference), true)
  assert.equal(sameRecording({ ...seed, title: 'teardrop!' }, reference), true)
  assert.equal(sameRecording(seed, { ...reference, artist: { name: 'Cover Band' } }), false)
  assert.equal(sameRecording(seed, { ...reference, title: 'Teardrop (Live)', title_short: 'Teardrop' }), false)
  assert.equal(sameRecording(seed, { ...reference, title: 'Teardrop (Remix)', title_short: 'Teardrop' }), false)
  assert.equal(sameRecording(seed, { ...reference, duration: 90 }), false)
})

test('an unresolved seed never selects an arbitrary search result as the reference artist', async () => {
  const { providers, calls } = harness((url) => url.pathname === '/search' ? json({ data: [song(90, 'Wrong song', 99, 'Other artist')] }) : undefined)
  const result = await providers.search({ seed })
  assert.deepEqual(result.tracks, [])
  assert.ok(result.warnings.some((w) => w.includes('не подтверждён')))
  assert.equal(calls.filter(({ url }) => url.pathname.includes('/related')).length, 0)
})

test('Last.fm track similarity discovers candidates but never claims an acoustic score', async () => {
  const { providers, calls } = harness((url) => {
    if (url.hostname === 'ws.audioscrobbler.com') {
      assert.equal(url.searchParams.get('api_key'), 'server-only-key')
      assert.equal(url.searchParams.get('method'), 'track.getSimilar')
      return json({ similartracks: { track: [{ name: 'Glory Box', artist: { name: 'Portishead' }, match: '0.92' }] } })
    }
    if (url.pathname === '/search' && url.searchParams.get('q').includes('Portishead')) return json({ data: [song(400, 'Glory Box', 4, 'Portishead')] })
  }, { lastfmApiKey: 'server-only-key' })
  const result = await providers.search({ seed, limit: 1 })
  assert.equal(result.tracks[0].title, 'Glory Box')
  assert.equal(result.tracks[0].discoveredBy, 'Last.fm')
  assert.equal(result.tracks[0].matchType, 'similar-track')
  assert.equal(result.tracks[0].catalogScore, 0.92)
  assert.equal(result.tracks[0].score, undefined)
  assert.ok(!JSON.stringify(result).includes('server-only-key'))
  assert.ok(!JSON.stringify(providers.status()).includes('server-only-key'))
  assert.ok(calls.filter(({ url }) => url.hostname === 'api.deezer.com').every(({ url }) => !url.search.includes('server-only-key')))
})

test('Last.fm falls back to related artist top tracks when track similarity is empty', async () => {
  const { providers } = harness((url) => {
    if (url.hostname === 'ws.audioscrobbler.com') {
      switch (url.searchParams.get('method')) {
        case 'track.getSimilar': return json({ similartracks: { track: [] } })
        case 'artist.getSimilar': return json({ similarartists: { artist: [{ name: 'Portishead' }] } })
        case 'artist.getTopTracks': return json({ toptracks: { track: [{ name: 'Glory Box' }] } })
      }
    }
    if (url.pathname === '/search' && url.searchParams.get('q').includes('Portishead')) return json({ data: [song(400, 'Glory Box', 4, 'Portishead')] })
  }, { lastfmApiKey: 'key' })
  const result = await providers.search({ seed, limit: 1 })
  assert.equal(result.tracks[0].discoveredBy, 'Last.fm')
  assert.equal(result.tracks[0].matchType, 'similar-artist')
})

test('provider API errors are isolated and secrets cannot leak through diagnostics', async () => {
  const { providers } = harness((url) => url.hostname === 'ws.audioscrobbler.com' ? json({ error: 10, message: 'Secret server-only-key must never leak' }) : undefined, { lastfmApiKey: 'server-only-key' })
  const result = await providers.search({ seed, limit: 4 })
  assert.equal(result.tracks.length, 4)
  assert.ok(result.warnings.includes('Last.fm отклонил ключ API.'))
  assert.ok(!JSON.stringify(result).includes('server-only-key'))
})

test('preview retrieval is bounded, no auth is sent, and no file/foreign URL is accepted', async () => {
  const { providers, calls } = harness()
  const { tracks } = await providers.search({ seed, limit: 1 })
  const bytes = await providers.fetchAudio(tracks[0])
  assert.equal(bytes.length, 1000)
  const audio = calls.at(-1)
  assert.equal(audio.init.redirect, 'manual')
  assert.equal(audio.init.headers.Range, 'bytes=0-2097151')
  assert.equal(audio.init.headers.Authorization, undefined)
  for (const url of ['http://cdnt-preview.dzcdn.net/api/a.mp3', 'https://evil.dzcdn.net/a.mp3', 'https://cdnt-preview.dzcdn.net.evil.test/a.mp3', 'https://user@cdnt-preview.dzcdn.net/a.mp3', 'https://127.0.0.1/a.mp3', 'file:///music/a.mp3', 'https://archive.org/a.mp3']) {
    assert.equal(isDeezerPreviewUrl(url), false)
    await assert.rejects(providers.fetchAudio({ ...tracks[0], audioUrl: url }))
  }
})

test('expired signed previews are refreshed using the same verified recording', async () => {
  let first = true
  const { providers } = harness((url) => {
    if (url.hostname === 'cdnt-preview.dzcdn.net' && first) { first = false; return new Response(null, { status: 403 }) }
    if (url.pathname === '/track/201') return json(song(201))
  })
  const { tracks } = await providers.search({ seed, limit: 1 })
  assert.equal((await providers.fetchAudio(tracks[0])).length, 1000)
})

test('preview redirects, HTML, oversized streams and mismatched refresh tracks fail closed', async () => {
  for (const variant of ['redirect', 'html', 'large', 'changed']) {
    const { providers } = harness((url) => {
      if (url.hostname === 'cdnt-preview.dzcdn.net') {
        if (variant === 'redirect') return new Response(null, { status: 302, headers: { Location: 'http://127.0.0.1/private' } })
        if (variant === 'html') return new Response('<html>oops</html>', { headers: { 'Content-Type': 'text/html' } })
        if (variant === 'large') return new Response(Buffer.alloc(2 * 1024 * 1024 + 1), { headers: { 'Content-Type': 'audio/mpeg' } })
        if (variant === 'changed') return new Response(null, { status: 403 })
      }
      if (url.pathname === '/track/201') return json(song(999))
    })
    const { tracks } = await providers.search({ seed, limit: 1 })
    await assert.rejects(providers.fetchAudio(tracks[0]), undefined, variant)
  }
})

test('cancellation is authoritative and does not become an ordinary catalog warning', async () => {
  const controller = new AbortController()
  const { providers, calls } = harness()
  controller.abort(new Error('cancelled-by-user'))
  await assert.rejects(providers.search({ seed, signal: controller.signal }), /cancelled-by-user/)
  assert.equal(calls.length, 0)
})

test('unavailable previews remain metadata only and duplicate recordings are excluded', async () => {
  const { providers } = harness((url) => {
    if (url.pathname === '/artist/2/top') return json({ data: [song(201), { ...song(202), preview: null }] })
    if (url.pathname === '/artist/3/top') return json({ data: [song(201), song(999, 'Song 201'), reference] })
  })
  const result = await providers.search({ seed, limit: 10 })
  assert.deepEqual(result.tracks.map((t) => t.title), ['Song 201', 'Song 202'])
  assert.equal(result.tracks[1].audioEligible, false)
  assert.equal(result.tracks[1].audioUrl, undefined)
  await assert.rejects(providers.fetchAudio(result.tracks[1]), /нет доступного/)
})

test('sound-profile genres expand to relevant playlist tracks when related artists run out', async () => {
  const { providers, calls } = harness((url) => {
    if (url.pathname === '/artist/1/related') return json({ data: [] })
    if (url.pathname === '/search/playlist') {
      assert.equal(url.searchParams.get('q'), 'trip hop')
      return json({ data: [{ id: 801, title: 'Rock Road Trip', public: true }, { id: 802, title: 'Trip-Hop Essentials', public: true }, { id: 803, title: 'Trip Hop private', public: false }] })
    }
    if (url.pathname === '/playlist/802/tracks') return json({ data: [song(401, 'Glory Box', 4, 'Portishead'), song(402, 'Roads', 4, 'Portishead')] })
  })
  const result = await providers.search({ seed, profile: [{ genre: 'trip hop', score: 0.4 }], limit: 2 })
  assert.deepEqual(result.tracks.map((track) => track.title), ['Glory Box', 'Roads'])
  assert.ok(result.tracks.every((track) => track.matchType === 'audio-profile-search'))
  assert.equal(calls.filter(({ url }) => url.pathname.startsWith('/playlist/')).length, 1)
  assert.ok(!calls.some(({ url }) => url.pathname === '/search' && url.searchParams.get('q') === 'trip hop'))
})

test('genre discovery uses at most the two highest sound-profile genres and supports explicit genre text', () => {
  assert.deepEqual(discoveryGenreTerms([{ genre: 'ambient', score: 0.3 }, { genre: 'jazz', score: 0.5 }, { genre: 'rock', score: 0.1 }, { genre: 'jazz', score: 0.4 }]), ['jazz', 'ambient'])
  assert.deepEqual(discoveryGenreTerms(null, 'dark atmospheric techno, minimal'), ['techno'])
  assert.deepEqual(discoveryGenreTerms({ genres: [{ genre: 'trip hop', score: 0.8 }] }, 'music'), ['trip hop'])
  assert.deepEqual(discoveryGenreTerms(null, 'music'), [])
})

test('explicit genre has a source quota even when related artists already fill all 48 slots', async () => {
  const run = async genre => {
    const { providers, calls } = harness(url => {
      if (url.pathname === '/artist/1/related') return json({ data: Array.from({ length: 8 }, (_, i) => ({ id: i + 2 })) })
      if (/^\/artist\/\d+\/top$/.test(url.pathname)) {
        const artist = Number(url.pathname.split('/')[2])
        return json({ data: Array.from({ length: 6 }, (_, i) => song(artist * 100 + i, undefined, artist)) })
      }
      if (url.pathname === '/search/playlist') return json({ data: [{ id: genre === 'jazz' ? 801 : 802, title: `${genre} essentials` }] })
      if (url.pathname.startsWith('/playlist/')) return json({ data: Array.from({ length: 30 }, (_, i) => song((genre === 'jazz' ? 8000 : 9000) + i, undefined, 100 + i)) })
    })
    const result = await providers.search({ seed, query: genre })
    assert.equal(result.tracks.length, 48)
    assert.ok(result.tracks.some(track => track.candidateSources.includes(`deezer-genre:${genre}`)))
    assert.ok(result.tracks.some(track => track.candidateSources.includes('deezer-related')))
    assert.equal(calls.filter(({ url }) => url.pathname === '/search/playlist').length, 1)
    return result.tracks.map(track => track.id)
  }
  assert.notDeepEqual(await run('techno'), await run('jazz'))
})

test('raw duplicates cannot satisfy the preview target or block bounded page backfill', async () => {
  const { providers, calls } = harness(url => {
    if (url.pathname === '/artist/1/related') return json({ data: Array.from({ length: 8 }, (_, i) => ({ id: i + 2 })) })
    if (/^\/artist\/\d+\/top$/.test(url.pathname)) return json({ data: Array.from({ length: 6 }, () => song(990)) })
    if (url.pathname === '/search/playlist') return json({ data: [{ id: 801, title: 'Jazz selection' }] })
    if (url.pathname === '/playlist/801/tracks') {
      const count = Number(url.searchParams.get('limit'))
      return json({ data: Number(url.searchParams.get('index')) === 0
        ? Array.from({ length: count }, () => song(990))
        : Array.from({ length: 47 }, (_, i) => song(3000 + i, undefined, 10 + i)), total: 500 })
    }
  })
  const result = await providers.search({ seed, query: 'jazz' })
  assert.equal(result.tracks.length, 48)
  assert.equal(result.stats.audioEligible, 48)
  assert.ok(result.stats.raw > result.stats.unique)
  assert.equal(calls.filter(({ url }) => url.pathname === '/playlist/801/tracks').length, 2)
  assert.deepEqual(result.tracks.find(track => track.providerTrackId === '990').candidateSources.sort(), ['deezer-genre:jazz', 'deezer-related'])
})

test('metadata-only and excluded tracks trigger backfill; source ranks and identity exclusions survive dedup', async () => {
  const skip = song(2100, 'Already Known', 7, 'Known Artist')
  const { providers, calls } = harness(url => {
    if (url.pathname === '/artist/1/related') return json({ data: [] })
    if (url.pathname === '/search/playlist') return json({ data: [{ id: 801, title: 'Jazz songs' }] })
    if (url.pathname === '/playlist/801/tracks') {
      const offset = Number(url.searchParams.get('index')), count = Number(url.searchParams.get('limit'))
      return json({ data: offset === 0
        ? Array.from({ length: count }, (_, i) => i === 0 ? skip : { ...song(1000 + i), preview: null })
        : Array.from({ length: 6 }, (_, i) => song(2200 + i, undefined, 30 + i)), total: 100 })
    }
  })
  const result = await providers.search({ seed, query: 'jazz', limit: 6, excludeIdentities: [recordingIdentity(skip)] })
  assert.equal(result.tracks.length, 6)
  assert.ok(result.tracks.every(track => track.audioEligible))
  assert.equal(result.stats.excluded, 1)
  assert.deepEqual(result.stats.excludedIdentities, [recordingIdentity(skip)])
  assert.ok(result.tracks.every(track => track.catalogRanks['deezer-genre:jazz'] > 1))
  assert.equal(calls.filter(({ url }) => url.pathname === '/playlist/801/tracks').length, 2)
})

test('explicit terms precede inferred profile and nested parent genre does not consume a second slot', () => {
  assert.deepEqual(discoveryGenreTerms([{ genre: 'ambient', score: 0.9 }, { genre: 'piano', score: 0.8 }], 'techno'), ['techno', 'ambient'])
  assert.deepEqual(discoveryGenreTerms(null, 'deep house'), ['deep house'])
})

test('pool budget clamps to 400 and preserves artist diversity without downloading audio', async () => {
  const { providers, calls } = harness(url => {
    if (url.pathname === '/artist/1/related') return json({ data: Array.from({ length: 12 }, (_, i) => ({ id: i + 2 })) })
    if (/^\/artist\/\d+\/top$/.test(url.pathname)) {
      const artist = Number(url.pathname.split('/')[2]), count = Number(url.searchParams.get('limit'))
      return json({ data: Array.from({ length: count }, (_, i) => song(artist * 1000 + i, undefined, artist)) })
    }
  })
  const result = await providers.search({ seed, limit: 99999 })
  assert.equal(result.tracks.length, 400)
  assert.equal(result.stats.selectedAudioEligible, 400)
  assert.equal(new Set(result.tracks.map(track => track.artist)).size, 12)
  assert.ok(calls.every(({ url }) => url.hostname === 'api.deezer.com'))
  assert.ok(result.stats.requests <= 240)
  assert.ok(calls.every(({ url }) => Number(url.searchParams.get('limit')) <= 100))
})

test('genre source failure leaves related results and reports a warning; in-flight cancellation rejects', async () => {
  const { providers } = harness(url => url.pathname === '/search/playlist' ? json({}, 503) : undefined)
  const partial = await providers.search({ seed, query: 'jazz', limit: 4 })
  assert.equal(partial.tracks.length, 4)
  assert.ok(partial.warnings.some(warning => warning.includes('HTTP 503')))
  const controller = new AbortController()
  const cancelled = harness(url => {
    if (url.pathname === '/search/playlist') { controller.abort(new Error('user-cancelled')); throw controller.signal.reason }
  })
  await assert.rejects(cancelled.providers.search({ seed, query: 'jazz', signal: controller.signal }), /user-cancelled/)
})

test('ListenBrainz candidates resolve exact ISRC recordings, merge provenance, and never replace the seed audio', async () => {
  const mbid = 'e97f805a-ab48-4c52-855e-07049142113d', artistMbid = '8f6bd1e4-fbe1-4f50-aa9b-94c450ec0f11'
  const match = { ...song(400, 'Strangers', 4, 'Portishead'), isrc: 'GBAQT9400061' }
  const listenbrainz = { enabled: true, status: () => ({ enabled: true }), search: async () => ({ warnings: [], tracks: [{
    title: match.title, artist: match.artist.name, duration: match.duration, recordingMbid: mbid,
    isrc: match.isrc, isrcs: [match.isrc], artistMbids: [artistMbid],
    candidateSources: ['listenbrainz-artist'], catalogRanks: { 'listenbrainz-artist': 3 },
  }] }) }
  const { providers, calls } = harness(url => {
    if (url.pathname === '/track/isrc:GBAQT9400061') return json(match)
    if (url.pathname === '/artist/2/top') return json({ data: [match] })
  }, { listenbrainz })
  const result = await providers.search({ seed, limit: 4 })
  const track = result.tracks.find(track => track.providerTrackId === '400')
  assert.equal(track.recordingMbid, mbid)
  assert.equal(track.isrc, match.isrc)
  assert.deepEqual(track.artistMbids, [artistMbid])
  assert.deepEqual(track.candidateSources.sort(), ['deezer-related', 'listenbrainz-artist'])
  assert.equal(track.catalogRanks['listenbrainz-artist'], 3)
  assert.ok(calls.some(({ url }) => url.pathname === '/track/isrc:GBAQT9400061'))
  assert.ok(result.providers.includes('ListenBrainz'))
  assert.ok(result.tracks.every(track => track.title !== seed.title))
})

test('ListenBrainz wrong recording match is reported, while independent sources remain available', async () => {
  const listenbrainz = { enabled: true, status: () => ({ enabled: true }), search: async () => ({ warnings: [], tracks: [{
    title: 'Strangers', artist: 'Portishead', duration: 200,
    candidateSources: ['listenbrainz-tag:trip hop'], catalogRanks: { 'listenbrainz-tag:trip hop': 1 },
  }] }) }
  const { providers } = harness(url => {
    if (url.pathname === '/search' && url.searchParams.get('q').includes('Portishead'))
      return json({ data: [song(900, 'Strangers (Live)', 4, 'Portishead')] })
  }, { listenbrainz })
  const result = await providers.search({ seed, limit: 4 })
  assert.equal(result.tracks.length, 4)
  assert.ok(result.tracks.every(track => track.providerTrackId !== '900'))
  assert.ok(result.warnings.some(warning => warning.includes('не удалось точно сопоставить')))
})

test('unknown explicit subgenre keeps first quota ahead of inferred genres and ordinary title search', async () => {
  const { providers, calls } = harness(url => {
    if (url.pathname === '/artist/1/related') return json({ data: [] })
    if (url.pathname === '/search/playlist') {
      const genre = url.searchParams.get('q')
      return json({ data: [{ id: genre === 'shoegaze' ? 801 : 802, title: `${genre} selection` }] })
    }
    if (url.pathname === '/playlist/801/tracks') return json({ data: [song(5001, 'Shoegaze result', 5)] })
    if (url.pathname === '/playlist/802/tracks') return json({ data: [song(6001, 'Ambient result', 6)] })
  })
  const result = await providers.search({ seed, query: 'other arbitrary text', explicitGenre: 'Shoegaze',
    profile: [{ genre: 'ambient', score: 0.9 }, { genre: 'piano', score: 0.8 }], limit: 2 })
  assert.equal(result.tracks[0].title, 'Shoegaze result')
  assert.deepEqual(calls.filter(({ url }) => url.pathname === '/search/playlist').map(({ url }) => url.searchParams.get('q')).sort(), ['ambient', 'shoegaze'])
  assert.ok(!calls.some(({ url }) => url.pathname === '/search' && url.searchParams.get('q') === 'other arbitrary text'))
})

test('deep search bounds total resolve requests and shared concurrency across Last.fm and ListenBrainz', async () => {
  let active = 0, peak = 0
  const listenbrainz = { enabled: true, status: () => ({ enabled: true }), search: async () => ({ warnings: [],
    tracks: Array.from({ length: 72 }, (_, i) => ({ title: `LB track ${i}`, artist: `LB artist ${i}`,
      candidateSources: ['listenbrainz-artist'], catalogRanks: { 'listenbrainz-artist': i + 1 } })) }) }
  const { providers, calls } = harness(async url => {
    active++; peak = Math.max(peak, active)
    await new Promise(resolve => setImmediate(resolve))
    active--
    if (url.hostname === 'ws.audioscrobbler.com') {
      if (url.searchParams.get('method') === 'track.getSimilar') return json({ similartracks: {
        track: Array.from({ length: 500 }, (_, i) => ({ name: `Lastfm track ${i}`, artist: { name: `Lastfm artist ${i}` }, match: 1 })) } })
      return json({ similarartists: { artist: [] } })
    }
    if (url.pathname === '/artist/1/related') return json({ data: [] })
    if (url.pathname === '/search' && !url.searchParams.get('q').includes(seed.artist)) return json({ data: [] })
  }, { listenbrainz, lastfmApiKey: 'server-only-key' })
  const result = await providers.search({ seed, limit: 400 })
  assert.equal(result.stats.requests, 240)
  assert.equal(calls.length, 240)
  assert.ok(peak <= 3, `Observed ${peak} concurrent requests`)
  assert.ok(result.warnings.some(warning => warning.includes('лимит запросов')))
})
