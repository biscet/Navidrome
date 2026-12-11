import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { identity } from './discovery-ranking.mjs'

const string = (value, limit = 300) => typeof value === 'string' ? value.slice(0, limit) : undefined
const pick = (value, keys, limit) => Object.fromEntries(keys.flatMap(key => {
  const selected = string(value?.[key], limit)
  return selected === undefined ? [] : [[key, selected]]
}))

// Persist a small catalog snapshot, never an embedding or arbitrary provider data.
export function discoveryTrackSnapshot(track = {}) {
  const result = pick(track, ['id', 'title', 'artist', 'album', 'provider', 'providerTrackId', 'source', 'audioPolicy', 'matchType', 'scoreType', 'discoveredBy', 'license', 'isrc', 'recordingMbid'])
  Object.assign(result, pick(track, ['url', 'sourceUrl', 'artwork', 'coverUrl', 'licenseUrl', 'spotifyUrl', 'spotifyUri'], 2048))
  for (const key of ['duration', 'previewSeconds', 'score', 'catalogScore']) if (Number.isFinite(track[key])) result[key] = track[key]
  if (typeof track.audioEligible === 'boolean') result.audioEligible = track.audioEligible
  for (const key of ['artistMbids', 'isrcs']) if (Array.isArray(track[key])) result[key] = track[key].filter(value => typeof value === 'string').slice(0, 8).map(value => value.slice(0, 100))
  return result
}

export function discoveryContextSnapshot(context) {
  if (!context || !Number.isFinite(context.foundAt) || !['text', 'track'].includes(context.input?.mode)) return null
  const input = pick(context.input, ['mode', 'model', 'depth', 'catalogQuery', 'text'], 500)
  input.preferences = pick(context.input.preferences, ['genre', 'mood', 'tempo', 'instrument', 'vocals'])
  input.options = pick(context.input.options, ['diversity'])
  for (const key of ['excludeKnown', 'excludeSeen']) if (typeof context.input.options?.[key] === 'boolean') input.options[key] = context.input.options[key]
  if (Array.isArray(context.input.libraryIds)) input.libraryIds = context.input.libraryIds.filter(id => typeof id === 'string' && /^[\w-]{1,80}$/.test(id)).slice(0, 50)
  const fragment = context.input.fragment
  if (input.mode === 'track' && fragment && Number.isFinite(fragment.startSeconds) && Number.isFinite(fragment.endSeconds) &&
      fragment.startSeconds >= 0 && fragment.endSeconds > fragment.startSeconds)
    input.fragment = { startSeconds: fragment.startSeconds, endSeconds: fragment.endSeconds }
  let reference = null
  if (input.mode === 'track' && context.reference && typeof context.reference.id === 'string') {
    reference = pick(context.reference, ['id', 'title', 'artist', 'album', 'albumId'])
    if (Number.isFinite(context.reference.duration)) reference.duration = context.reference.duration
  }
  return { foundAt: context.foundAt, input, reference }
}

function snapshot(track, playback) {
  return {
    track: discoveryTrackSnapshot(track),
    ...(playback ? { playback: { ...discoveryTrackSnapshot(playback), ...pick(playback, ['audioUrl'], 4096) } } : {}),
  }
}

function trimSeen(records) {
  let remaining = [...records.values()].filter(record => record.rating !== 'like').length - 5000
  for (const [id, record] of records) if (remaining > 0 && record.rating !== 'like') { records.delete(id); remaining-- }
  return records
}

export function createDiscoveryHistory(cacheDir) {
  const users = new Map()
  let tail = Promise.resolve()
  const filename = owner => path.join(cacheDir, 'users', createHash('sha256').update(owner).digest('hex') + '.json')
  const serialized = action => { const task = tail.then(action); tail = task.catch(() => {}); return task }
  async function read(owner) {
    if (!users.has(owner)) {
      let records = []
      if (cacheDir) {
        try {
          const value = JSON.parse(await fs.readFile(filename(owner), 'utf8'))
          if (value.version === 1 && Array.isArray(value.records)) records = value.records.filter(t => /^[a-f0-9]{32}$/.test(t.id) && typeof t.identity === 'string')
        } catch (error) { if (error.code !== 'ENOENT') throw new Error('Не удалось прочитать историю Discovery.') }
      }
      users.set(owner, trimSeen(new Map(records.map(t => [t.id, t]))))
      if (users.size > 100) users.delete(users.keys().next().value)
    }
    return users.get(owner)
  }
  async function save(owner, records) {
    trimSeen(records)
    if (!cacheDir) return
    const file = filename(owner), temporary = `${file}.${randomUUID()}.tmp`
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
    try {
      await fs.writeFile(temporary, JSON.stringify({ version: 1, records: [...records.values()] }), { mode: 0o600 })
      await fs.rename(temporary, file)
    } finally { await fs.rm(temporary, { force: true }).catch(() => {}) }
  }
  return {
    list: owner => serialized(async () => structuredClone([...(await read(owner)).values()])),
    likes: (owner, resolveTrack = () => undefined) => serialized(async () => {
      const records = new Map(await read(owner))
      let changed = false
      for (const [id, record] of records) if (record.rating === 'like' && !record.track) {
        const track = resolveTrack(record)
        if (track) {
          records.set(id, { ...record, ...snapshot(track, track), discovery: null })
          changed = true
        }
      }
      if (changed) { await save(owner, records); users.set(owner, records) }
      const unique = new Map()
      for (const record of [...records.values()].filter(t => t.rating === 'like').sort((a, b) => (b.ratedAt || 0) - (a.ratedAt || 0))) {
        if (!unique.has(record.identity)) unique.set(record.identity, record)
      }
      return structuredClone([...unique.values()])
    }),
    markSeen: (owner, tracks, { discovery = null, catalog = new Map() } = {}) => serialized(async () => {
      const records = new Map(await read(owner))
      const context = discoveryContextSnapshot(discovery)
      for (const t of tracks) {
        const key = identity(t)
        const existing = [...records.values()].filter(record => record.identity === key).sort((a, b) => (b.ratedAt || 0) - (a.ratedAt || 0))[0] || records.get(t.id)
        const preserve = existing?.rating === 'like' || (context && existing?.discovery?.foundAt >= context.foundAt)
        const saved = preserve && existing?.track ? { track: existing.track, playback: existing.playback } : snapshot(t, catalog.get(t.id))
        records.delete(t.id)
        records.set(t.id, { ...existing, ...saved, id: t.id, identity: key, artist: t.artist, title: t.title,
          discovery: preserve ? existing?.discovery || null : context,
          seenAt: Date.now(), rating: existing?.rating || null })
      }
      await save(owner, records)
      users.set(owner, records)
    }),
    feedback: (owner, trackId, rating, shown) => serialized(async () => {
      const records = new Map(await read(owner)), record = records.get(trackId)
      if (!record) throw Object.assign(new Error('Эта запись не была показана вам в Discovery.'), { status: 404 })
      if (record.rating === rating) return { ok: true, rating }
      const ratedAt = Date.now()
      const selected = shown ? { ...snapshot(shown.track, shown.playback), discovery: discoveryContextSnapshot(shown.discovery) } : record
      for (const [id, candidate] of records) if (candidate.identity === record.identity)
        records.set(id, { ...candidate, ...(rating === 'like' ? { track: selected.track, playback: selected.playback, discovery: selected.discovery || null } : {}), rating, ratedAt })
      await save(owner, records)
      users.set(owner, records)
      return { ok: true, rating }
    }),
  }
}
