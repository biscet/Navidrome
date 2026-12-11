import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createDiscoveryProviders } from './discovery-providers.mjs'
import { createSpotifyCatalog } from './discovery-spotify.mjs'
import { createSpotifyPlayback } from './spotify-playback.mjs'
import { SEARCH_DEPTHS, identity, cosine, windowSimilarity, rankRecordings, hasVocalAssessment, matchesInstrumentalFilter } from './discovery-ranking.mjs'
import { createDiscoveryHistory, discoveryTrackSnapshot, discoveryContextSnapshot } from './discovery-history.mjs'
export { cosine } from './discovery-ranking.mjs'

const API = '/api/discovery'
const MAX_AUDIO = 32 * 1024 * 1024
const MAX_INDEX = 1200
const PREVIEW_SECONDS = 30
export const FRAGMENT_LIMITS = Object.freeze({ minSeconds: 1, maxSeconds: 120, sourceSeconds: 1800 })
const AUDIO_FORMATS = 'wav,mp3,flac,ogg,aac,mov,matroska,webm,aiff,ape,wv,asf'
const text = (value) =>
  (Array.isArray(value) ? value.join(', ') : String(value || '')).slice(0, 300)
const hash = (value) => createHash('sha256').update(value).digest('hex')
const failure = (status, message) =>
  Object.assign(new Error(message), { status })
const json = (res, status, value) => {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(JSON.stringify(value))
}
const embeddingVersion = e => `${e.modelId}@${e.revision}:${e.embeddingVersion}`
function validateEmbedding(e, model, audio) {
  cosine(e.embedding, e.embedding)
  if (e.model !== model || !e.modelId || !e.revision || !e.embeddingVersion ||
      e.dimension !== e.embedding.length || (audio && (e.audioSha256 !== hash(audio) ||
        !e.analysis?.segments?.length || !Number.isFinite(e.analysis.sourceDurationSeconds) ||
        !Number.isFinite(e.analysis.analyzedDurationSeconds) || e.analysis.analyzedDurationSeconds <= 0)))
    throw failure(502, 'Модель не подтвердила эмбеддинг выбранного аудио.')
}
export async function boundedBytes(response, limit, truncate = false) {
  if (!response.ok)
    throw failure(502, `Источник аудио недоступен (HTTP ${response.status}).`)
  const reader = response.body.getReader(),
    parts = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      if (size + value.length > limit) {
        if (!truncate) throw failure(413, 'Ответ источника слишком большой.')
        parts.push(value.subarray(0, limit - size))
        size = limit
        break
      }
      parts.push(value)
      size += value.length
      if (truncate && size === limit) break
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  return Buffer.concat(parts, size)
}
export function validateFragment(fragment, duration) {
  if (!fragment || typeof fragment !== 'object' || Array.isArray(fragment) ||
      Object.keys(fragment).some(key => !['startSeconds', 'endSeconds'].includes(key)) ||
      !Number.isFinite(fragment.startSeconds) || !Number.isFinite(fragment.endSeconds) ||
      fragment.startSeconds < 0 || fragment.endSeconds > FRAGMENT_LIMITS.sourceSeconds ||
      fragment.endSeconds - fragment.startSeconds < FRAGMENT_LIMITS.minSeconds - 1e-6 ||
      fragment.endSeconds - fragment.startSeconds > FRAGMENT_LIMITS.maxSeconds + 1e-6)
    throw failure(400, 'Выберите фрагмент длительностью от 1 до 120 секунд.')
  if (duration !== undefined && (!Number.isFinite(duration) || duration <= 0 || fragment.endSeconds > duration))
    throw failure(400, 'Фрагмент выходит за границы выбранного трека.')
  return { startSeconds: fragment.startSeconds, endSeconds: fragment.endSeconds }
}

function decodeReferencePcm(bytes, { sampleRate, fragment, signal }) {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const seconds = fragment ? fragment.endSeconds - fragment.startSeconds : FRAGMENT_LIMITS.sourceSeconds
    const limit = Math.ceil(seconds * sampleRate) * 2
    const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-protocol_whitelist', 'pipe',
      '-format_whitelist', AUDIO_FORMATS, '-threads', '1', '-i', 'pipe:0',
      ...(fragment ? ['-ss', String(fragment.startSeconds), '-t', String(seconds)] : []),
      '-map', '0:a:0', '-vn', '-sn', '-dn', '-ac', '1', '-ar', String(sampleRate), '-f', 's16le', 'pipe:1']
    const proc = spawn(process.env.DISCOVERY_FFMPEG || 'ffmpeg', args, { stdio: ['pipe', 'pipe', 'pipe'] })
    const parts = []
    let size = 0, settled = false
    const finish = (error, result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      error ? reject(error) : resolve(result)
    }
    const stop = error => { proc.kill('SIGKILL'); finish(error) }
    const abort = () => stop(failure(499, 'Подготовка аудио отменена.'))
    const timer = setTimeout(() => stop(failure(504, 'Не удалось подготовить выбранное аудио вовремя.')), 60000)
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
    proc.on('error', () => finish(failure(503, 'FFmpeg для анализа фрагмента не установлен.')))
    proc.stdout.on('data', chunk => {
      if (settled) return
      size += chunk.length
      if (size > limit + (fragment ? 4 : 0)) stop(failure(413, 'Трек превышает предел 30 минут для редактора фрагмента.'))
      else parts.push(chunk)
    })
    proc.stderr.resume()
    proc.stdin.on('error', () => {})
    proc.on('close', code => {
      if (code !== 0 || !size || size % 2) return finish(failure(422, 'Аудиофайл не удалось декодировать.'))
      // Never silently search a shortened interval when metadata exceeds the real file.
      if (fragment && size < limit - Math.ceil(sampleRate * 0.002) * 2)
        return finish(failure(400, 'Фрагмент выходит за границы аудиофайла. Обновите звуковую волну.'))
      finish(null, Buffer.concat(parts, size))
    })
    proc.stdin.end(bytes)
  })
}

