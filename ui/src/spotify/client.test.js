import { createSpotifyClient, loadSpotifySdk, spotifyTrackUri } from './client'

const A = {
  spotifyUri: 'spotify:track:1234567890123456789012',
  title: 'A',
  duration: 180,
}
const B = {
  spotifyUrl: 'https://open.spotify.com/track/abcdefghijklmnopqrstuv?si=x',
  title: 'B',
  duration: 210,
}
const uriB = 'spotify:track:abcdefghijklmnopqrstuv'
const deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}
const flush = async () => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve()
}
const playback = (uri = A.spotifyUri, paused = false, position = 1000) => ({
  paused,
  position,
  duration: 180000,
  track_window: { current_track: { uri } },
})

function harness({
  connected = true,
  configured = true,
  autoPlay = true,
  ...overrides
} = {}) {
  const players = []
  class Player {
    constructor(options) {
      this.options = options
      this.listeners = new Map()
      this.current = null
      this.addListener = vi.fn((name, callback) =>
        this.listeners.set(name, callback),
      )
      this.removeListener = vi.fn((name) => this.listeners.delete(name))
      this.connect = vi.fn(async () => {
        this.emit('ready', { device_id: `browser-${players.length}` })
        return true
      })
      this.disconnect = vi.fn()
      this.getCurrentState = vi.fn(async () => this.current)
      this.activateElement = vi.fn().mockResolvedValue(undefined)
      this.pause = vi.fn(async () => {
        if (this.current) this.current = { ...this.current, paused: true }
      })
      this.seek = vi.fn(async (position) => {
        this.current = { ...this.current, position }
      })
      this.setVolume = vi.fn().mockResolvedValue(undefined)
      players.push(this)
    }
    emit(event, payload) {
      this.listeners.get(event)?.(payload)
    }
  }
  const account = { configured, connected }
  const request = vi.fn(async (path, options) => {
    if (path === '/spotify/status') return { ...account }
    if (path === '/spotify/token')
      return { accessToken: 'memory-only-token', expiresIn: 3600 }
    if (path === '/spotify/authorize')
      return {
        authorizeUrl:
          'https://accounts.spotify.com/authorize?state=server-generated',
      }
    if (path === '/spotify/play' && autoPlay)
      players.at(-1).current = playback(JSON.parse(options.body).spotifyUri)
    return {}
  })
  const popup = {
    closed: false,
    close: vi.fn(() => {
      popup.closed = true
    }),
    focus: vi.fn(),
    location: { replace: vi.fn() },
  }
  const messages = new Set()
  const win = {
    location: { origin: 'https://studio.test' },
    open: vi.fn(() => popup),
    addEventListener: vi.fn((type, cb) => {
      if (type === 'message') messages.add(cb)
    }),
    removeEventListener: vi.fn((type, cb) => messages.delete(cb)),
  }
  const onState = vi.fn(),
    onEnd = vi.fn(),
    onError = vi.fn(),
    onBeforePlay = vi.fn()
  const client = createSpotifyClient({
    request,
    onState,
    onEnd,
    onError,
    onBeforePlay,
    windowObject: win,
    loadSdk: async () => ({ Player }),
    ...overrides,
  })
  const sendLogin = (extra = {}) =>
    messages.forEach((cb) =>
      cb({
        origin: win.location.origin,
        source: popup,
        data: { type: 'navidrome-spotify-auth', success: true },
        ...extra,
      }),
    )
  return {
    client,
    request,
    players,
    account,
    popup,
    win,
    messages,
    onState,
    onEnd,
    onError,
    onBeforePlay,
    sendLogin,
  }
}

