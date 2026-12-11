import { createAudition } from './audition'

const A = {
  id: 'a',
  title: 'Quiet A',
  artist: 'Artist A',
  artwork: '/a.jpg',
  previewUrl: '/preview/a',
  previewSeconds: 20,
  duration: 240,
  spotifyUrl: 'https://open.spotify.com/track/1234567890123456789012',
}
const B = {
  ...A,
  id: 'b',
  title: 'Bright B',
  previewUrl: '/preview/b',
  previewSeconds: 45,
}
const deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}
const flush = async () => {
  for (let i = 0; i < 15; i += 1) await Promise.resolve()
}

class MockAudio {
  constructor() {
    this.currentTime = 0
    this.duration = 60
    this.volume = 0.25
    this.paused = true
    this.src = ''
    this.listeners = new Map()
    this.play = vi.fn(async () => {
      this.paused = false
      this.emit('playing')
    })
    this.pause = vi.fn(() => {
      this.paused = true
      this.emit('pause')
    })
    this.removeAttribute = vi.fn((attribute) => {
      if (attribute === 'src') this.src = ''
    })
    this.load = vi.fn()
  }
  addEventListener(type, callback) {
    if (!this.listeners.has(type)) this.listeners.set(type, [])
    this.listeners.get(type).push(callback)
  }
  emit(type) {
    this.listeners.get(type)?.forEach((callback) => callback())
  }
}

function harness() {
  const library = {
    currentTime: 87.25,
    volume: 0.36,
    paused: false,
    src: '/rest/stream/library-original',
    occurrence: 'queue-occurrence-2',
    queue: ['first', 'second', 'first'],
    pause: vi.fn(() => {
      library.paused = true
    }),
    play: vi.fn(),
    playByIndex: vi.fn(),
    playNext: vi.fn(),
    playPrev: vi.fn(),
  }
  const clips = [],
    changes = []
  const fetchPreview = vi
    .fn()
    .mockResolvedValue(new Blob(['encoded-audio'], { type: 'audio/mpeg' }))
  const makeAudio = vi.fn(() => {
    const audio = new MockAudio()
    clips.push(audio)
    return audio
  })
  const sdk = {
    status: vi.fn().mockResolvedValue({ configured: true, connected: true }),
    login: vi.fn().mockResolvedValue({ requiresGesture: true }),
    play: vi.fn().mockResolvedValue({ started: true }),
    pause: vi.fn().mockResolvedValue(undefined),
    seek: vi.fn().mockResolvedValue(undefined),
    setVolume: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn().mockResolvedValue(undefined),
    dispose: vi.fn(),
  }
  let callbacks
  const spotifyFactory = vi.fn((options) => {
    callbacks = options
    return sdk
  })
  const request = vi.fn()
  const client = createAudition({
    getLibraryAudio: () => library,
    onChange: (change) => changes.push(change),
    fetchPreview,
    makeAudio,
    spotifyFactory,
    request,
  })
  const actualSpotify = (track = A, overrides = {}) =>
    callbacks.onState({
      track,
      paused: false,
      waiting: false,
      elapsed: 12,
      duration: track.duration,
      volume: 0.6,
      deviceId: 'browser-local',
      ...overrides,
    })
  return {
    client,
    library,
    clips,
    changes,
    fetchPreview,
    makeAudio,
    sdk,
    spotifyFactory,
    callbacks,
    request,
    actualSpotify,
    latest: () => changes.at(-1),
  }
}

