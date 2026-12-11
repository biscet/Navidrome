// SDK methods control this browser's local Connect device only.
// https://developer.spotify.com/documentation/web-playback-sdk/reference
const SDK_URL = 'https://sdk.scdn.co/spotify-player.js'
const sdkLoads = new WeakMap()
const reconnectErrors = new Set([
  'spotify_reconnect_required',
  'spotify_not_connected',
  'spotify_missing_scopes',
  'missing_scopes',
])
const failure = (code, message) => Object.assign(new Error(message), { code })
const clamp = (value, max = 1) => Math.min(max, Math.max(0, value))

export function spotifyTrackUri(track) {
  if (/^spotify:track:[a-zA-Z0-9]{22}$/.test(track?.spotifyUri || ''))
    return track.spotifyUri
  try {
    const url = new URL(track?.spotifyUrl)
    const match = url.pathname.match(
      /^\/(?:intl-[a-z]+\/)?track\/([a-zA-Z0-9]{22})\/?$/,
    )
    if (
      url.protocol === 'https:' &&
      url.hostname === 'open.spotify.com' &&
      match
    )
      return `spotify:track:${match[1]}`
  } catch {
    // Only an explicit Spotify track URL or URI is playable.
  }
  throw failure('invalid_track', 'У трека нет корректной ссылки Spotify.')
}

export function loadSpotifySdk(win = window, doc = document) {
  if (win.Spotify?.Player) return Promise.resolve(win.Spotify)
  if (sdkLoads.has(win)) return sdkLoads.get(win)
  const pending = new Promise((resolve, reject) => {
    const previous = win.onSpotifyWebPlaybackSDKReady
    let script = doc.querySelector(`script[src="${SDK_URL}"]`)
    const owned = !script
    if (!script) {
      script = doc.createElement('script')
      script.src = SDK_URL
      script.async = true
    }
    const cleanup = () => {
      clearTimeout(timer)
      script.removeEventListener('error', failed)
      if (win.onSpotifyWebPlaybackSDKReady === ready)
        win.onSpotifyWebPlaybackSDKReady = previous
    }
    const failed = () => {
      cleanup()
      if (owned) script.remove()
      reject(
        failure(
          'sdk_load_failed',
          'Не удалось загрузить плеер Spotify. Повторите попытку.',
        ),
      )
    }
    const ready = () => {
      cleanup()
      try {
        previous?.()
      } finally {
        if (win.Spotify?.Player) resolve(win.Spotify)
        else reject(failure('sdk_load_failed', 'Плеер Spotify недоступен.'))
      }
    }
    const timer = setTimeout(failed, 30000)
    win.onSpotifyWebPlaybackSDKReady = ready
    script.addEventListener('error', failed)
    if (owned) doc.head.appendChild(script)
  })
  sdkLoads.set(win, pending)
  pending.catch(() => sdkLoads.delete(win))
  return pending
}

/**
 * request is discoveryRequest(path, fetchOptions). Access tokens live in memory.
 * Call play/login directly from a click: popup and activateElement happen before
 * the first await. A newly prepared device returns requiresGesture for another
 * Play click. onEnd fires once, only for a session that actually started.
 */