describe('Spotify local SDK controller', () => {
  let active
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    active?.client.dispose()
    active = null
    vi.useRealTimers()
  })
  const setup = async (options) => {
    active = harness(options)
    await active.client.connect()
    return active
  }

  it('only accepts explicit Spotify track identifiers', () => {
    expect(spotifyTrackUri(A)).toBe(A.spotifyUri)
    expect(spotifyTrackUri(B)).toBe(uriB)
    expect(
      spotifyTrackUri({
        spotifyUrl:
          'https://open.spotify.com/intl-ru/track/abcdefghijklmnopqrstuv',
      }),
    ).toBe(uriB)
    for (const spotifyUrl of [
      'javascript:alert(1)',
      'https://open.spotify.com.evil/track/abcdefghijklmnopqrstuv',
      'https://open.spotify.com/album/abcdefghijklmnopqrstuv',
    ])
      expect(() => spotifyTrackUri({ spotifyUrl })).toThrow()
  })

  it('activates synchronously and pauses the library immediately before backend play', async () => {
    const h = await setup()
    const promise = h.client.play(A)
    expect(h.players[0].activateElement).toHaveBeenCalledTimes(1)
    expect(h.onBeforePlay).not.toHaveBeenCalled()
    expect(await promise).toEqual({ started: true })
    const player = h.players[0]
    expect(player.options.enableMediaSession).toBe(false)
    expect(h.onBeforePlay).toHaveBeenCalledWith(A)
    const command = h.request.mock.calls.find(
      ([path]) => path === '/spotify/play',
    )
    expect(command).toEqual([
      '/spotify/play',
      {
        method: 'POST',
        body: JSON.stringify({
          deviceId: 'browser-1',
          spotifyUri: A.spotifyUri,
        }),
      },
    ])
    expect(h.onBeforePlay.mock.invocationCallOrder[0]).toBeLessThan(
      h.request.mock.invocationCallOrder[h.request.mock.calls.indexOf(command)],
    )
    expect(h.client.getState()).toMatchObject({
      track: A,
      paused: false,
      waiting: false,
      elapsed: 1,
      duration: 180,
    })
    expect(h.onEnd).not.toHaveBeenCalled()
  })

  it('prepares a new SDK device without autoplay and requests a new click', async () => {
    active = harness()
    const h = active
    const first = h.client.play(A)
    expect(h.win.open).toHaveBeenCalledTimes(1)
    expect(await first).toMatchObject({ started: false, requiresGesture: true })
    expect(h.popup.close).toHaveBeenCalled()
    expect(h.onBeforePlay).not.toHaveBeenCalled()
    expect(
      h.request.mock.calls.some(([path]) => path === '/spotify/play'),
    ).toBe(false)
    expect(await h.client.play(A)).toEqual({ started: true })
  })

  it('opens OAuth in the click stack and validates both callback origin and popup source', async () => {
    active = harness({ connected: false })
    const h = active
    const attempt = h.client.play(A)
    expect(h.win.open).toHaveBeenCalledTimes(1)
    await flush()
    expect(h.popup.location.replace).toHaveBeenCalledWith(
      'https://accounts.spotify.com/authorize?state=server-generated',
    )
    h.sendLogin({ origin: 'https://evil.test' })
    h.sendLogin({ source: {} })
    await flush()
    expect(h.players).toHaveLength(0)
    h.account.connected = true
    h.sendLogin()
    expect(await attempt).toMatchObject({
      started: false,
      requiresGesture: true,
    })
    expect(h.players).toHaveLength(1)
    expect(h.messages.size).toBe(0)
    expect(h.onBeforePlay).not.toHaveBeenCalled()
    expect(h.onEnd).not.toHaveBeenCalled()
  })

  it('reports blocked popup and cancelled login without ending an unstarted session', async () => {
    active = harness({ connected: false })
    active.win.open.mockReturnValueOnce(null)
    await expect(active.client.play(A)).rejects.toMatchObject({
      code: 'popup_blocked',
    })
    const login = active.client.login()
    const rejected = expect(login).rejects.toMatchObject({
      code: 'login_cancelled',
    })
    active.popup.closed = true
    await vi.advanceTimersByTimeAsync(500)
    await rejected
    expect(active.onEnd).not.toHaveBeenCalled()
    expect(active.messages.size).toBe(0)
  })

  it('rejects a forged authorize URL and leaves no popup listener', async () => {
    active = harness({ connected: false })
    active.request.mockImplementation(async () => ({
      authorizeUrl: 'https://evil.test/authorize',
    }))
    await expect(active.client.login()).rejects.toMatchObject({
      code: 'invalid_authorize_url',
    })
    expect(active.popup.location.replace).not.toHaveBeenCalled()
    expect(active.messages.size).toBe(0)
  })

  it('keeps one popup when a second track supersedes an unresolved status request', async () => {
    active = harness({ connected: false })
    const h = active,
      firstStatus = deferred(),
      secondStatus = deferred()
    const original = h.request.getMockImplementation()
    let statusCalls = 0
    h.request.mockImplementation((path, options) => {
      if (path === '/spotify/status' && ++statusCalls === 1)
        return firstStatus.promise
      if (path === '/spotify/status' && statusCalls === 2)
        return secondStatus.promise
      return original(path, options)
    })
    const a = h.client.play(A),
      b = h.client.play(B)
    expect(h.win.open).toHaveBeenCalledTimes(1)
    firstStatus.resolve({ configured: true, connected: false })
    expect(await a).toMatchObject({ cancelled: true })
    expect(h.popup.close).not.toHaveBeenCalled()
    secondStatus.resolve({ configured: true, connected: false })
    await flush()
    h.account.connected = true
    h.sendLogin()
    expect(await b).toMatchObject({ requiresGesture: true })
    expect(h.client.getState().track.title).toBe('B')
  })

  it('cancels a pending OAuth window when playback is cancelled', async () => {
    active = harness({ connected: false })
    const playing = active.client.play(A)
    const rejected = expect(playing).rejects.toMatchObject({
      code: 'cancelled',
    })
    await flush()
    await active.client.pause()
    await rejected
    expect(active.popup.close).toHaveBeenCalledTimes(1)
    expect(active.messages.size).toBe(0)
    expect(active.onEnd).not.toHaveBeenCalled()
  })

  it('deduplicates token fetches and refreshes expiring in-memory tokens', async () => {
    const h = await setup()
    const options = h.players[0].options
    const first = vi.fn(),
      second = vi.fn(),
      fresh = vi.fn()
    options.getOAuthToken(first)
    options.getOAuthToken(second)
    await flush()
    expect(first).toHaveBeenCalledWith('memory-only-token')
    expect(second).toHaveBeenCalledWith('memory-only-token')
    expect(
      h.request.mock.calls.filter(([path]) => path === '/spotify/token'),
    ).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(3550000)
    options.getOAuthToken(fresh)
    await flush()
    expect(fresh).toHaveBeenCalledWith('memory-only-token')
    expect(
      h.request.mock.calls.filter(([path]) => path === '/spotify/token'),
    ).toHaveLength(2)
  })

  it('ignores initial paused states and stale A events during the A to B transition', async () => {
    const h = await setup({ autoPlay: false })
    const p = h.players[0]
    p.current = playback(A.spotifyUri, true, 0)
    await h.client.play(A)
    expect(h.client.getState().waiting).toBe(true)
    expect(h.onEnd).not.toHaveBeenCalled()
    p.current = playback(A.spotifyUri)
    p.emit('player_state_changed', p.current)
    await flush()
    expect(h.client.getState().paused).toBe(false)
    await h.client.play(B)
    p.current = playback(A.spotifyUri, true, 0)
    p.emit('player_state_changed', p.current)
    await flush()
    expect(h.client.getState()).toMatchObject({
      track: { title: 'B' },
      waiting: true,
    })
    expect(h.onEnd).not.toHaveBeenCalled()
    p.current = playback(uriB)
    p.emit('player_state_changed', playback(A.spotifyUri, true, 0))
    await flush()
    expect(h.client.getState()).toMatchObject({
      track: { title: 'B' },
      paused: false,
      waiting: false,
    })
    expect(h.onEnd).not.toHaveBeenCalled()
  })

  it('serializes backend play commands so late A cannot replace B', async () => {
    const h = await setup()
    const gate = deferred()
    const original = h.request.getMockImplementation()
    h.request.mockImplementation(async (path, options) => {
      if (
        path === '/spotify/play' &&
        JSON.parse(options.body).spotifyUri === A.spotifyUri
      )
        await gate.promise
      return original(path, options)
    })
    const a = h.client.play(A)
    await flush()
    const b = h.client.play(B)
    await flush()
    expect(
      h.request.mock.calls.filter(([path]) => path === '/spotify/play'),
    ).toHaveLength(1)
    gate.resolve()
    expect(await a).toMatchObject({ cancelled: true })
    expect(await b).toEqual({ started: true })
    expect(h.players[0].current.track_window.current_track.uri).toBe(uriB)
    expect(h.onEnd).not.toHaveBeenCalled()
  })

  it('pauses a delayed accepted play after cancellation without a false ending', async () => {
    const h = await setup()
    const gate = deferred()
    const original = h.request.getMockImplementation()
    h.request.mockImplementation(async (path, options) => {
      if (path === '/spotify/play') await gate.promise
      return original(path, options)
    })
    const playing = h.client.play(A)
    await flush()
    const pausing = h.client.pause()
    gate.resolve()
    await playing
    await pausing
    expect(h.players[0].pause).toHaveBeenCalledTimes(1)
    expect(h.client.getState()).toMatchObject({ paused: true, waiting: false })
    expect(h.onEnd).not.toHaveBeenCalled()
  })

  it('ends a started track once, pauses the SDK and never follows the next recommendation', async () => {
    const h = await setup()
    await h.client.play(A)
    const p = h.players[0]
    p.current = playback(uriB)
    p.emit('player_state_changed', p.current)
    await flush()
    p.emit('player_state_changed', p.current)
    await flush()
    expect(h.onEnd).toHaveBeenCalledExactlyOnceWith({ reason: 'end', track: A })
    expect(p.pause).toHaveBeenCalledTimes(1)
    expect(h.client.getState().track).toEqual(A)
  })

  it('releases ownership on a move to another device without pausing it', async () => {
    const h = await setup()
    await h.client.play(A)
    h.players[0].current = null
    h.players[0].emit('player_state_changed', playback())
    await flush()
    expect(h.onEnd).toHaveBeenCalledExactlyOnceWith({
      reason: 'device_lost',
      track: A,
    })
    expect(h.players[0].pause).not.toHaveBeenCalled()
    await h.client.pause()
    expect(h.players[0].pause).not.toHaveBeenCalled()
  })

  it('stops an inherited repeat loop but allows the user to seek back to the start', async () => {
    const h = await setup()
    await h.client.play(A)
    const p = h.players[0]
    p.current = playback(A.spotifyUri, false, 179000)
    p.emit('player_state_changed', p.current)
    await flush()
    await h.client.seek(0)
    expect(h.onEnd).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(4000)
    p.current = playback(A.spotifyUri, false, 179000)
    p.emit('player_state_changed', p.current)
    await flush()
    p.current = playback(A.spotifyUri, false, 0)
    p.emit('player_state_changed', p.current)
    await flush()
    expect(h.onEnd).toHaveBeenCalledExactlyOnceWith({ reason: 'end', track: A })
    expect(p.pause).toHaveBeenCalledTimes(1)
  })

  it('does not pause a new play initiated by an end callback', async () => {
    const h = await setup()
    await h.client.play(A)
    let replay
    h.onEnd.mockImplementationOnce(() => {
      replay = h.client.play(B)
    })
    h.players[0].current = playback(A.spotifyUri, true, 0)
    h.players[0].emit('player_state_changed', h.players[0].current)
    await flush()
    await replay
    expect(h.players[0].pause).not.toHaveBeenCalled()
    expect(h.client.getState()).toMatchObject({
      track: { title: 'B' },
      paused: false,
    })
  })

  it('guards late getCurrentState promises after selecting another track', async () => {
    const h = await setup()
    await h.client.play(A)
    const gate = deferred()
    h.players[0].getCurrentState.mockReturnValueOnce(gate.promise)
    h.players[0].emit('player_state_changed', playback())
    await h.client.play(B)
    gate.resolve(playback(A.spotifyUri, true, 0))
    await flush()
    expect(h.client.getState()).toMatchObject({
      track: { title: 'B' },
      paused: false,
    })
    expect(h.onEnd).not.toHaveBeenCalled()
  })

  it('reports autoplay failure with a retry action and no false end before start', async () => {
    const h = await setup({ autoPlay: false })
    await h.client.play(A)
    h.players[0].emit('autoplay_failed')
    await flush()
    expect(h.onError).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'gesture_required' }),
    )
    expect(h.client.getState()).toMatchObject({ paused: true, waiting: false })
    expect(h.onEnd).not.toHaveBeenCalled()
  })

  it('recreates a lost local device and ignores old device events', async () => {
    const h = await setup()
    await h.client.play(A)
    const old = h.players[0],
      late = old.listeners.get('player_state_changed')
    old.emit('not_ready', { device_id: 'browser-1' })
    expect(h.onEnd).toHaveBeenCalledWith({ reason: 'device_lost', track: A })
    await h.client.connect()
    expect(old.disconnect).toHaveBeenCalledTimes(1)
    expect(h.client.getState().deviceId).toBe('browser-2')
    await h.client.play(B)
    late(playback(A.spotifyUri, true, 0))
    await flush()
    expect(h.onEnd).toHaveBeenCalledTimes(1)
    expect(h.client.getState()).toMatchObject({
      track: { title: 'B' },
      paused: false,
    })
  })

  it('clears an authentication error and permits a fresh OAuth click', async () => {
    const h = await setup()
    await h.client.play(A)
    h.players[0].emit('authentication_error', {
      message: 'Expired authorization',
    })
    expect(h.onEnd).toHaveBeenCalledWith({ reason: 'error', track: A })
    expect(h.client.getState().deviceId).toBeNull()
    h.account.connected = false
    const playing = h.client.play(B)
    expect(h.win.open).toHaveBeenCalledTimes(1)
    await flush()
    h.account.connected = true
    h.sendLogin()
    expect(await playing).toMatchObject({ requiresGesture: true })
    expect(h.players).toHaveLength(2)
  })

  it.each([
    'spotify_reconnect_required',
    'spotify_not_connected',
    'spotify_missing_scopes',
  ])(
    'invalidates cached authorization on %s and opens login on the next click',
    async (code) => {
      const h = await setup()
      const original = h.request.getMockImplementation()
      let rejected = false
      h.request.mockImplementation((path, options) => {
        if (path === '/spotify/play' && !rejected) {
          rejected = true
          return Promise.reject(new Error(code))
        }
        return original(path, options)
      })
      await expect(h.client.play(A)).rejects.toMatchObject({ code })
      expect(h.players[0].disconnect).toHaveBeenCalledTimes(1)
      expect(h.onError).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ code }),
      )
      const reconnecting = h.client.play(B)
      expect(h.win.open).toHaveBeenCalledTimes(1)
      await flush()
      h.sendLogin()
      expect(await reconnecting).toMatchObject({ requiresGesture: true })
      expect(h.players).toHaveLength(2)
      expect(h.client.getState().deviceId).toBe('browser-2')
    },
  )

  it('does not invalidate B for an old A authorization error', async () => {
    const h = await setup()
    const original = h.request.getMockImplementation(),
      rejectedA = deferred()
    h.request.mockImplementation((path, options) => {
      if (
        path === '/spotify/play' &&
        JSON.parse(options.body).spotifyUri === A.spotifyUri
      )
        return rejectedA.promise
      return original(path, options)
    })
    const playingA = h.client.play(A)
    const rejection = expect(playingA).rejects.toThrow(
      'spotify_reconnect_required',
    )
    await flush()
    const playingB = h.client.play(B)
    rejectedA.reject(new Error('spotify_reconnect_required'))
    await rejection
    await playingB
    expect(h.onError).not.toHaveBeenCalled()
    expect(h.players[0].disconnect).not.toHaveBeenCalled()
    expect(h.win.open).not.toHaveBeenCalled()
    expect(h.client.getState()).toMatchObject({
      track: { title: 'B' },
      paused: false,
    })
  })

  it('reports local SDK account errors only once after actual playback starts', async () => {
    const h = await setup()
    await h.client.play(A)
    h.players[0].emit('account_error', { message: 'Premium required' })
    await flush()
    expect(h.onError).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        code: 'account_error',
        message: 'Premium required',
      }),
    )
    expect(h.onEnd).toHaveBeenCalledExactlyOnceWith({
      reason: 'error',
      track: A,
    })
    expect(h.players[0].pause).toHaveBeenCalledTimes(1)
  })

  it('times out a play that never actually starts and surfaces backend failures', async () => {
    const h = await setup({ autoPlay: false })
    await h.client.play(A)
    await vi.advanceTimersByTimeAsync(20000)
    expect(h.onError).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'playback_timeout' }),
    )
    expect(h.onEnd).not.toHaveBeenCalled()
    const original = h.request.getMockImplementation()
    h.request.mockImplementation((path, options) =>
      path === '/spotify/play'
        ? Promise.reject(new Error('Premium required'))
        : original(path, options),
    )
    await expect(h.client.play(A)).rejects.toThrow('Premium required')
    expect(h.onError).toHaveBeenCalledTimes(2)
  })

  it('uses seconds for seek and clamps volume, leaving seek on an external device untouched', async () => {
    const h = await setup()
    await h.client.play(A)
    await h.client.seek(12.345)
    expect(h.players[0].seek).toHaveBeenCalledWith(12345)
    await h.client.setVolume(2)
    expect(h.players[0].setVolume).toHaveBeenCalledWith(1)
    h.players[0].current = null
    await h.client.seek(30)
    expect(h.players[0].seek).toHaveBeenCalledTimes(1)
    expect(h.onEnd).toHaveBeenCalledWith({ reason: 'device_lost', track: A })
  })

  it('does not report a late volume error from A to the new B session', async () => {
    const h = await setup()
    await h.client.play(A)
    const control = deferred()
    h.players[0].setVolume.mockReturnValueOnce(control.promise)
    const changing = h.client.setVolume(0.2)
    const rejected = expect(changing).rejects.toThrow('A volume failed')
    await h.client.play(B)
    control.reject(new Error('A volume failed'))
    await rejected
    expect(h.onError).not.toHaveBeenCalled()
    expect(h.client.getState()).toMatchObject({
      track: { title: 'B' },
      paused: false,
      volume: 1,
    })
  })

  it('ignores a stale volume success without changing the new session state', async () => {
    const h = await setup()
    await h.client.play(A)
    const control = deferred()
    h.players[0].setVolume.mockReturnValueOnce(control.promise)
    const changing = h.client.setVolume(0.2)
    await h.client.play(B)
    await h.client.setVolume(0.7)
    control.resolve()
    await changing
    expect(h.client.getState().volume).toBe(0.7)
  })

  it('does not report an old failed pause after a new play is requested', async () => {
    const h = await setup()
    await h.client.play(A)
    const control = deferred()
    h.players[0].pause.mockReturnValueOnce(control.promise)
    const pausing = h.client.pause()
    const rejected = expect(pausing).rejects.toThrow('A pause failed')
    await flush()
    const playingB = h.client.play(B)
    control.reject(new Error('A pause failed'))
    await rejected
    await playingB
    expect(h.onError).not.toHaveBeenCalled()
    expect(h.client.getState()).toMatchObject({
      track: { title: 'B' },
      paused: false,
    })
  })

  it('still surfaces current-session volume and pause failures', async () => {
    const h = await setup()
    await h.client.play(A)
    h.players[0].setVolume.mockRejectedValueOnce(
      new Error('Current volume failed'),
    )
    await expect(h.client.setVolume(0.3)).rejects.toThrow(
      'Current volume failed',
    )
    h.players[0].pause.mockRejectedValueOnce(new Error('Current pause failed'))
    await expect(h.client.pause()).rejects.toThrow('Current pause failed')
    expect(h.onError.mock.calls.map(([error]) => error.message)).toEqual([
      'Current volume failed',
      'Current pause failed',
    ])
  })

  it('disconnects and removes listeners without accepting late SDK events or tokens', async () => {
    const h = await setup()
    await h.client.play(A)
    const p = h.players[0]
    const event = p.listeners.get('player_state_changed')
    const gate = deferred(),
      tokenReceived = vi.fn()
    const original = h.request.getMockImplementation()
    h.request.mockImplementation((path, options) =>
      path === '/spotify/token' ? gate.promise : original(path, options),
    )
    p.options.getOAuthToken(tokenReceived)
    await h.client.disconnect()
    gate.resolve({ accessToken: 'late-token', expiresIn: 3600 })
    event(playback())
    await flush()
    expect(tokenReceived).not.toHaveBeenCalled()
    expect(p.disconnect).toHaveBeenCalledTimes(1)
    expect(p.listeners.size).toBe(0)
    expect(h.client.getState().deviceId).toBeNull()
    expect(h.request).toHaveBeenCalledWith('/spotify/disconnect', {
      method: 'DELETE',
    })
    expect(h.onEnd).toHaveBeenCalledExactlyOnceWith({
      reason: 'disconnect',
      track: A,
    })
    h.client.dispose()
    await expect(h.client.play(B)).rejects.toMatchObject({ code: 'disposed' })
  })

  it('disconnects server authorization even when local pausing fails', async () => {
    const h = await setup()
    await h.client.play(A)
    h.players[0].pause.mockRejectedValueOnce(new Error('Local device offline'))
    await h.client.disconnect()
    expect(h.request).toHaveBeenCalledWith('/spotify/disconnect', {
      method: 'DELETE',
    })
    expect(h.players[0].disconnect).toHaveBeenCalledTimes(1)
  })
})

