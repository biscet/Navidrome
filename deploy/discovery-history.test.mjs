import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createDiscoveryHistory } from './discovery-history.mjs'
const track = { id:'1'.repeat(32), artist:'Artist',title:'Song' }

test('feedback persists by owner and recording identity, including alternate catalog IDs and undo', async () => {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'discovery-history-'))
  try {
    const h=createDiscoveryHistory(dir)
    await h.markSeen('alice',[track]); await h.feedback('alice',track.id,'like')
    const alternate={...track,id:'2'.repeat(32)}
    await h.markSeen('alice',[alternate]); assert.equal((await h.list('alice')).at(-1).rating,'like')
    await h.feedback('alice',alternate.id,'known')
    assert.ok((await h.list('alice')).every(t=>t.rating==='known'))
    assert.equal((await createDiscoveryHistory(dir).list('alice')).length,2)
    await assert.rejects(h.feedback('bob',track.id,'like'),{status:404})
    assert.deepEqual(await h.list('bob'),[])
    await h.feedback('alice',track.id,null)
    assert.ok((await createDiscoveryHistory(dir).list('alice')).every(t=>t.rating===null))
    const [file]=await fs.readdir(path.join(dir,'users'))
    assert.equal((await fs.stat(path.join(dir,'users',file))).mode & 0o777,0o600)
  } finally { await fs.rm(dir,{recursive:true,force:true}) }
})

test('failed atomic writes do not commit seen or feedback changes in memory', async t => {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'discovery-history-'))
  try {
    const h=createDiscoveryHistory(dir); await h.markSeen('alice',[track])
    const before=await h.list('alice')
    const write=t.mock.method(fs,'writeFile',async()=>{throw Object.assign(new Error('full'),{code:'ENOSPC'})})
    await assert.rejects(h.feedback('alice',track.id,'dislike'),{code:'ENOSPC'})
    assert.deepEqual(await h.list('alice'),before)
    await assert.rejects(h.markSeen('alice',[{...track,id:'3'.repeat(32)}]),{code:'ENOSPC'})
    assert.deepEqual(await h.list('alice'),before)
    write.mock.restore()
    assert.deepEqual(await createDiscoveryHistory(dir).list('alice'),before)
  } finally { await fs.rm(dir,{recursive:true,force:true}) }
})

test('likes freeze their discovery and catalog snapshots across new searches, alternate IDs and restarts', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'discovery-history-'))
  let now = 1000
  t.mock.method(Date, 'now', () => now)
  try {
    const h = createDiscoveryHistory(dir)
    const context = { foundAt: 100, input: { mode: 'text', model: 'clap', depth: 'deep', text: 'warm piano',
      preferences: { mood: 'warm', instrument: 'piano', token: 'preference-secret' },
      options: { excludeKnown: true, diversity: 'explore', authorization: 'option-secret' }, libraryIds: ['library-one'],
      subsonic: { t: 'subsonic-secret' }, authorization: 'header-secret' }, reference: null, embeddings: 'context-secret' }
    const original = { ...track, album: 'Original album', artwork: 'https://catalog.test/cover.jpg', url: 'https://catalog.test/track',
      spotifyUrl: 'https://open.spotify.com/track/1', audioUrl: 'https://preview.test/song.mp3', source: 'Deezer', audioEligible: true,
      embeddings: { values: 'embedding-secret' }, headers: { Authorization: 'catalog-secret' } }
    await h.markSeen('alice', [original], { discovery: context, catalog: new Map([[track.id, original]]) })
    await h.feedback('alice', track.id, 'like')
    const liked = (await h.likes('alice'))[0]
    now = 2000
    await h.markSeen('alice', [{ ...original, album: 'Replacement album', id: '2'.repeat(32) }], {
      discovery: { foundAt: 200, input: { mode: 'text', model: 'mert', text: 'different' } },
    })
    await h.feedback('alice', track.id, 'like')
    const listed = await createDiscoveryHistory(dir).likes('alice')
    assert.equal(listed.length, 1)
    assert.deepEqual(listed[0].track, liked.track)
    assert.deepEqual(listed[0].discovery, liked.discovery)
    assert.equal(listed[0].ratedAt, 1000, 'an identical repeated like is idempotent')
    assert.equal(listed[0].discovery.input.text, 'warm piano')
    assert.equal(listed[0].track.album, 'Original album')
    assert.equal(listed[0].track.audioUrl, undefined)
    assert.equal(listed[0].playback.audioUrl, original.audioUrl)
    const files = await fs.readdir(path.join(dir, 'users'))
    const persisted = await fs.readFile(path.join(dir, 'users', files[0]), 'utf8')
    assert.ok(!persisted.includes('-secret'))
    assert.ok(!persisted.includes('embeddings'))
    context.input.text = 'mutated caller'
    listed[0].track.title = 'mutated reader'
    assert.equal((await h.likes('alice'))[0].discovery.input.text, 'warm piano')
    assert.equal((await h.likes('alice'))[0].track.title, 'Song')
  } finally { await fs.rm(dir, { recursive: true, force: true }) }
})