export function createSpotifyClient({
  request,
  onState = () => {},
  onEnd = () => {},
  onError = () => {},
  onBeforePlay = () => {},
  name = 'Navidrome Studio',
  volume = 1,
  windowObject = window,
  documentObject = document,
  loadSdk = () => loadSpotifySdk(windowObject, documentObject),
} = {}) {
  if (typeof request !== 'function') throw new TypeError('request is required')
  let disposed = false
  let auth = null
  let player = null
  let playerListeners = []
  let connection = null
  let rejectConnection = null
  let loginTask = null
  let cancelLogin = null
  let popupWindow = null
  let popupOwner = 0
  let token = null
  let tokenTask = null
  let lifecycle = 0
  let generation = 0
  let observation = 0
  let session = null
  let ticker = null
  let startTimer = null
  let commands = Promise.resolve()
  const reported = new WeakSet()
  let state = {
    track: null,
    paused: true,
    elapsed: 0,
    duration: 0,
    waiting: false,
    volume: Number.isFinite(volume) ? clamp(volume) : 1,
    deviceId: null,
  }
  const post = (path, body) =>
    request(`/spotify/${path}`, {
      method: 'POST',
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
  const assertAlive = () => {
    if (disposed) throw failure('disposed', 'Плеер Spotify закрыт.')
  }
  const emit = (patch) => {
    state = { ...state, ...patch }
    if (!disposed) onState({ ...state })
  }
  const report = (error) => {
    const value = error instanceof Error ? error : new Error(String(error))
    if (!disposed && !reported.has(value)) {
      reported.add(value)
      const code = value.code || value.message
      if (reconnectErrors.has(code)) {
        value.code = code
        lifecycle += 1
        token = null
        tokenTask = null
        auth = {
          ...auth,
          configured: auth?.configured ?? true,
          connected: false,
        }
        rejectConnection?.(value)
        detachPlayer()
      }
      onError(value)
    }
    return value
  }
  const reportPlaybackError = (error, expectedPlayer, expectedGeneration) => {
    if (
      !disposed &&
      player === expectedPlayer &&
      generation === expectedGeneration
    )
      report(error)
    return error
  }
  const clearPlaybackTimers = () => {
    clearInterval(ticker)
    clearTimeout(startTimer)
    ticker = null
    startTimer = null
  }
  const finish = (reason) => {
    const previous = session
    session = null
    generation += 1
    const finishedGeneration = generation
    observation += 1
    clearPlaybackTimers()
    emit({ paused: true, waiting: false })
    if (previous?.started && !disposed) onEnd({ reason, track: previous.track })
    return finishedGeneration
  }
  const enqueue = (action) => {
    commands = commands.catch(() => {}).then(action)
    return commands
  }
  const pauseLocal = (
    expectedPlayer = player,
    expectedGeneration = generation,
  ) =>
    enqueue(async () => {
      if (
        !expectedPlayer ||
        expectedPlayer !== player ||
        expectedGeneration !== generation
      )
        return
      // Null means the account is playing elsewhere. Never issue a remote pause.
      const local = await expectedPlayer.getCurrentState()
      if (
        local &&
        expectedPlayer === player &&
        expectedGeneration === generation
      )
        await expectedPlayer.pause()
    })
  const failSession = (error, shouldPause = true) => {
    const localPlayer = player
    const finishedGeneration = finish('error')
    report(error)
    if (shouldPause)
      pauseLocal(localPlayer, finishedGeneration).catch((error) =>
        reportPlaybackError(error, localPlayer, finishedGeneration),
      )
  }
  const tokenForSdk = async () => {
    assertAlive()
    if (token && token.expiresAt > Date.now() + 60000) return token.value
    if (tokenTask) return tokenTask
    const epoch = lifecycle
    const task = post('token').then((result) => {
      if (epoch !== lifecycle || disposed)
        throw failure('cancelled', 'Подключение Spotify отменено.')
      if (
        !result?.accessToken ||
        !Number.isFinite(result.expiresIn) ||
        result.expiresIn <= 0
      )
        throw failure('invalid_token', 'Spotify не выдал действующий токен.')
      token = {
        value: result.accessToken,
        expiresAt: Date.now() + result.expiresIn * 1000,
      }
      return token.value
    })
    tokenTask = task
    try {
      return await task
    } finally {
      if (tokenTask === task) tokenTask = null
    }
  }
  const status = async () => {
    assertAlive()
    const epoch = lifecycle
    const result = await request('/spotify/status')
    if (epoch === lifecycle && !disposed) auth = result
    return result
  }
  const refresh = async (expectedSession = session) => {
    const localPlayer = player
    if (!expectedSession || expectedSession !== session || !localPlayer) return
    const ticket = ++observation
    try {
      // Read current local state instead of trusting a delayed event payload.
      const current = await localPlayer.getCurrentState()
      if (
        disposed ||
        localPlayer !== player ||
        expectedSession !== session ||
        ticket !== observation
      )
        return
      if (!current) {
        if (expectedSession.started) finish('device_lost')
        return
      }
      const uri = current.track_window?.current_track?.uri
      const originalUri = current.track_window?.current_track?.linked_from?.uri
      if (uri !== expectedSession.uri && originalUri !== expectedSession.uri) {
        if (expectedSession.started) {
          const finishedGeneration = finish('end')
          pauseLocal(localPlayer, finishedGeneration).catch((error) =>
            reportPlaybackError(error, localPlayer, finishedGeneration),
          )
        }
        return
      }
      if (!expectedSession.commandAccepted) return
      const elapsed = Math.max(0, (current.position || 0) / 1000)
      const duration = Math.max(0, (current.duration || 0) / 1000)
      // Spotify can inherit repeat mode. A wrap to the start still ends this
      // one-track audition; explicit local seeking is allowed to move backward.
      if (
        expectedSession.started &&
        duration > 0 &&
        expectedSession.lastElapsed >= duration - 2 &&
        elapsed < 2 &&
        Date.now() > (expectedSession.seekingUntil || 0)
      ) {
        const finishedGeneration = finish('end')
        pauseLocal(localPlayer, finishedGeneration).catch((error) =>
          reportPlaybackError(error, localPlayer, finishedGeneration),
        )
        return
      }
      expectedSession.lastElapsed = elapsed
      if (!current.paused) {
        expectedSession.started = true
        clearTimeout(startTimer)
        startTimer = null
        emit({ paused: false, waiting: false, elapsed, duration })
      } else if (expectedSession.started) {
        const ended =
          elapsed === 0 || (duration > 0 && elapsed >= duration - 0.5)
        emit({ elapsed, duration })
        const finishedGeneration = finish(ended ? 'end' : 'pause')
        pauseLocal(localPlayer, finishedGeneration).catch((error) =>
          reportPlaybackError(error, localPlayer, finishedGeneration),
        )
      }
      // Initial paused/null states during transfer are not track endings.
    } catch (error) {
      if (expectedSession === session) failSession(error, false)
    }
  }
  const detachPlayer = () => {
    const old = player
    player = null
    playerListeners.forEach(([event, listener]) =>
      old?.removeListener(event, listener),
    )
    playerListeners = []
    old?.disconnect()
    connection = null
    rejectConnection = null
    emit({ deviceId: null })
  }
  const connect = async () => {
    assertAlive()
    if (player && state.deviceId) return { deviceId: state.deviceId }
    if (connection) return connection
    const epoch = lifecycle
    const task = (async () => {
      const account = auth || (await status())
      if (!account?.configured)
        throw failure('not_configured', 'Spotify пока не настроен на сервере.')
      if (!account.connected)
        throw failure('login_required', 'Сначала подключите аккаунт Spotify.')
      const SDK = await loadSdk()
      if (disposed || epoch !== lifecycle)
        throw failure('cancelled', 'Подключение Spotify отменено.')
      if (player) detachPlayer()
      const localPlayer = new SDK.Player({
        name,
        volume: state.volume,
        enableMediaSession: false,
        getOAuthToken: (callback) => {
          const tokenEpoch = lifecycle
          tokenForSdk()
            .then((value) => {
              if (
                !disposed &&
                tokenEpoch === lifecycle &&
                localPlayer === player
              )
                callback(value)
            })
            .catch((error) => {
              if (localPlayer !== player || tokenEpoch !== lifecycle) return
              rejectConnection?.(error)
              failSession(error, false)
            })
        },
      })
      player = localPlayer
      const listen = (event, callback) => {
        const guarded = (payload) => {
          if (!disposed && player === localPlayer) callback(payload)
        }
        playerListeners.push([event, guarded])
        localPlayer.addListener(event, guarded)
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () =>
            reject(
              failure(
                'device_timeout',
                'Spotify не подключил браузер. Повторите попытку.',
              ),
            ),
          30000,
        )
        rejectConnection = (error) => {
          clearTimeout(timer)
          reject(error)
        }
        listen('ready', ({ device_id: deviceId }) => {
          clearTimeout(timer)
          rejectConnection = null
          emit({ deviceId })
          resolve({ deviceId })
        })
        listen('not_ready', () => {
          rejectConnection?.(
            failure('device_lost', 'Устройство Spotify отключилось.'),
          )
          emit({ deviceId: null })
          if (session?.started) finish('device_lost')
          else if (session)
            failSession(
              failure('device_lost', 'Устройство Spotify отключилось.'),
              false,
            )
        })
        listen('player_state_changed', () => {
          refresh()
        })
        listen('autoplay_failed', () =>
          failSession(
            failure(
              'gesture_required',
              'Браузер остановил автозапуск Spotify. Нажмите Play ещё раз.',
            ),
          ),
        )
        for (const event of [
          'initialization_error',
          'authentication_error',
          'account_error',
          'playback_error',
        ]) {
          listen(event, ({ message }) => {
            if (event === 'authentication_error') {
              token = null
              auth = null
            }
            const error = failure(
              event,
              message || 'Не удалось запустить Spotify.',
            )
            rejectConnection?.(error)
            failSession(error)
            if (event === 'authentication_error') detachPlayer()
          })
        }
        Promise.resolve(localPlayer.connect())
          .then((connected) => {
            if (!connected)
              rejectConnection?.(
                failure(
                  'connect_failed',
                  'Не удалось подключить браузер к Spotify.',
                ),
              )
          })
          .catch((error) => rejectConnection?.(error))
      })
    })()
    connection = task
    try {
      return await task
    } catch (error) {
      if (epoch === lifecycle && !disposed) {
        detachPlayer()
        report(error)
      }
      throw error
    } finally {
      if (connection === task) connection = null
    }
  }
  const closePopup = (popup, owner) => {
    if (
      !popup ||
      popup.closed ||
      (popup === popupWindow && popupOwner !== owner)
    )
      return
    popup.close()
    if (popupWindow === popup) popupWindow = null
  }
  const openPopup = (owner = 0) => {
    if (popupWindow && !popupWindow.closed) {
      popupOwner = owner
      popupWindow.focus?.()
      return popupWindow
    }
    const popup = windowObject.open(
      'about:blank',
      'navidrome-spotify-auth',
      'popup,width=520,height=720',
    )
    if (!popup)
      throw failure(
        'popup_blocked',
        'Разрешите всплывающее окно Spotify и нажмите Play ещё раз.',
      )
    popupWindow = popup
    popupOwner = owner
    return popup
  }
  const loginWithPopup = (popup) => {
    if (loginTask) return loginTask
    if (!popup)
      return Promise.reject(
        failure(
          'gesture_required',
          'Нажмите Play ещё раз, чтобы подключить Spotify.',
        ),
      )
    const task = new Promise((resolve, reject) => {
      let settled = false
      const cleanup = () => {
        clearInterval(closedTimer)
        clearTimeout(timeout)
        windowObject.removeEventListener('message', message)
        cancelLogin = null
        popup.close()
        if (popupWindow === popup) popupWindow = null
      }
      const done = (error) => {
        if (settled) return
        settled = true
        cleanup()
        if (error) reject(error)
        else resolve()
      }
      const message = (event) => {
        if (
          event.origin !== windowObject.location.origin ||
          event.source !== popup ||
          event.data?.type !== 'navidrome-spotify-auth'
        )
          return
        done(
          event.data.success === true
            ? null
            : failure(
                'login_failed',
                event.data.error || 'Не удалось подключить Spotify.',
              ),
        )
      }
      const closedTimer = setInterval(() => {
        if (popup.closed)
          done(failure('login_cancelled', 'Подключение Spotify отменено.'))
      }, 500)
      const timeout = setTimeout(
        () =>
          done(
            failure(
              'login_timeout',
              'Время подключения Spotify истекло. Повторите попытку.',
            ),
          ),
        180000,
      )
      cancelLogin = () =>
        done(failure('cancelled', 'Подключение Spotify отменено.'))
      windowObject.addEventListener('message', message)
      post('authorize')
        .then(({ authorizeUrl }) => {
          if (settled) return
          const url = new URL(authorizeUrl)
          if (
            url.protocol !== 'https:' ||
            url.hostname !== 'accounts.spotify.com' ||
            url.pathname !== '/authorize' ||
            url.username ||
            url.password
          )
            throw failure(
              'invalid_authorize_url',
              'Сервер вернул некорректный адрес входа Spotify.',
            )
          popup.location.replace(url.href)
        })
        .catch(done)
    }).then(async () => {
      const account = await status()
      if (!account.connected)
        throw failure(
          'login_failed',
          'Spotify не подтвердил подключение. Повторите вход.',
        )
      await connect()
      return { started: false, requiresGesture: true, reason: 'login_complete' }
    })
    loginTask = task
    task
      .finally(() => {
        if (loginTask === task) loginTask = null
      })
      .catch(() => {})
    return task
  }
  const login = () => {
    try {
      assertAlive()
      if (loginTask) return loginTask
      return loginWithPopup(openPopup()).catch((error) => {
        throw report(error)
      })
    } catch (error) {
      return Promise.reject(report(error))
    }
  }
  const play = (track) => {
    let uri,
      popup,
      activated = false
    try {
      assertAlive()
      uri = spotifyTrackUri(track)
      if (player && state.deviceId) {
        // Must remain in the click's synchronous call stack, before any await.
        const activation = player.activateElement()
        Promise.resolve(activation).catch(() => {})
        activated = true
      } else if (!auth?.connected && !loginTask)
        popup = openPopup(generation + 1)
    } catch (error) {
      return Promise.reject(report(error))
    }
    clearPlaybackTimers()
    const attempt = {
      uri,
      track: { ...track, spotifyUri: uri },
      started: false,
      commandAccepted: false,
      generation: ++generation,
    }
    session = attempt
    emit({
      track: attempt.track,
      elapsed: 0,
      duration: track.duration || 0,
      waiting: true,
      paused: true,
    })
    return (async () => {
      const account = auth || (await status())
      if (session !== attempt || disposed) {
        closePopup(popup, attempt.generation)
        return { started: false, cancelled: true }
      }
      if (!account.configured)
        throw failure('not_configured', 'Spotify пока не настроен на сервере.')
      if (!account.connected) {
        await (loginTask || loginWithPopup(popup))
        popup = null
      } else closePopup(popup, attempt.generation)
      await connect()
      if (session !== attempt || disposed)
        return { started: false, cancelled: true }
      if (!activated) {
        finish('prepared')
        return { started: false, requiresGesture: true, reason: 'device_ready' }
      }
      await enqueue(async () => {
        if (session !== attempt || disposed) return
        onBeforePlay(attempt.track)
        if (session !== attempt || disposed) return
        await post('play', { deviceId: state.deviceId, spotifyUri: uri })
        if (session === attempt) attempt.commandAccepted = true
      })
      if (session !== attempt || disposed)
        return { started: false, cancelled: true }
      ticker = setInterval(() => {
        refresh(attempt)
      }, 1000)
      startTimer = setTimeout(() => {
        if (session === attempt && !attempt.started)
          failSession(
            failure(
              'playback_timeout',
              'Spotify не начал воспроизведение. Нажмите Play ещё раз.',
            ),
          )
      }, 20000)
      await refresh(attempt)
      return { started: true }
    })().catch((error) => {
      closePopup(popup, attempt.generation)
      if (session === attempt) failSession(error)
      throw error
    })
  }
  const pause = async () => {
    assertAlive()
    const localPlayer = player
    const finishedGeneration = finish('pause')
    cancelLogin?.()
    closePopup(popupWindow, popupOwner)
    await pauseLocal(localPlayer, finishedGeneration).catch((error) => {
      throw reportPlaybackError(error, localPlayer, finishedGeneration)
    })
  }
  const seek = async (seconds) => {
    assertAlive()
    if (!Number.isFinite(seconds))
      throw failure('invalid_seek', 'Некорректная позиция воспроизведения.')
    const active = session
    const localPlayer = player
    if (!active?.started || !localPlayer) return
    try {
      const local = await localPlayer.getCurrentState()
      if (active !== session || localPlayer !== player) return
      if (!local) {
        finish('device_lost')
        return
      }
      active.seekingUntil = Date.now() + 3000
      await localPlayer.seek(
        Math.round(clamp(seconds, state.duration || Infinity) * 1000),
      )
      await refresh(active)
    } catch (error) {
      if (active === session) failSession(error)
      throw error
    }
  }
  const setVolume = async (value) => {
    assertAlive()
    if (!Number.isFinite(value))
      throw failure('invalid_volume', 'Некорректная громкость.')
    const next = clamp(value)
    const localPlayer = player
    const active = session
    const expectedGeneration = generation
    if (localPlayer)
      await localPlayer.setVolume(next).catch((error) => {
        if (active === session)
          reportPlaybackError(error, localPlayer, expectedGeneration)
        throw error
      })
    if (
      !disposed &&
      player === localPlayer &&
      session === active &&
      generation === expectedGeneration
    )
      emit({ volume: next })
  }
  const disconnect = async () => {
    assertAlive()
    finish('disconnect')
    lifecycle += 1
    cancelLogin?.()
    closePopup(popupWindow, popupOwner)
    token = null
    tokenTask = null
    auth = null
    rejectConnection?.(failure('cancelled', 'Подключение Spotify отменено.'))
    await pauseLocal().catch(report)
    detachPlayer()
    return request('/spotify/disconnect', { method: 'DELETE' }).catch(
      (error) => {
        throw report(error)
      },
    )
  }
  const dispose = () => {
    if (disposed) return
    disposed = true
    lifecycle += 1
    generation += 1
    session = null
    clearPlaybackTimers()
    cancelLogin?.()
    closePopup(popupWindow, popupOwner)
    token = null
    tokenTask = null
    rejectConnection?.(failure('disposed', 'Плеер Spotify закрыт.'))
    detachPlayer()
  }
  return {
    status,
    login,
    connect,
    play,
    pause,
    seek,
    setVolume,
    disconnect,
    dispose,
    getState: () => ({ ...state }),
  }
}