export async function makeFragment(bytes, fragment, signal) {
  validateFragment(fragment)
  const sampleRate = 32000
  const pcm = await decodeReferencePcm(bytes, { sampleRate, fragment, signal })
  const header = Buffer.alloc(44)
  header.write('RIFF', 0); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22)
  header.writeUInt32LE(sampleRate, 24); header.writeUInt32LE(sampleRate * 2, 28)
  header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

export async function makeWaveform(bytes, signal, metadataDuration) {
  const sampleRate = 12000
  const pcm = await decodeReferencePcm(bytes, { sampleRate, signal })
  // A transcoded MP3 may contain a few padding samples beyond Navidrome's duration.
  // Use the common playable range so selecting the waveform's end also passes search validation.
  const samples = Math.min(pcm.length / 2, Number.isFinite(metadataDuration) && metadataDuration > 0
    ? Math.floor(metadataDuration * sampleRate) : pcm.length / 2)
  const count = Math.min(1536, samples), peaks = []
  for (let index = 0; index < count; index++) {
    let peak = 0
    for (let sample = Math.floor(index * samples / count); sample < Math.floor((index + 1) * samples / count); sample++)
      peak = Math.max(peak, Math.abs(pcm.readInt16LE(sample * 2)) / 32768)
    peaks.push(Math.round(peak * 10000) / 10000)
  }
  return { duration: samples / sampleRate, peaks }
}

const validSubsonic = credentials => !['u', 't', 's'].some(key =>
  typeof credentials?.[key] !== 'string' || !credentials[key] || credentials[key].length > 150)

async function readJson(req) {
  if (!req.headers['content-type']?.startsWith('application/json')) throw failure(415, 'Ожидается JSON.')
  let size = 0
  const parts = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > 8192) throw failure(413, 'Слишком длинный запрос.')
    parts.push(chunk)
  }
  let input
  try { input = JSON.parse(Buffer.concat(parts).toString()) } catch { throw failure(400, 'Некорректный запрос.') }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw failure(400, 'Некорректный запрос.')
  return input
}

export function makePreview(bytes, signal) {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      process.env.DISCOVERY_FFMPEG || 'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-nostdin',
        '-protocol_whitelist',
        'pipe',
        '-i',
        'pipe:0',
        '-t',
        String(PREVIEW_SECONDS),
        '-vn',
        '-ac',
        '2',
        '-ar',
        '44100',
        '-codec:a',
        'libmp3lame',
        '-b:a',
        '128k',
        '-f',
        'mp3',
        'pipe:1',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    )
    const parts = []
    let size = 0
    let settled = false
    const finish = (error, result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      error ? reject(error) : resolve(result)
    }
    const abort = () => {
      proc.kill('SIGKILL')
      finish(failure(499, 'Поиск отменён.'))
    }
    const timer = setTimeout(() => {
      proc.kill('SIGKILL')
      finish(failure(504, 'Не удалось подготовить превью вовремя.'))
    }, 30000)
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
    proc.on('error', () =>
      finish(failure(503, 'FFmpeg для превью не установлен.')),
    )
    proc.stdout.on('data', (c) => {
      size += c.length
      if (size > 1024 * 1024) abort()
      else parts.push(c)
    })
    proc.stderr.resume()
    proc.stdin.on('error', () => {})
    proc.on('close', (code) =>
      code === 0 && size > 1000
        ? finish(null, Buffer.concat(parts))
        : finish(failure(502, 'Аудиофайл не удалось декодировать.')),
    )
    proc.stdin.end(bytes)
  })
}