test('late or repeated delivery does not replace provenance, and undo permits a new discovery to be liked', async () => {
  const h = createDiscoveryHistory('')
  const context = (foundAt, text) => ({ foundAt, input: { mode: 'text', model: 'clap', text } })
  await h.markSeen('alice', [track], { discovery: context(200, 'newer search') })
  await h.markSeen('alice', [{ ...track, album: 'late metadata' }], { discovery: context(100, 'late search') })
  await h.markSeen('alice', [{ ...track, album: 'duplicate metadata' }], { discovery: context(200, 'duplicate poll') })
  await h.feedback('alice', track.id, 'like')
  assert.equal((await h.likes('alice'))[0].discovery.input.text, 'newer search')
  assert.equal((await h.likes('alice'))[0].track.album, undefined)
  await h.feedback('alice', track.id, null)
  assert.deepEqual(await h.likes('alice'), [])
  await h.markSeen('alice', [track], { discovery: context(300, 'after undo') })
  await h.feedback('alice', track.id, 'like')
  assert.equal((await h.likes('alice'))[0].discovery.input.text, 'after undo')
})

test('legacy likes are newest first and deduplicated, and seen-record trimming never evicts them', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'discovery-history-'))
  try {
    const records = [
      { ...track, identity: 'artist:song', rating: 'like', ratedAt: 10 },
      { ...track, id: '2'.repeat(32), identity: 'artist:song', rating: 'like', ratedAt: 20 },
      { ...track, id: '3'.repeat(32), title: 'Newest', identity: 'artist:newest', rating: 'like', ratedAt: 30 },
      ...Array.from({ length: 5002 }, (_, i) => ({ id: String(i + 10).padStart(32, '0'), identity: `seen:${i}`, title: `Seen ${i}`, artist: 'Seen', rating: null })),
    ]
    const usersDir = path.join(dir, 'users')
    await fs.mkdir(usersDir)
    await fs.writeFile(path.join(usersDir, createHash('sha256').update('alice').digest('hex') + '.json'), JSON.stringify({ version: 1, records }))
    const h = createDiscoveryHistory(dir)
    assert.deepEqual((await h.likes('alice')).map(t => t.ratedAt), [30, 20])
    assert.ok((await h.likes('alice')).every(t => !t.discovery))
    await h.markSeen('alice', [{ id: 'f'.repeat(32), title: 'New seen', artist: 'New seen' }])
    const reloaded = createDiscoveryHistory(dir)
    assert.equal((await reloaded.list('alice')).length, 5003)
    assert.equal((await reloaded.likes('alice')).length, 2)
    assert.deepEqual(await reloaded.likes('bob'), [])
    await reloaded.feedback('alice', '2'.repeat(32), null)
    assert.equal((await createDiscoveryHistory(dir).likes('alice')).length, 1)
  } finally { await fs.rm(dir, { recursive: true, force: true }) }
})
