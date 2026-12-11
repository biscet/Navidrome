import { previewBlob, discoveryRequest } from '../discovery/api'
import { createSpotifyClient } from '../spotify/client'

const messages = {
  account_error: 'Для полного прослушивания нужен Spotify Premium.',
  authentication_error:
    'Не удалось подтвердить вход в Spotify. Подключите аккаунт ещё раз.',
  initialization_error:
    'Браузер не запустил защищённое воспроизведение Spotify. Откройте Navidrome в Chrome, Edge или Firefox.',
  spotify_premium_required: 'Для полного прослушивания нужен Spotify Premium.',
  spotify_not_connected: 'Войдите в Spotify, чтобы слушать трек целиком.',
  spotify_reconnect_required: 'Подключение Spotify истекло. Войдите ещё раз.',
  spotify_missing_scopes:
    'Войдите в Spotify ещё раз и разрешите прослушивание.',
  spotify_authorization_denied: 'Вход в Spotify отменён.',
  oauth_state_invalid: 'Время входа истекло. Подключите Spotify ещё раз.',
  spotify_device_unavailable:
    'Плеер Spotify ещё не готов. Нажмите Play ещё раз.',
  spotify_playback_forbidden:
    'Spotify не разрешил воспроизведение. Проверьте Premium и доступ аккаунта к приложению.',
  spotify_rate_limited: 'Spotify просит подождать. Повторите попытку позже.',
  spotify_not_configured: 'Spotify пока не настроен на сервере.',
  spotify_unavailable: 'Spotify сейчас недоступен. Повторите попытку позже.',
}
const messageFor = (cause) =>
  messages[cause?.code] ||
  messages[cause?.message] ||
  cause?.message ||
  'Не удалось начать прослушивание.'

const idle = () => ({ id: null, loading: false, elapsed: 0, error: '' })
const externalTrack = (track, kind) => ({
  uuid: `audition:${kind}:${track.id}`,
  name: track.title || track.name || 'Без названия',
  singer: track.artist || track.singer || 'Неизвестный исполнитель',
  cover: track.artwork || track.cover || '',
  duration: track.duration || 0,
  externalSource: kind,
  externalUrl: kind === 'spotify' ? track.spotifyUrl : track.url,
})