describe('Spotify SDK script loader', () => {
  it('loads one official script and shares readiness across callers', async () => {
    const doc = document.implementation.createHTMLDocument('sdk-test')
    const win = { onSpotifyWebPlaybackSDKReady: vi.fn() }
    const previous = win.onSpotifyWebPlaybackSDKReady
    const first = loadSpotifySdk(win, doc),
      second = loadSpotifySdk(win, doc)
    expect(first).toBe(second)
    expect(doc.querySelectorAll('script')).toHaveLength(1)
    expect(doc.querySelector('script').src).toBe(
      'https://sdk.scdn.co/spotify-player.js',
    )
    win.Spotify = { Player: function Player() {} }
    win.onSpotifyWebPlaybackSDKReady()
    expect(await first).toBe(win.Spotify)
    expect(previous).toHaveBeenCalledTimes(1)
    expect(win.onSpotifyWebPlaybackSDKReady).toBe(previous)
  })
  it('cleans a failed script and allows a retry', async () => {
    const doc = document.implementation.createHTMLDocument('sdk-retry')
    const win = {}
    const first = loadSpotifySdk(win, doc)
    doc.querySelector('script').dispatchEvent(new Event('error'))
    await expect(first).rejects.toMatchObject({ code: 'sdk_load_failed' })
    expect(doc.querySelectorAll('script')).toHaveLength(0)
    const retry = loadSpotifySdk(win, doc)
    win.Spotify = { Player: function Player() {} }
    win.onSpotifyWebPlaybackSDKReady()
    expect(await retry).toBe(win.Spotify)
  })
})