describe('temporary audition beside the preserved library player', () => {
  let h
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('URL', class extends URL {})
    URL.createObjectURL = vi.fn(
      () => `blob:preview-${URL.createObjectURL.mock.calls.length}`,
    )
    URL.revokeObjectURL = vi.fn()
    h = harness()
  })
  afterEach(() => {
    h.client.dispose()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })
  const expectLibraryPreserved = () => {
    expect(h.library).toMatchObject({
      currentTime: 87.25,
      src: '/rest/stream/library-original',
      occurrence: 'queue-occurrence-2',
      queue: ['first', 'second', 'first'],
    })
    expect(h.library.play).not.toHaveBeenCalled()
    expect(h.library.playByIndex).not.toHaveBeenCalled()
    expect(h.library.playNext).not.toHaveBeenCalled()
    expect(h.library.playPrev).not.toHaveBeenCalled()
  }

  it('pauses the library only when preview audio is ready, then restores its paused position', async () => {
    const download = deferred()
    h.fetchPreview.mockReturnValueOnce(download.promise)
    const playing = h.client.playPreview(A)
    expect(h.latest()).toMatchObject({
      active: null,
      preview: { id: 'a', loading: true },
    })
    expect(h.library.pause).not.toHaveBeenCalled()
    download.resolve(new Blob(['audio']))
    await playing
    expect(h.library.pause).toHaveBeenCalledTimes(1)
    expect(h.library.pause.mock.invocationCallOrder[0]).toBeLessThan(
      h.clips[0].play.mock.invocationCallOrder[0],
    )
    expect(h.latest()).toMatchObject({
      active: {
        kind: 'preview',
        track: {
          uuid: 'audition:preview:a',
          name: 'Quiet A',
          singer: 'Artist A',
          cover: '/a.jpg',
        },
        media: { paused: false, elapsed: 0, duration: 20, volume: 0.6 },
      },
    })
    h.client.stopPreview()
    expect(h.latest()).toMatchObject({
      active: null,
      preview: { id: null, loading: false },
    })
    expect(h.library.paused).toBe(true)
    expectLibraryPreserved()
    expect(h.clips[0].pause).toHaveBeenCalledTimes(1)
    expect(h.clips[0].removeAttribute).toHaveBeenCalledWith('src')
    expect(h.clips[0].load).toHaveBeenCalledTimes(1)
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith(
      'blob:preview-1',
    )
    expect(h.fetchPreview.mock.calls[0][1].aborted).toBe(true)
  })

  it('limits declared previews to 30 seconds and stops on the playback boundary', async () => {
    await h.client.playPreview(B)
    expect(h.latest().active.media.duration).toBe(30)
    h.clips[0].currentTime = 29.5
    h.clips[0].emit('timeupdate')
    expect(h.latest().preview.elapsed).toBe(29.5)
    h.clips[0].currentTime = 30
    h.clips[0].emit('timeupdate')
    expect(h.latest().active).toBeNull()
    expect(h.client.isActive()).toBe(false)
    expectLibraryPreserved()
  })

  it('also stops the preview by its elapsed time limit without timeupdate events', async () => {
    await h.client.playPreview(A)
    await vi.advanceTimersByTimeAsync(20499)
    expect(h.client.isActive()).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(h.client.isActive()).toBe(false)
    expect(h.clips[0].pause).toHaveBeenCalledTimes(1)
    expectLibraryPreserved()
  })

  it.each(['ended', 'pause'])(
    'releases a preview on %s without resuming or advancing the library',
    async (event) => {
      await h.client.playPreview(A)
      h.clips[0].emit(event)
      expect(h.latest()).toMatchObject({
        active: null,
        preview: { id: null, error: '' },
      })
      expect(h.library.paused).toBe(true)
      expectLibraryPreserved()
    },
  )

  it('surfaces decoder and playback errors and revokes the preview blob', async () => {
    await h.client.playPreview(A)
    h.clips[0].emit('error')
    expect(h.latest()).toMatchObject({
      active: null,
      preview: {
        id: null,
        loading: false,
        error: 'Превью недоступно. Попробуйте другую запись.',
      },
    })
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1)
    expectLibraryPreserved()
    h.makeAudio.mockImplementationOnce(() => {
      const audio = new MockAudio()
      audio.play.mockRejectedValueOnce(new Error('Autoplay denied'))
      h.clips.push(audio)
      return audio
    })
    await h.client.playPreview(B)
    expect(h.latest()).toMatchObject({
      active: null,
      preview: { loading: false, error: 'Autoplay denied' },
    })
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2)
  })

  it('cancels a download and ignores a late successful response without creating audio', async () => {
    const download = deferred()
    h.fetchPreview.mockReturnValueOnce(download.promise)
    const playing = h.client.playPreview(A)
    const signal = h.fetchPreview.mock.calls[0][1]
    h.client.stopPreview()
    expect(signal.aborted).toBe(true)
    download.resolve(new Blob(['late-audio']))
    await playing
    expect(h.makeAudio).not.toHaveBeenCalled()
    expect(h.latest().active).toBeNull()
    expect(h.library.pause).not.toHaveBeenCalled()
    expect(h.library.paused).toBe(false)
    expectLibraryPreserved()
  })

  it('keeps a playing library untouched when preview loading fails before audio is ready', async () => {
    h.fetchPreview.mockRejectedValueOnce(new Error('Preview unavailable'))
    await h.client.playPreview(A)
    expect(h.latest()).toMatchObject({
      active: null,
      preview: { error: 'Preview unavailable' },
    })
    expect(h.library.pause).not.toHaveBeenCalled()
    expect(h.library.paused).toBe(false)
  })

  it('keeps preview B when cancelled preview A fails or emits late media events', async () => {
    await h.client.playPreview(A)
    const old = h.clips[0]
    await h.client.playPreview(B)
    old.emit('ended')
    old.emit('error')
    old.currentTime = 99
    old.emit('timeupdate')
    expect(h.latest()).toMatchObject({
      active: { track: { name: 'Bright B' } },
      preview: { id: 'b', error: '' },
    })
    const late = deferred()
    h.fetchPreview.mockReturnValueOnce(late.promise)
    const a = h.client.playPreview(A)
    await h.client.playPreview(B)
    late.reject(new Error('A failed after B started'))
    await a
    expect(h.latest()).toMatchObject({
      active: { track: { name: 'Bright B' } },
      preview: { id: 'b', error: '' },
    })
  })

  it('passes Spotify login through synchronously and keeps the library visible during setup', async () => {
    const login = deferred()
    h.sdk.login.mockReturnValueOnce(login.promise)
    const loggingIn = h.client.loginSpotify()
    expect(h.sdk.login).toHaveBeenCalledTimes(1)
    expect(h.latest()).toMatchObject({
      active: null,
      spotify: { loading: true },
    })
    expect(h.library.pause).not.toHaveBeenCalled()
    login.resolve({ requiresGesture: true })
    await loggingIn
    expect(h.latest()).toMatchObject({
      active: null,
      spotify: {
        loading: false,
        connected: true,
        error: 'Spotify подключён — нажмите Play.',
      },
    })
    expectLibraryPreserved()
  })

  it('does not pause or replace the library on an SDK preparation result', async () => {
    h.sdk.play.mockResolvedValueOnce({ started: false, requiresGesture: true })
    const playing = h.client.playSpotify(A)
    expect(h.sdk.play).toHaveBeenCalledWith(A)
    expect(h.latest().active).toBeNull()
    await playing
    expect(h.latest()).toMatchObject({
      active: null,
      spotify: {
        id: null,
        loading: false,
        connected: true,
        error: 'Spotify готов — нажмите Play ещё раз.',
      },
    })
    expect(h.library.pause).not.toHaveBeenCalled()
    expectLibraryPreserved()
  })

  it('keeps the library playing when Spotify setup is cancelled before onBeforePlay', async () => {
    const setup = deferred()
    h.sdk.play.mockReturnValueOnce(setup.promise)
    const playing = h.client.playSpotify(A)
    h.client.stopSpotify()
    setup.resolve({ cancelled: true })
    await playing
    expect(h.library.pause).not.toHaveBeenCalled()
    expect(h.library.paused).toBe(false)
    expect(h.latest().active).toBeNull()
  })

  it('keeps the library playing when Spotify refuses setup before onBeforePlay', async () => {
    h.sdk.play.mockRejectedValueOnce(new Error('Premium required'))
    await h.client.playSpotify(A)
    expect(h.latest()).toMatchObject({
      active: null,
      spotify: { loading: false, error: 'Premium required' },
    })
    expect(h.library.pause).not.toHaveBeenCalled()
    expect(h.library.paused).toBe(false)
  })

  it('pauses at onBeforePlay and displays Spotify only after actual unpaused SDK state', async () => {
    const command = deferred()
    h.sdk.play.mockReturnValueOnce(command.promise)
    const playing = h.client.playSpotify(A)
    expect(h.library.pause).not.toHaveBeenCalled()
    h.callbacks.onState({ track: A, paused: true, waiting: true, elapsed: 0 })
    expect(h.latest().active).toBeNull()
    h.callbacks.onBeforePlay(A)
    expect(h.library.pause).toHaveBeenCalledTimes(1)
    expect(h.latest().active).toBeNull()
    command.resolve({ started: true })
    await playing
    expect(h.latest().active).toBeNull()
    h.actualSpotify()
    expect(h.latest()).toMatchObject({
      active: {
        kind: 'spotify',
        track: {
          uuid: 'audition:spotify:a',
          externalSource: 'spotify',
          name: A.title,
        },
        media: {
          paused: false,
          waiting: false,
          elapsed: 12,
          duration: 240,
          volume: 0.6,
        },
      },
    })
    expect(h.client.isActive()).toBe(true)
    expectLibraryPreserved()
  })

  it.each(['pause', 'end', 'device_lost'])(
    'restores the paused library after actual Spotify %s',
    async (reason) => {
      await h.client.playSpotify(A)
      h.callbacks.onBeforePlay(A)
      h.actualSpotify()
      h.callbacks.onEnd({ reason, track: A })
      expect(h.latest()).toMatchObject({
        active: null,
        spotify: { id: null, loading: false },
      })
      expect(h.sdk.pause).toHaveBeenCalledTimes(1)
      expect(h.library.paused).toBe(true)
      expectLibraryPreserved()
    },
  )

  it('preserves the SDK error explanation across paused state, end(error), then onError', async () => {
    await h.client.playSpotify(A)
    h.callbacks.onBeforePlay(A)
    h.actualSpotify()
    h.callbacks.onState({
      track: A,
      paused: true,
      waiting: false,
      elapsed: 12,
      duration: 240,
      volume: 0.6,
    })
    h.callbacks.onEnd({ reason: 'error', track: A })
    expect(h.sdk.pause).not.toHaveBeenCalled()
    h.callbacks.onError(new Error('Spotify could not decode this track'))
    expect(h.latest()).toMatchObject({
      active: null,
      spotify: {
        id: null,
        loading: false,
        error: 'Spotify could not decode this track',
      },
    })
    expect(h.sdk.pause).toHaveBeenCalledTimes(1)
    expect(h.library.paused).toBe(true)
    expectLibraryPreserved()
  })

  it.each(['preview', 'spotify'])(
    'prefers the library engine pauseForAudition hook before %s starts',
    async (kind) => {
      h.library.pauseForAudition = vi.fn(() => {
        h.library.paused = true
      })
      if (kind === 'preview') await h.client.playPreview(A)
      else {
        await h.client.playSpotify(A)
        expect(h.library.pauseForAudition).not.toHaveBeenCalled()
        h.callbacks.onBeforePlay(A)
        h.actualSpotify()
      }
      expect(h.library.pauseForAudition).toHaveBeenCalledTimes(1)
      expect(h.library.pause).not.toHaveBeenCalled()
      expect(h.library.paused).toBe(true)
      if (kind === 'preview')
        expect(
          h.library.pauseForAudition.mock.invocationCallOrder[0],
        ).toBeLessThan(h.clips[0].play.mock.invocationCallOrder[0])
      h.client.stop()
      expect(h.latest().active).toBeNull()
      expectLibraryPreserved()
    },
  )

  it('rejects a cancelled onBeforePlay and ignores a late Spotify error while preview owns audio', async () => {
    await h.client.playSpotify(A)
    await h.client.playPreview(B)
    expect(() => h.callbacks.onBeforePlay(A)).toThrow('Прослушивание отменено.')
    h.callbacks.onError(new Error('Old Spotify token error'))
    h.callbacks.onEnd({ reason: 'error', track: A })
    h.actualSpotify()
    expect(h.latest()).toMatchObject({
      active: { kind: 'preview', track: { name: 'Bright B' } },
      preview: { id: 'b', error: '' },
    })
  })

  it('switches Spotify A to B and ignores A command rejection after B starts', async () => {
    const commandA = deferred()
    h.sdk.play.mockReturnValueOnce(commandA.promise)
    const a = h.client.playSpotify(A)
    h.callbacks.onBeforePlay(A)
    h.actualSpotify(A)
    const b = h.client.playSpotify(B)
    expect(h.sdk.play).toHaveBeenLastCalledWith(B)
    expect(() => h.callbacks.onBeforePlay(A)).toThrow('Прослушивание отменено.')
    h.callbacks.onBeforePlay(B)
    h.actualSpotify(B)
    await b
    commandA.reject(new Error('Late old play rejection'))
    await a
    expect(h.latest()).toMatchObject({
      active: { kind: 'spotify', track: { name: 'Bright B' } },
      spotify: { id: 'b', error: '' },
    })
    expectLibraryPreserved()
  })

  it('waits for Spotify pause to complete before starting a ready preview', async () => {
    await h.client.playSpotify(A)
    h.callbacks.onBeforePlay(A)
    h.actualSpotify()
    const pausing = deferred()
    h.sdk.pause.mockReturnValueOnce(pausing.promise)
    const preview = h.client.playPreview(B)
    await flush()
    expect(h.sdk.pause).toHaveBeenCalledTimes(1)
    expect(h.clips).toHaveLength(1)
    expect(h.clips[0].play).not.toHaveBeenCalled()
    expect(h.latest().active).toBeNull()
    pausing.resolve()
    await preview
    expect(h.clips[0].play).toHaveBeenCalledTimes(1)
    expect(h.latest().active.kind).toBe('preview')
  })

  it('lets intentional library playback dismiss the audition without pausing the library again', async () => {
    await h.client.playPreview(A)
    h.library.pause.mockClear()
    h.library.paused = false
    h.client.libraryStarted()
    expect(h.latest().active).toBeNull()
    expect(h.library.pause).not.toHaveBeenCalled()
    expect(h.library.paused).toBe(false)
    expectLibraryPreserved()
  })

  it('keeps an in-flight Spotify status refresh when idle libraryStarted is a no-op', async () => {
    const response = deferred()
    h.sdk.status.mockReturnValueOnce(response.promise)
    const refreshing = h.client.refreshSpotify()
    h.client.libraryStarted()
    expect(h.changes).toHaveLength(0)
    response.resolve({ configured: true, connected: true })
    await refreshing
    expect(h.latest()).toMatchObject({
      active: null,
      spotify: { configured: true, connected: true },
    })
    expect(h.sdk.pause).not.toHaveBeenCalled()
    expect(h.library.pause).not.toHaveBeenCalled()
  })

  it('routes seek and volume to the current external source only', async () => {
    await h.client.playPreview(A)
    h.client.seek(99)
    expect(h.clips[0].currentTime).toBe(20)
    h.client.volume(0.4)
    expect(h.clips[0].volume).toBeCloseTo(0.16)
    expect(h.sdk.seek).not.toHaveBeenCalled()
    await h.client.playSpotify(B)
    h.actualSpotify(B)
    h.client.seek(18)
    h.client.volume(0.3)
    expect(h.sdk.seek).toHaveBeenCalledWith(18)
    expect(h.sdk.setVolume).toHaveBeenCalledWith(0.3)
    expectLibraryPreserved()
  })

  it.each(['seek', 'volume'])(
    'ignores a late Spotify %s rejection from the previous audition',
    async (operation) => {
      await h.client.playSpotify(A)
      h.callbacks.onBeforePlay(A)
      h.actualSpotify(A)
      const oldControl = deferred()
      h.sdk[
        operation === 'volume' ? 'setVolume' : operation
      ].mockReturnValueOnce(oldControl.promise)
      h.client[operation](operation === 'volume' ? 0.4 : 18)
      await h.client.playSpotify(B)
      h.callbacks.onBeforePlay(B)
      h.actualSpotify(B)
      oldControl.reject(new Error('Old device control failed'))
      await flush()
      expect(h.latest()).toMatchObject({
        active: { kind: 'spotify', track: { name: 'Bright B' } },
        spotify: { id: 'b', error: '' },
      })
    },
  )

  it('disposes a pending preview without accepting late bytes or status updates', async () => {
    const download = deferred(),
      status = deferred()
    h.fetchPreview.mockReturnValueOnce(download.promise)
    h.sdk.status.mockReturnValueOnce(status.promise)
    const playing = h.client.playPreview(A),
      refreshing = h.client.refreshSpotify()
    h.client.dispose()
    const emitted = h.changes.length
    download.resolve(new Blob(['late']))
    status.resolve({ configured: true, connected: true })
    await Promise.all([playing, refreshing])
    expect(h.makeAudio).not.toHaveBeenCalled()
    expect(h.changes).toHaveLength(emitted)
    expect(h.sdk.dispose).toHaveBeenCalledTimes(1)
    expectLibraryPreserved()
  })
})