// A listening session never enters Redux or replaces the Navidrome audio source.
// Keeping the library engine mounted preserves its occurrence and seek position.
export function createAudition({
  getLibraryAudio,
  onChange,
  fetchPreview = previewBlob,
  makeAudio = () => new Audio(),
  spotifyFactory = createSpotifyClient,
  request = discoveryRequest,
}) {
  let borrowed = false
  let draining = Promise.resolve()
  let generation = 0,
    pending = null,
    active = null,
    clip = null,
    disposed = false
  let preview = idle(),
    spotify = { ...idle(), configured: null, connected: false }
  const emit = () =>
    !disposed &&
    onChange({ active, preview: { ...preview }, spotify: { ...spotify } })
  const beforeAudio = () => {
    borrowed = true
    const library = getLibraryAudio()
    if (library?.pauseForAudition) library.pauseForAudition()
    else library?.pause?.()
  }
  const releaseClip = () => {
    if (!clip) return
    const old = clip
    clip = null
    old.controller.abort()
    clearTimeout(old.timer)
    old.audio?.pause()
    old.audio?.removeAttribute('src')
    old.audio?.load()
    if (old.url) URL.revokeObjectURL(old.url)
  }
  const stop = (kind, { pauseLibrary = true } = {}) => {
    if (!pending && !active && !clip) return
    if (kind && pending?.kind !== kind && active?.kind !== kind) return
    const source = pending?.kind || active?.kind
    generation++
    pending = null
    active = null
    releaseClip()
    if (source === 'spotify')
      draining = Promise.resolve(client.pause()).catch(() => {})
    if (borrowed && pauseLibrary) getLibraryAudio()?.pause?.()
    borrowed = false
    preview = idle()
    spotify = { ...spotify, ...idle() }
    emit()
  }
  const error = (kind, cause) => {
    const message = messageFor(cause)
    if (pending?.kind === kind || active?.kind === kind) stop(kind)
    if (kind === 'spotify')
      spotify = {
        ...spotify,
        ...idle(),
        error: message,
        ...([
          'spotify_reconnect_required',
          'spotify_not_connected',
          'spotify_missing_scopes',
          'authentication_error',
        ].includes(cause?.code || cause?.message)
          ? { connected: false }
          : {}),
      }
    else preview = { ...idle(), error: message }
    emit()
  }
  const client = spotifyFactory({
    request,
    onBeforePlay: (track) => {
      if (pending?.kind !== 'spotify' || pending.track.id !== track.id)
        throw new Error('Прослушивание отменено.')
      beforeAudio()
    },
    onState: (state) => {
      if (disposed || pending?.kind !== 'spotify') return
      const track = pending.track
      spotify = {
        ...spotify,
        id: track.id,
        loading: !!state.waiting,
        elapsed: state.elapsed || 0,
      }
      if (!state.paused && !state.waiting)
        active = {
          kind: 'spotify',
          track: externalTrack(track, 'spotify'),
          media: {
            paused: false,
            elapsed: state.elapsed || 0,
            duration: state.duration || track.duration || 0,
            volume: state.volume ?? 0.5,
            waiting: false,
            error: false,
          },
        }
      else if (active?.kind === 'spotify' && state.waiting)
        active = { ...active, media: { ...active.media, waiting: true } }
      emit()
    },
    onEnd: ({ reason } = {}) => {
      // The SDK reports the error immediately after ending its session. Keep
      // ownership until onError so that its explanation survives restoration.
      if (reason === 'error') return
      if (pending?.kind === 'spotify' || active?.kind === 'spotify')
        stop('spotify')
    },
    onError: (cause) => {
      if (pending?.kind === 'spotify' || active?.kind === 'spotify')
        error('spotify', cause)
    },
  })

  async function refreshSpotify() {
    try {
      const result = await client.status()
      if (disposed) return result
      spotify = {
        ...spotify,
        configured: result.configured,
        connected: result.connected,
      }
      if (result.reason && !result.configured)
        spotify.error = 'Spotify пока не настроен.'
      emit()
      return result
    } catch (cause) {
      if (!disposed) {
        spotify = {
          ...spotify,
          configured: false,
          connected: false,
          error: cause.message,
        }
        emit()
      }
    }
  }
  async function loginSpotify() {
    // Must stay synchronous until client.login opens its OAuth popup.
    const login = client.login()
    spotify = { ...spotify, loading: true, error: '' }
    emit()
    try {
      const result = await login
      if (!disposed) {
        const status = await client.status()
        spotify = {
          ...spotify,
          configured: status.configured,
          connected: status.connected,
          loading: false,
          error: result?.requiresGesture
            ? 'Spotify подключён — нажмите Play.'
            : '',
        }
        emit()
      }
      return result
    } catch (cause) {
      error('spotify', cause)
    }
  }
  async function playSpotify(track) {
    stop()
    const attempt = generation
    pending = { kind: 'spotify', track }
    spotify = { ...spotify, id: track.id, loading: true, error: '' }
    emit()
    // Calling play here (before an await) preserves the user's activation.
    try {
      const result = await client.play(track)
      if (disposed || attempt !== generation) return
      if (result?.requiresGesture) {
        pending = null
        active = null
        const status = await client.status()
        if (disposed || attempt !== generation) return
        spotify = {
          ...spotify,
          ...idle(),
          configured: status.configured,
          connected: status.connected,
          error: 'Spotify готов — нажмите Play ещё раз.',
        }
        emit()
      }
      return result
    } catch (cause) {
      if (!disposed && attempt === generation) error('spotify', cause)
    }
  }
  async function playPreview(track) {
    stop()
    const attempt = generation
    const controller = new AbortController()
    const session = { controller, audio: null, timer: null, url: null }
    clip = session
    pending = { kind: 'preview', track }
    preview = { ...idle(), id: track.id, loading: true }
    emit()
    const current = () =>
      !disposed && attempt === generation && clip === session
    const maximum =
      Number.isFinite(track.previewSeconds) && track.previewSeconds > 0
        ? Math.min(30, track.previewSeconds)
        : 30
    try {
      const blob = await fetchPreview(track.previewUrl, controller.signal)
      if (!current()) return
      const audio = makeAudio()
      session.audio = audio
      session.url = URL.createObjectURL(blob)
      audio.src = session.url
      const library = getLibraryAudio()
      audio.volume = library?.volume ?? 0.25
      const update = () => {
        if (!current()) return
        if (audio.currentTime >= maximum) {
          stop('preview')
          return
        }
        preview = {
          ...preview,
          loading: false,
          elapsed: audio.currentTime || 0,
        }
        active = {
          kind: 'preview',
          track: externalTrack(track, 'preview'),
          media: {
            paused: false,
            elapsed: audio.currentTime || 0,
            duration: Number.isFinite(audio.duration)
              ? Math.min(maximum, audio.duration)
              : maximum,
            volume: Math.sqrt(audio.volume),
            waiting: false,
            error: false,
          },
        }
        emit()
      }
      audio.addEventListener('playing', update)
      audio.addEventListener('timeupdate', () => {
        if (!audio.paused) update()
      })
      audio.addEventListener('volumechange', () => {
        if (active?.kind === 'preview') update()
      })
      audio.addEventListener('pause', () => {
        if (current()) stop('preview')
      })
      audio.addEventListener('ended', () => {
        if (current()) stop('preview')
      })
      audio.addEventListener('error', () => {
        if (current())
          error(
            'preview',
            new Error('Превью недоступно. Попробуйте другую запись.'),
          )
      })
      await draining
      if (!current()) return
      beforeAudio()
      await audio.play()
      if (!current()) return
      update()
      session.timer = setTimeout(
        () => {
          if (current()) stop('preview')
        },
        maximum * 1000 + 500,
      )
    } catch (cause) {
      if (current() && cause.name !== 'AbortError') error('preview', cause)
    }
  }
  return {
    refreshSpotify,
    loginSpotify,
    playSpotify,
    playPreview,
    isActive: () => !!active,
    stop: () => stop(),
    stopPreview: () => stop('preview'),
    stopSpotify: () => stop('spotify'),
    libraryStarted: () => stop(undefined, { pauseLibrary: false }),
    seek: (seconds) => {
      const attempt = generation
      if (active?.kind === 'preview' && clip?.audio)
        clip.audio.currentTime = Math.max(
          0,
          Math.min(active.media.duration, seconds),
        )
      else if (active?.kind === 'spotify')
        Promise.resolve(client.seek(seconds)).catch((cause) => {
          if (!disposed && attempt === generation && active?.kind === 'spotify')
            error('spotify', cause)
        })
    },
    volume: (value) => {
      const attempt = generation
      const normalized = Math.max(0, Math.min(1, value))
      if (active?.kind === 'preview' && clip?.audio)
        clip.audio.volume = normalized ** 2
      else if (active?.kind === 'spotify')
        Promise.resolve(client.setVolume(normalized)).catch((cause) => {
          if (!disposed && attempt === generation && active?.kind === 'spotify')
            error('spotify', cause)
        })
    },
    disconnectSpotify: async () => {
      stop('spotify')
      try {
        await client.disconnect()
        spotify = { ...spotify, connected: false }
        emit()
      } catch (cause) {
        error('spotify', cause)
      }
    },
    dispose: () => {
      stop()
      disposed = true
      client.dispose()
    },
  }
}