export function createDiscovery({
  upstream,
  fetchImpl = fetch,
  workerUrl = process.env.DISCOVERY_WORKER_URL || 'http://127.0.0.1:9471',
  token = process.env.DISCOVERY_WORKER_TOKEN || '',
  cacheDir = process.env.DISCOVERY_CACHE || '',
  previewEncoder = makePreview,
  fragmentEncoder = makeFragment,
  waveformEncoder = makeWaveform,
  candidateLimit = 48,
  providers = createDiscoveryProviders({ fetchImpl }),
  spotify = createSpotifyCatalog({ fetchImpl }),
  spotifyPlayback = createSpotifyPlayback({ fetchImpl, cacheDir }),
  profileEnabled = true,
} = {}) {
  const jobs = new Map(),
    index = new Map(),
    clips = new Map(),
    waveformRequests = new Set()
  let tail = Promise.resolve(),
    loaded = false
  async function loadIndex() {
    if (loaded) return
    loaded = true
    if (!cacheDir) return
    try {
      const data = JSON.parse(
        await fs.readFile(path.join(cacheDir, 'index-v2.json'), 'utf8'),
      )
      if (data.version === 2 && Array.isArray(data.entries))
        for (const entry of data.entries.slice(-MAX_INDEX)) {
          if (providers.validateTrack(entry)) index.set(entry.id, entry)
        }
    } catch {
      /* A missing index starts empty. It never touches the library. */
    }
  }
  async function saveIndex() {
    if (!cacheDir) return
    await fs.mkdir(cacheDir, { recursive: true })
    const entries = [...index.values()].slice(-MAX_INDEX)
    await fs.writeFile(
      path.join(cacheDir, 'index-v2.tmp'),
      JSON.stringify({ version: 2, entries }),
    )
    await fs.rename(
      path.join(cacheDir, 'index-v2.tmp'),
      path.join(cacheDir, 'index-v2.json'),
    )
  }
  async function worker(endpoint, { body, binary, signal } = {}) {
    if (!token) throw failure(503, 'Сервис CLAP/MERT ещё не настроен.')
    for (let attempt = 0; attempt < 61; attempt++) {
      signal?.throwIfAborted()
      const r = await fetchImpl(new URL(endpoint, workerUrl), {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body === undefined
            ? {}
            : { 'Content-Type': binary ? 'audio/mpeg' : 'application/json' }),
        },
        body:
          body === undefined ? undefined : binary ? body : JSON.stringify(body),
        signal: signal
          ? AbortSignal.any([
              signal,
              AbortSignal.timeout(body === undefined ? 3500 : 900000),
            ])
          : AbortSignal.timeout(3500),
      })
      if (r.status === 429 && attempt < 60) {
        await r.body?.cancel()
        signal?.throwIfAborted()
        await new Promise((resolve, reject) => {
          const stop = () => {
            clearTimeout(timer)
            reject(failure(499, 'Поиск отменён.'))
          }
          const timer = setTimeout(() => {
            signal?.removeEventListener('abort', stop)
            resolve()
          }, 2000)
          signal?.addEventListener('abort', stop, { once: true })
        })
        continue
      }
      const data = JSON.parse((await boundedBytes(new Response(r.body, { headers: r.headers }), 2 * 1024 * 1024)).toString())
      if (!r.ok) throw failure(r.status, typeof data.error === 'string' ? data.error : data.error?.message || 'Модель недоступна.')
      if (data.error)
        throw failure(
          503,
          typeof data.error === 'string'
            ? data.error
            : data.error.message || 'Модель недоступна.',
        )
      return data
    }
  }
  async function clip(track, signal) {
    if (!track.audioEligible) throw failure(404, 'У этой записи нет доступного аудиопревью.')
    if (clips.get(track.id)?.audioUrl === track.audioUrl) return clips.get(track.id).bytes
    const preview = await previewEncoder(await providers.fetchAudio(track, signal), signal)
    clips.set(track.id, { audioUrl: track.audioUrl, bytes: preview })
    if (clips.size > 80) clips.delete(clips.keys().next().value)
    return preview
  }
  const history = createDiscoveryHistory(cacheDir)
  const validTrack = track => !!track && providers.validateTrack(track)
  function publicLike(record) {
    const track = discoveryTrackSnapshot(record.track || record)
    const indexed = index.get(track.id)
    const playback = validTrack(indexed) ? indexed : record.playback
    const playable = validTrack(playback) && playback.audioEligible
    return {
      ...track, feedback: 'like', ratedAt: record.ratedAt || null,
      discovery: discoveryContextSnapshot(record.discovery),
      ...(playable ? { previewUrl: `${API}/preview/${track.id}`, previewSeconds: PREVIEW_SECONDS } : {}),
    }
  }
  const libraryCache = new Map()
  const prototypeCache = new Map()
  async function referenceSong(referenceId, authorization, signal) {
    const response = await fetchImpl(new URL(`/api/song/${encodeURIComponent(referenceId)}`, upstream), {
      headers: { 'X-ND-Authorization': authorization }, signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) })
    const reference = JSON.parse((await boundedBytes(response, 128 * 1024)).toString())
    if (reference.id !== referenceId) throw failure(502, 'Navidrome вернул другой трек. Повторите выбор.')
    return reference
  }
  async function referenceAudio(referenceId, subsonic, signal) {
    const rest = new URLSearchParams({ v: '1.16.1', c: 'NavidromeStudioDiscovery', f: 'json', id: referenceId,
      u: subsonic.u, t: subsonic.t, s: subsonic.s, format: 'mp3', maxBitRate: '128' })
    const response = await fetchImpl(new URL('/rest/stream', upstream), { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: rest.toString(), signal: AbortSignal.any([signal, AbortSignal.timeout(180000)]) })
    if (response.status === 206 || !response.headers.get('content-type')?.startsWith('audio/')) {
      await response.body?.cancel(); throw failure(502, 'Не удалось полностью прочитать выбранный трек. Повторите вход в Navidrome.')
    }
    return boundedBytes(response, MAX_AUDIO)
  }
  async function soundProfile(audioEmbedding, signal) {
    const genres = ['ambient', 'downtempo', 'trip hop', 'house', 'techno', 'drum and bass', 'trance', 'electronic', 'jazz', 'classical', 'piano', 'rock', 'progressive rock', 'metal', 'progressive metal', 'pop', 'hip hop', 'R&B', 'soul', 'funk', 'folk', 'acoustic', 'reggae']
    const ranked = []
    for (const genre of genres) {
      signal.throwIfAborted()
      const prompt = `This is a ${genre} music track.`
      const key = `${embeddingVersion(audioEmbedding)}:${prompt}`
      let prototype = prototypeCache.get(key)
      if (!prototype) {
        prototype = await worker('/embed/text', { body: { text: prompt, model: audioEmbedding.model }, signal })
        validateEmbedding(prototype, audioEmbedding.model)
        if (embeddingVersion(prototype) !== embeddingVersion(audioEmbedding))
          throw failure(502, 'Версия CLAP изменилась во время анализа.')
        prototypeCache.set(key, prototype)
      }
      ranked.push({ genre, score: cosine(audioEmbedding.embedding, prototype.embedding) })
    }
    return ranked.sort((a, b) => b.score - a.score).slice(0, 3)
  }
  function publicJob(job) {
    return {
      id: job.id,
      state: job.state,
      stage: job.stage,
      processed: job.processed,
      total: job.total,
      results: job.results,
      error: job.error,
      warnings: job.warnings,
      model: job.model,
      catalogQuery: job.catalogQuery,
      corpusSize: job.corpusSize,
      reference: job.reference,
      input: job.input,
      profile: job.profile,
      providers: job.providers,
      requiredCredentials: job.requiredCredentials,
      depth: job.input.depth, stats: job.stats, query: job.query, timings: job.timings,
    }
  }
  async function libraryIdentities(owner, authorization, libraryIds, signal) {
    const cacheKey = `${owner}:${JSON.stringify([...libraryIds].sort())}`
    const existing = libraryCache.get(cacheKey)
    if (existing && Date.now() - existing.at < 60000) return existing.identities
    const known = new Set()
    for (let start = 0; start < 50000; start += 500) {
      signal.throwIfAborted()
      const url = new URL('/api/song', upstream)
      for (const [k, v] of Object.entries({ _start: start, _end: start + 500, _sort: 'id', _order: 'ASC' })) url.searchParams.set(k, v)
      for (const id of libraryIds) url.searchParams.append('library_id', id)
      const r = await fetchImpl(url, { headers: { 'X-ND-Authorization': authorization }, signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) })
      const songs = JSON.parse((await boundedBytes(r, 8 * 1024 * 1024)).toString())
      if (!Array.isArray(songs)) throw failure(502, 'Не удалось проверить знакомые песни в медиатеке.')
      for (const song of songs) known.add(identity(song))
      if (songs.length < 500) {
        libraryCache.set(cacheKey, { at: Date.now(), identities: known })
        if (libraryCache.size > 50) libraryCache.delete(libraryCache.keys().next().value)
        return known
      }
    }
    throw failure(422, 'Медиатека слишком велика для проверки знакомых песен. Выберите отдельную библиотеку или отключите этот фильтр.')
  }
  async function runJob(job, input, authHeader) {
    const signal = job.controller.signal, started = Date.now()
    const budget = input.depth ? SEARCH_DEPTHS[input.depth] : { candidates: candidateLimit, analyze: candidateLimit, results: 24 }
    const models = job.model === 'hybrid' ? ['clap', 'mert'] : [job.model]
    const options = input.options || {}, preferences = input.preferences || {}
    const instrumentalOnly = preferences.vocals === 'instrumental'
    const vocalModel = job.model === 'mert' || job.model === 'hybrid' ? 'clap' : job.model
    const analysisModels = instrumentalOnly ? [...new Set([...models, vocalModel])] : models
    job.stats = { candidateCount: 0, eligibleCount: 0, analyzedCount: 0, failedCount: 0, excludedKnown: 0, excludedSeen: 0, excludedVocals: 0, excludedUnassessed: 0, sourceCounts: {}, budget }
    job.timings = {}
    try {
      signal.throwIfAborted(); job.state = 'running'; job.stage = 'Подготавливаем поиск…'
      const health = await worker('/health', { signal })
      if (![2, 3].includes(health.version) || health.ready === false || health.decoderAvailable === false)
        throw failure(503, 'Сервис моделей ещё запускается.')
      for (const model of analysisModels) {
        if (health.models && (!health.models[model] || health.models[model].enabled === false || health.models[model].state === 'error'))
          throw failure(503, `Модель ${model} недоступна: ${health.models?.[model]?.error || 'проверьте установку модели'}`)
      }
      if (instrumentalOnly) job.warnings.push('Фильтр «Без слов» проверяет доступное аудио: показываем только записи с оценкой в пользу инструментального звучания. В полной записи может быть вокал.')
      const past = await history.list(job.owner)
      let known = new Set()
      if (options.excludeKnown) {
        job.stage = 'Проверяем знакомые песни в медиатеке…'
        known = await libraryIdentities(job.owner, authHeader, input.libraryIds || [], signal)
      }
      let reference, query = input.catalogQuery || preferences.genre || input.text || ''
      const referenceVectors = {}, fetchVector = async (audio, model) => {
        const result = await worker(`/embed/audio?model=${model}`, { body: audio, binary: true, signal })
        validateEmbedding(result, model, audio)
        return result
      }
      const inferenceStarted = Date.now()
      if (input.mode === 'text') {
        const model = models[0]
        referenceVectors[model] = await worker('/embed/text', { body: { text: input.text, model }, signal })
        validateEmbedding(referenceVectors[model], model)
        const result = referenceVectors[model]
        job.query = { originalText: result.originalText || input.text, normalizedText: result.normalizedText || input.text, tokenCount: result.tokenCount, translation: result.translation }
        if (profileEnabled && !input.catalogQuery && !preferences.genre) job.profile = await soundProfile(result, signal)
      } else {
        job.stage = 'Загружаем выбранный трек из медиатеки…'
        reference = await referenceSong(input.referenceId, authHeader, signal)
        if (input.libraryIds?.length && reference.libraryId && !input.libraryIds.includes(String(reference.libraryId)))
          throw failure(400, 'Выбранный трек находится в другой медиатеке.')
        if (input.fragment) validateFragment(input.fragment, reference.duration)
        job.discoveryReference = { id: reference.id, title: text(reference.title), artist: text(reference.artist),
          album: text(reference.album), ...(reference.albumId ? { albumId: String(reference.albumId) } : {}),
          ...(Number.isFinite(reference.duration) ? { duration: reference.duration } : {}) }
        let audio = await referenceAudio(input.referenceId, input.subsonic, signal)
        if (input.fragment) {
          job.stage = 'Подготавливаем выбранный фрагмент…'
          audio = await fragmentEncoder(audio, input.fragment, signal)
          signal.throwIfAborted()
        }
        for (const model of analysisModels) {
          job.stage = `Анализируем ${input.fragment ? 'фрагмент' : 'образец'} · ${model}…`
          referenceVectors[model] = await fetchVector(audio, model)
        }
        const primary = referenceVectors[models[0]]
        job.reference = { id: reference.id, title: text(reference.title), artist: text(reference.artist), audioSha256: primary.audioSha256,
          modelId: primary.modelId, dimension: primary.dimension, durationSeconds: primary.analysis.sourceDurationSeconds,
          analysis: primary.analysis, ...(input.fragment ? { fragment: { ...input.fragment }, sourceDurationSeconds: reference.duration } : {}),
          computedAt: new Date().toISOString(), embeddingVersion: primary.embeddingVersion, models }
        if (input.fragment || (profileEnabled && !input.catalogQuery && !preferences.genre)) {
          job.stage = 'Определяем музыкальное направление…'
          const clap = referenceVectors['music-clap'] || referenceVectors.clap || await fetchVector(audio, 'clap')
          job.profile = await soundProfile(clap, signal)
        }
        query = input.catalogQuery || preferences.genre ||
          (input.fragment ? job.profile?.map(p => p.genre).join(' ') :
            reference.genre || reference.genres?.map(g => g.name).filter(Boolean).join(' ') || job.profile?.map(p => p.genre).join(' ')) || ''
      }
      job.timings.referenceMs = Date.now() - inferenceStarted
      const versions = Object.fromEntries(analysisModels.map(model => [model, embeddingVersion(referenceVectors[model])]))
      job.catalogQuery = query; job.stage = 'Собираем записи из музыкальных каталогов…'
      const catalogStarted = Date.now()
      const previous = new Map(past.map(t => [t.identity, t]))
      const excludedKnown = new Set(options.excludeKnown ? known : [])
      const excludedSeen = new Set()
      for (const record of past) {
        if (record.rating === 'dislike' || (options.excludeKnown && record.rating === 'known')) excludedKnown.add(record.identity)
        else if (options.excludeSeen && record.seenAt && Date.now() - record.seenAt < 30 * 86400000) excludedSeen.add(record.identity)
      }
      const excludeIdentities = new Set([...excludedKnown, ...excludedSeen])
      if (reference) excludeIdentities.add(identity(reference))
      const found = await providers.search({ seed: input.fragment ? undefined : reference, query,
        explicitGenre: input.catalogQuery || preferences.genre || '', profile: job.profile, limit: budget.candidates, signal, excludeIdentities })
      job.timings.catalogMs = Date.now() - catalogStarted
      job.warnings.push(...(found.warnings || [])); job.providers = found.providers; job.requiredCredentials = found.requiredCredentials
      job.stats.sourceCounts = found.stats?.sourceCounts || {}
      const countedExclusions = new Set(found.stats?.excludedIdentities || [])
      job.stats.excludedKnown = [...countedExclusions].filter(key => excludedKnown.has(key)).length
      job.stats.excludedSeen = [...countedExclusions].filter(key => !excludedKnown.has(key) && excludedSeen.has(key)).length
      const seen = new Set()
      const tracks = (found.tracks || []).filter(t => providers.validateTrack(t)).slice(0, budget.candidates).filter(t => {
        const key = identity(t), record = previous.get(key)
        if (seen.has(key) || (reference && identity(reference) === key)) return false
        seen.add(key)
        if (record?.rating === 'dislike') { if (!countedExclusions.has(key)) job.stats.excludedKnown++; return false }
        if (options.excludeKnown && (known.has(key) || record?.rating === 'known')) { if (!countedExclusions.has(key)) job.stats.excludedKnown++; return false }
        if (options.excludeSeen && record?.seenAt && Date.now() - record.seenAt < 30 * 86400000) { if (!countedExclusions.has(key)) job.stats.excludedSeen++; return false }
        return true
      })
      job.stats.candidateCount = found.tracks?.length || 0; job.stats.eligibleCount = tracks.filter(t => t.audioEligible).length
      job.total = Math.min(job.stats.eligibleCount, budget.analyze)
      const ranked = [], analysisStarted = Date.now()
      for (const track of tracks) {
        signal.throwIfAborted()
        const { audioUrl, embeddings, segmentEmbeddings, ...visible } = track
        if (!track.audioEligible) {
          if (instrumentalOnly) job.stats.excludedUnassessed++
          else ranked.push({ ...visible, score: null, matchType: 'catalog', feedback: previous.get(identity(track))?.rating || null })
          continue
        }
        if (job.stats.analyzedCount >= budget.analyze) continue
        const current = index.get(track.id), resultVectors = {}, similarities = {}
        const normalizedUrl = value => { try { const url = new URL(value); return url.origin + url.pathname } catch { return value } }
        let previousVectors = normalizedUrl(current?.audioUrl) === normalizedUrl(track.audioUrl) ? { ...current?.embeddings } : {}
        let audio, acousticFeatures
        try {
          const needsRefresh = model => {
            const cached = previousVectors[model]
            return cached?.version !== versions[model] || !cached.cachedAt || Date.now() - cached.cachedAt > 7 * 86400000 ||
              (instrumentalOnly && (!cached.audioSha256 || (model === vocalModel && !hasVocalAssessment(cached.acousticFeatures, vocalModel))))
          }
          // Fetch before reusing any sibling model if one needs refreshing.
          // This also binds an auxiliary vocal assessment to the similarity audio.
          if (analysisModels.some(needsRefresh) || (instrumentalOnly && new Set(analysisModels.map(model => previousVectors[model]?.audioSha256)).size > 1)) {
            audio = await providers.fetchAudio(track, signal)
            const audioHash = createHash('sha256').update(audio).digest('hex')
            previousVectors = Object.fromEntries(Object.entries(previousVectors).filter(([, value]) => value.audioSha256 === audioHash))
            clips.delete(track.id)
          }
          for (const model of analysisModels) {
            let cached = previousVectors[model]
            if (needsRefresh(model)) {
              job.stage = `Сравниваем звучание · ${job.stats.analyzedCount + 1} из ${job.total}`
              audio ||= await providers.fetchAudio(track, signal)
              const vector = await fetchVector(audio, model)
              if (embeddingVersion(vector) !== versions[model]) throw failure(502, 'Версия модели изменилась во время поиска.')
              clips.delete(track.id)
              // A replaced preview invalidates every sibling model, even when
              // the provider kept its URL. Never associate old vectors with new audio.
              previousVectors = Object.fromEntries(Object.entries(previousVectors).filter(([, value]) => value.audioSha256 === vector.audioSha256))
              cached = { version: versions[model], values: vector.embedding, audioSha256: vector.audioSha256, analysis: vector.analysis,
                segmentEmbeddings: vector.segmentEmbeddings, acousticFeatures: vector.acousticFeatures, cachedAt: Date.now() }
            }
            if (models.includes(model)) similarities[model] = input.depth ? windowSimilarity(referenceVectors[model], cached) : cosine(referenceVectors[model].embedding, cached.values)
            resultVectors[model] = cached
            if (!acousticFeatures?.vocals) acousticFeatures = cached.acousticFeatures || acousticFeatures
          }
          if (instrumentalOnly) acousticFeatures = { ...acousticFeatures, vocals: resultVectors[vocalModel].acousticFeatures?.vocals }
          index.set(track.id, { ...track, embeddings: { ...previousVectors, ...resultVectors } })
          if (index.size > MAX_INDEX) index.delete(index.keys().next().value)
          const result = { ...visible, score: cosine(referenceVectors[models[0]].embedding, resultVectors[models[0]].values), similarities,
            acousticFeatures, scoreType: job.model === 'hybrid' ? 'hybrid' : 'cosine', matchType: 'audio',
            previewUrl: `${API}/preview/${track.id}`, previewSeconds: PREVIEW_SECONDS, analysis: resultVectors[models[0]].analysis,
            feedback: previous.get(identity(track))?.rating || null }
          if (!instrumentalOnly || (hasVocalAssessment(acousticFeatures, vocalModel) && matchesInstrumentalFilter(result))) ranked.push(result)
          else if (hasVocalAssessment(acousticFeatures, vocalModel) && acousticFeatures.vocals.score > 0) job.stats.excludedVocals++
          else job.stats.excludedUnassessed++
          job.stats.analyzedCount++
        } catch (error) {
          if (signal.aborted) throw error
          job.stats.failedCount++
          if (instrumentalOnly) job.stats.excludedUnassessed++
          job.warnings.push(`Не удалось сравнить «${track.title}» по аудио: ${error.message}`)
        }
        job.processed = job.stats.analyzedCount
      }
      job.timings.analysisMs = Date.now() - analysisStarted
      signal.throwIfAborted(); await saveIndex(); signal.throwIfAborted()
      job.corpusSize = job.stats.analyzedCount
      job.results = rankRecordings(ranked, { model: job.model, preferences, diversity: options.diversity || 'balanced', limit: budget.results,
        feedback: past, vectors: new Map([...index.values()].map(t => [t.id, t.embeddings])) })
      if (!job.results.length) throw failure(502, instrumentalOnly ? 'По фильтру «Без слов» подходящих записей не найдено. Попробуйте глубокий поиск или отключите фильтр.' : options.excludeKnown || options.excludeSeen ? 'Новых подходящих записей пока нет. Попробуйте глубокий поиск или разрешите повторные показы.' : 'Для выбранного трека пока не найдены доступные записи. Попробуйте уточнить жанр.')
      if (spotify.enabled) {
        job.stage = 'Добавляем ссылки Spotify…'
        const enriched = await spotify.enrich(job.results, signal)
        signal.throwIfAborted(); job.results = enriched.tracks; job.warnings.push(...enriched.warnings)
      }
      const candidates = new Map(tracks.map(track => [track.id, track]))
      job.catalogTracks = new Map(job.results.map(track => [track.id, candidates.get(track.id)]))
      signal.throwIfAborted()
      job.warnings = [...new Set(job.warnings)].slice(0, 20)
      job.stage = `Готово · сравнили аудио ${job.corpusSize} треков`; job.state = 'done'
    } catch (error) {
      job.state = signal.aborted ? 'cancelled' : 'error'
      if (signal.aborted) job.results = []
      job.stage = signal.aborted ? 'Поиск отменён' : 'Поиск не завершён'
      if (!signal.aborted) job.error = error.status ? error.message : 'Сервис анализа недоступен. Проверьте подключение и повторите поиск.'
    } finally { job.finishedAt = Date.now(); job.timings.totalMs = Date.now() - started }
  }
  async function authenticate(req) {
    const authorization = req.headers['x-nd-authorization']
    if (
      typeof authorization !== 'string' ||
      !/^Bearer [A-Za-z0-9_.-]+$/.test(authorization)
    )
      throw failure(401, 'Войдите в Navidrome.')
    const response = await fetchImpl(
      new URL('/api/song?_start=0&_end=1', upstream),
      {
        headers: { 'X-ND-Authorization': authorization },
        signal: AbortSignal.timeout(10000),
      },
    )
    await response.body?.cancel()
    if (!response.ok)
      throw failure(
        response.status === 401 || response.status === 403
          ? response.status
          : 502,
        'Сессия Navidrome недоступна. Войдите снова.',
      )
    let owner
    try {
      owner = JSON.parse(
        Buffer.from(authorization.split('.')[1], 'base64url').toString(),
      ).uid
    } catch {
      /* Upstream remains the authority. */
    }
    if (typeof owner !== 'string' || !owner)
      throw failure(401, 'Сессия не содержит пользователя.')
    return { owner, authorization }
  }
  return async (req, res) => {
    const url = new URL(req.url, 'http://local')
    if (!(url.pathname === API || url.pathname.startsWith(API + '/')))
      return false
    try {
      // Spotify's top-level redirect has no Navidrome authorization header.
      // The exact callback validates its own browser-bound state and PKCE.
      if (url.pathname === API + '/spotify/callback')
        return await spotifyPlayback.handle(req, res)
      const { owner, authorization } = await authenticate(req)
      if (url.pathname === API + '/spotify' || url.pathname.startsWith(API + '/spotify/'))
        return await spotifyPlayback.handle(req, res, { owner, authorization })
      if (!['GET', 'POST', 'DELETE'].includes(req.method))
        throw failure(405, 'Метод не поддерживается.')
      const waveformMatch = url.pathname.match(/^\/api\/discovery\/reference\/([\w-]{1,80})\/waveform$/)
      if (waveformMatch && req.method === 'POST') {
        const input = await readJson(req)
        if (!validSubsonic(input.subsonic)) throw failure(400, 'Войдите в Navidrome, чтобы открыть звуковую волну.')
        if (waveformRequests.has(owner) || waveformRequests.size >= 3)
          throw failure(429, 'Звуковая волна уже загружается. Повторите чуть позже.')
        waveformRequests.add(owner)
        const controller = new AbortController()
        const abort = () => controller.abort()
        res.once('close', abort)
        if (res.destroyed) controller.abort()
        try {
          controller.signal.throwIfAborted()
          const song = await referenceSong(waveformMatch[1], authorization, controller.signal)
          if (song.duration > FRAGMENT_LIMITS.sourceSeconds) throw failure(413, 'Трек превышает предел 30 минут для редактора фрагмента.')
          const bytes = await referenceAudio(waveformMatch[1], input.subsonic, controller.signal)
          const waveform = await waveformEncoder(bytes, controller.signal, song.duration)
          controller.signal.throwIfAborted()
          json(res, 200, waveform)
        } finally {
          waveformRequests.delete(owner)
          res.removeListener('close', abort)
        }
        return true
      }
      await loadIndex()
      for (const [id, job] of jobs)
        if (job.finishedAt && Date.now() - job.finishedAt > 3600000)
          jobs.delete(id)
      if (url.pathname === API + '/likes' && req.method === 'GET') {
        const records = await history.likes(owner, record => {
          const track = index.get(record.id)
          return validTrack(track) ? track : undefined
        })
        json(res, 200, { tracks: records.map(publicLike) })
        return true
      }
      if (url.pathname === API + '/status' && req.method === 'GET') {
        let health
        try {
          health = await worker('/health')
          health.ready = health.ready !== false && [2, 3].includes(health.version) && health.decoderAvailable !== false
          if (health.models) for (const model of Object.values(health.models)) model.available = model.enabled !== false && model.state !== 'error'
        } catch {
          health = {
            ready: false,
            models: {},
            error: 'Сервис CLAP/MERT недоступен. Попробуйте обновить статус.',
          }
        }
        json(res, 200, {
          worker: health, depths: SEARCH_DEPTHS,
          catalog: { ...providers.status(), spotify: spotify.status() },
          indexed: {
            clap: [...index.values()].filter((t) => t.embeddings?.clap).length,
            mert: [...index.values()].filter((t) => t.embeddings?.mert).length,
          },
        })
        return true
      }
      if ([API + '/jobs', API + '/feedback'].includes(url.pathname) && req.method === 'POST') {
        const input = await readJson(req)
        if (url.pathname === API + '/feedback') {
          if (!/^[a-f0-9]{32}$/.test(input.trackId || '') || !['like', 'dislike', 'known', null].includes(input.rating)) throw failure(400, 'Некорректная оценка записи.')
          let shown
          if (input.jobId !== undefined) {
            if (typeof input.jobId !== 'string' || !/^[\w-]{1,80}$/.test(input.jobId)) throw failure(400, 'Некорректный поиск для оценки записи.')
            const job = jobs.get(input.jobId)
            const track = job?.owner === owner && job.state === 'done' && job.results.find(track => track.id === input.trackId)
            if (!track) throw failure(404, 'Запись не найдена в этом поиске.')
            shown = { track, playback: job.catalogTracks?.get(input.trackId),
              discovery: { foundAt: job.finishedAt, input: job.input, reference: job.discoveryReference || null } }
          }
          json(res, 200, await history.feedback(owner, input.trackId, input.rating, shown)); return true
        }
        if (
          !['text', 'track'].includes(input.mode) ||
          !['clap', 'mert', 'hybrid', 'music-clap', 'muq'].includes(input.model) ||
          (input.mode === 'text' && !['clap', 'music-clap', 'muq'].includes(input.model))
        )
          throw failure(400, 'CLAP ищет по описанию; MERT — по аудио.')
        if (
          input.mode === 'text' &&
          (typeof input.text !== 'string' ||
            !input.text.trim() ||
            input.text.length > 500)
        )
          throw failure(400, 'Введите описание звучания до 500 символов.')
        if (
          input.catalogQuery !== undefined &&
          (typeof input.catalogQuery !== 'string' ||
            input.catalogQuery.length > 100)
        )
          throw failure(400, 'Слишком длинное название жанра.')
        if (
          input.mode === 'track' &&
          (!/^[\w-]{1,80}$/.test(input.referenceId || '') ||
            !validSubsonic(input.subsonic))
        )
          throw failure(
            400,
            'Выберите трек из медиатеки и войдите в Navidrome.',
          )
        if (input.fragment !== undefined) {
          if (input.mode !== 'track') throw failure(400, 'Фрагмент доступен только при поиске по треку.')
          input.fragment = validateFragment(input.fragment)
        }
        if (input.depth !== undefined && !Object.hasOwn(SEARCH_DEPTHS, input.depth)) throw failure(400, 'Выберите глубину поиска.')
        if (input.libraryIds !== undefined && (!Array.isArray(input.libraryIds) || input.libraryIds.length > 50 || input.libraryIds.some(id => typeof id !== 'string' || !/^[\w-]{1,80}$/.test(id)))) throw failure(400, 'Некорректный выбор медиатеки.')
        if (input.options !== undefined) {
          const o = input.options
          if (!o || typeof o !== 'object' || Array.isArray(o) || ['excludeKnown','excludeSeen'].some(k => o[k] !== undefined && typeof o[k] !== 'boolean') || (o.diversity !== undefined && !['close','balanced','explore'].includes(o.diversity))) throw failure(400, 'Некорректные параметры поиска.')
        }
        if (input.preferences !== undefined) {
          const p = input.preferences, choices = { mood: ['','dark','atmospheric','dreamy','warm','energetic','melancholic','calm','aggressive'], tempo: ['','slow','moderate','fast'], instrument: ['','synths','piano','guitar','strings','drums'], vocals: ['','instrumental','vocals'] }
          if (!p || typeof p !== 'object' || Array.isArray(p) || Object.keys(p).some(k => !['genre', ...Object.keys(choices)].includes(k)) || Object.entries(choices).some(([k,v]) => p[k] !== undefined && !v.includes(p[k])) || (p.genre !== undefined && (typeof p.genre !== 'string' || p.genre.length > 100))) throw failure(400, 'Некорректные параметры звучания.')
        }
        const active = [...jobs.values()].filter((j) =>
          ['queued', 'running'].includes(j.state),
        )
        if (active.some((j) => j.owner === owner))
          throw failure(
            409,
            'Сначала дождитесь завершения или отмените текущий поиск.',
          )
        if (active.length >= 3 || jobs.size >= 100)
          throw failure(429, 'Сервис занят. Повторите чуть позже.')
        const job = {
          id: randomUUID(),
          owner,
          state: 'queued',
          stage: 'Ожидаем анализ…',
          processed: 0,
          total: 0,
          results: [],
          warnings: [],
          model: input.model,
          input: structuredClone({ mode: input.mode, model: input.model, referenceId: input.referenceId,
            text: input.text, catalogQuery: input.catalogQuery, depth: input.depth, preferences: input.preferences, options: input.options,
            libraryIds: input.libraryIds, ...(input.fragment ? { fragment: input.fragment } : {}) }),
          controller: new AbortController(),
        }
        jobs.set(job.id, job)
        tail = tail
          .then(() => runJob(job, input, authorization))
          .catch(() => {})
        json(res, 202, { id: job.id })
        return true
      }
      const jobMatch = url.pathname.match(/^\/api\/discovery\/jobs\/([\w-]+)$/)
      if (jobMatch && ['GET', 'DELETE'].includes(req.method)) {
        const job = jobs.get(jobMatch[1])
        if (!job || job.owner !== owner)
          throw failure(404, 'Поиск не найден. Начните новый.')
        if (
          req.method === 'DELETE' &&
          ['queued', 'running'].includes(job.state)
        ) {
          job.controller.abort()
          job.state = 'cancelled'
          job.stage = 'Поиск отменён'
          job.finishedAt = Date.now()
        }
        if (req.method === 'GET' && job.state === 'done') {
          job.historyDelivery ||= history.markSeen(owner, job.results, {
            discovery: { foundAt: job.finishedAt, input: job.input, reference: job.discoveryReference || null },
            catalog: job.catalogTracks,
          }).catch(error => { job.historyDelivery = null; throw error })
          await job.historyDelivery
        }
        json(res, 200, publicJob(job))
        return true
      }
      const preview = url.pathname.match(
        /^\/api\/discovery\/preview\/([a-f0-9]{32})$/,
      )
      if (preview && req.method === 'GET') {
        const records = (await history.list(owner)).filter(record => record.id === preview[1] || record.track?.id === preview[1])
        const saved = records.find(record => record.rating === 'like' && validTrack(record.playback))?.playback
        const cached = index.get(preview[1])
        const track = validTrack(cached) ? cached : saved
        if (!records.length || !track)
          throw failure(404, 'Превью больше недоступно. Повторите поиск.')
        const controller = new AbortController()
        res.once('close', () => controller.abort())
        const bytes = await clip(track, controller.signal)
        res.writeHead(200, {
          'Content-Type': 'audio/mpeg',
          'Content-Length': bytes.length,
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
        })
        res.end(bytes)
        return true
      }
      throw failure(404, 'Маршрут не найден.')
    } catch (error) {
      if (!res.headersSent)
        json(res, error.status || 503, {
          error: error.status
            ? error.message
            : 'Сервис поиска временно недоступен.',
        })
      else res.destroy()
      return true
    }
  }
}
