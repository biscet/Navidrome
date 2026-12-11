import { useEffect } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { Provider } from 'react-redux'
import { createStore } from 'redux'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PlaybackProvider, usePlayback } from './PlaybackContext'
import { setVolume } from '../actions'
import { playerReducer } from '../reducers/playerReducer'
import { previewBlob } from '../discovery/api'

vi.mock('../discovery/api', () => ({
  previewBlob: vi.fn(),
  discoveryRequest: vi.fn(),
}))

const sdk = vi.hoisted(() => ({ options: null, client: null }))
vi.mock('../spotify/client', () => ({
  createSpotifyClient: (options) => {
    sdk.options = options
    return sdk.client
  },
}))
const track = {
  id: 'found',
  title: 'Spotify discovery',
  artist: 'External artist',
  duration: 210,
  spotifyUrl: 'https://open.spotify.com/track/1234567890123456789012',
}
const library = {
  uuid: 'occurrence-2',
  trackId: 'library-song',
  name: 'Library song',
  singer: 'Library artist',
  duration: 180,
  cover: '',
  song: { album: 'Album' },
}
let playback
let handlers
function Bridge({ audio }) {
  playback = usePlayback()
  useEffect(() => playback.registerAudio(audio), [audio])
  return null
}
function mount(queue = [library]) {
  const audio = Object.assign(new EventTarget(), {
    paused: false,
    currentTime: 57,
    duration: 180,
    volume: 0.36,
    src: '/rest/stream?library',
    pause: vi.fn(function () {
      this.paused = true
      this.dispatchEvent(new Event('pause'))
    }),
    togglePlay: vi.fn(function () {
      this.paused = !this.paused
      this.dispatchEvent(new Event(this.paused ? 'pause' : 'play'))
    }),
    playNext: vi.fn(),
    playPrev: vi.fn(),
    playByIndex: vi.fn(),
  })
  const initial = {
    queue,
    current: queue[0] || {},
    savedPlayIndex: 0,
    volume: 0.6,
    shuffle: true,
    repeat: 'all',
    smart: true,
  }
  const store = createStore((root = { player: initial }, action) => ({
    player: playerReducer(root.player, action),
  }))
  render(
    <Provider store={store}>
      <PlaybackProvider>
        <Bridge audio={audio} />
      </PlaybackProvider>
    </Provider>,
  )
  return { audio, store }
}
async function startSpotify() {
  await act(async () => {
    await playback.spotifyPlayback.play(track)
  })
  act(() =>
    sdk.options.onState({
      track,
      paused: false,
      waiting: false,
      elapsed: 8,
      duration: 210,
      volume: 0.4,
    }),
  )
}
beforeEach(() => {
  localStorage.setItem('token', 'initial-token')
  localStorage.setItem('userId', 'listener')
  previewBlob.mockResolvedValue(new Blob(['preview']))
  vi.stubGlobal('URL', class extends URL {})
  URL.createObjectURL = vi.fn(() => 'blob:preview')
  URL.revokeObjectURL = vi.fn()
  vi.stubGlobal(
    'Audio',
    class extends EventTarget {
      currentTime = 0
      duration = 30
      volume = 0.36
      paused = true
      play = vi.fn(async () => {
        this.paused = false
        this.dispatchEvent(new Event('playing'))
      })
      pause = vi.fn(() => {
        this.paused = true
        this.dispatchEvent(new Event('pause'))
      })
      removeAttribute() {}
      load() {}
    },
  )
  handlers = {}
  Object.defineProperty(navigator, 'mediaSession', {
    configurable: true,
    value: {
      setActionHandler: (action, fn) => {
        handlers[action] = fn
      },
      setPositionState: vi.fn(),
    },
  })
  vi.stubGlobal(
    'MediaMetadata',
    class {
      constructor(value) {
        Object.assign(this, value)
      }
    },
  )
  sdk.client = {
    status: vi.fn().mockResolvedValue({ configured: true, connected: true }),
    play: vi.fn(async (t) => {
      sdk.options.onBeforePlay(t)
      return { started: true }
    }),
    pause: vi.fn().mockResolvedValue(),
    seek: vi.fn().mockResolvedValue(),
    setVolume: vi.fn().mockResolvedValue(),
    dispose: vi.fn(),
    disconnect: vi.fn().mockResolvedValue(),
  }
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.unstubAllGlobals()
  delete navigator.mediaSession
})

describe('shared player volume', () => {
  it.each([
    {
      transition: 'pause',
      samples: [
        [0.25, false, 'volumechange'],
        [0.09, false, 'timeupdate'],
        [0, true, 'pause'],
        [0.36, true, 'volumechange'],
      ],
    },
    {
      transition: 'resume',
      samples: [
        [0, true, 'volumechange'],
        [0.04, false, 'play'],
        [0.09, false, 'waiting'],
        [0.25, false, 'timeupdate'],
        [0.36, false, 'playing'],
      ],
    },
    {
      transition: 'rapid pause and resume',
      samples: [
        [0.16, false, 'volumechange'],
        [0.04, false, 'timeupdate'],
        [0.09, false, 'volumechange'],
        [0.25, false, 'playing'],
        [0.36, false, 'volumechange'],
      ],
    },
  ])('keeps the chosen volume during $transition fades', ({ samples }) => {
    const { audio, store } = mount()
    for (const [volume, paused, event] of samples) {
      act(() => {
        audio.volume = volume
        audio.paused = paused
        audio.dispatchEvent(new Event(event))
      })
      expect(playback.media.volume).toBe(0.6)
      expect(playback.libraryMedia.volume).toBe(0.6)
      expect(playback.media.paused).toBe(paused)
      expect(store.getState().player.volume).toBe(0.6)
    }
  })

  it('shows volume changes, mute and unmute reported by the audio engine', () => {
    const { audio, store } = mount()
    // Player persists normal volume changes through the engine callback.
    audio.addEventListener('volumechange', () => {
      store.dispatch(setVolume(Math.sqrt(audio.volume)))
    })
    for (const value of [0.4, 0, 0.6]) {
      act(() => {
        playback.volume(value)
        audio.dispatchEvent(new Event('volumechange'))
      })
      expect(audio.volume).toBeCloseTo(value ** 2)
      expect(playback.media.volume).toBeCloseTo(value)
      expect(playback.libraryMedia.volume).toBeCloseTo(value)
      expect(store.getState().player.volume).toBeCloseTo(value)
    }
  })

  it('keeps a slider change made during the pause fade after the engine restores it', async () => {
    const { audio, store } = mount()
    audio.addEventListener('volumechange', () => {
      store.dispatch(setVolume(Math.sqrt(audio.volume)))
    })
    act(() => {
      playback.volume(0.6)
      audio.dispatchEvent(new Event('volumechange'))
    })
    act(() => {
      audio.pause()
    })
    await act(async () => {})
    // The engine is fading out: its slider state is frozen at 0.6.
    act(() => {
      playback.volume(0.8)
    })
    expect(audio.volume).toBeCloseTo(0.64)
    // The fade completes: the engine restores its frozen pre-fade level.
    act(() => {
      audio.volume = 0.36
    })
    expect(audio.volume).toBeCloseTo(0.36)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 260))
    })
    expect(audio.volume).toBeCloseTo(0.64)
    act(() => {
      audio.dispatchEvent(new Event('volumechange'))
    })
    expect(store.getState().player.volume).toBeCloseTo(0.8)
    expect(playback.media.volume).toBeCloseTo(0.8)
  })
})

describe('shared player external listening', () => {
  const startExternal = async (kind, selected) => {
    const transport =
      kind === 'preview' ? 'discoveryPreview' : 'spotifyPlayback'
    await act(async () => {
      await playback[transport].play(selected)
      if (kind === 'spotify')
        sdk.options.onState({
          paused: false,
          waiting: false,
          elapsed: 0,
          duration: selected.duration,
        })
    })
  }

  it.each(['preview', 'spotify'])(
    'keeps %s playing through routine JWT renewal and starts the next discovery',
    async (kind) => {
      const { audio, store } = mount()
      const before = store.getState().player
      await startExternal(kind, track)
      act(() => {
        // Native API responses rotate the token without changing the account.
        localStorage.setItem('token', 'renewed-token')
        store.dispatch({ type: 'API_RESPONSE' })
      })
      expect(sdk.client.dispose).not.toHaveBeenCalled()
      expect(playback.externalSource).toBe(kind)
      expect(playback.current.name).toBe(track.title)
      const next = { ...track, id: 'next', title: 'Next discovery' }
      await startExternal(kind, next)
      expect(playback.externalSource).toBe(kind)
      expect(playback.current.name).toBe(next.title)
      expect(playback.media.paused).toBe(false)
      expect(audio).toMatchObject({ paused: true, currentTime: 57 })
      expect(store.getState().player).toBe(before)
      expect(audio.togglePlay).not.toHaveBeenCalled()
    },
  )

  it.each(['preview', 'spotify'])(
    'does not cancel a pending %s switch when the library toolbar refreshes the JWT',
    async (kind) => {
      const { store } = mount()
      await startExternal(kind, track)
      let resolve
      const pending = new Promise((done) => {
        resolve = done
      })
      if (kind === 'preview') previewBlob.mockReturnValueOnce(pending)
      else sdk.client.play.mockReturnValueOnce(pending)
      const transport =
        kind === 'preview' ? 'discoveryPreview' : 'spotifyPlayback'
      const next = { ...track, id: 'next', title: 'Next discovery' }
      let switching
      act(() => {
        switching = playback[transport].play(next)
      })
      act(() => {
        localStorage.setItem('token', 'toolbar-renewed-token')
        store.dispatch({ type: 'API_RESPONSE' })
      })
      await act(async () => {
        resolve(
          kind === 'preview' ? new Blob(['next preview']) : { started: true },
        )
        await switching
        if (kind === 'spotify')
          sdk.options.onState({
            paused: false,
            waiting: false,
            elapsed: 0,
            duration: 210,
          })
      })
      expect(playback.externalSource).toBe(kind)
      expect(playback.current.name).toBe(next.title)
      expect(playback.media.paused).toBe(false)
      expect(sdk.client.dispose).not.toHaveBeenCalled()
    },
  )

  it.each(['preview', 'spotify'])(
    'stops %s on account changes and logout',
    async (kind) => {
      const { store } = mount()
      await startExternal(kind, track)
      act(() => {
        localStorage.setItem('userId', 'another-listener')
        localStorage.setItem('token', 'another-account-token')
        store.dispatch({ type: 'API_RESPONSE' })
      })
      expect(playback.externalActive).toBe(false)
      expect(sdk.client.dispose).toHaveBeenCalledTimes(1)
      await startExternal(kind, track)
      act(() => {
        localStorage.setItem('token', '')
        store.dispatch({ type: 'LOGOUT' })
      })
      expect(playback.externalActive).toBe(false)
      expect(sdk.client.dispose).toHaveBeenCalledTimes(2)
    },
  )

  it('overlays the actual Spotify track then restores the same occurrence and position paused', async () => {
    const { audio, store } = mount()
    const before = store.getState().player
    await startSpotify()
    expect(playback.current.name).toBe(track.title)
    expect(playback.libraryCurrent).toBe(library)
    expect(playback.audio).toBe(audio)
    expect(playback.media.volume).toBe(0.4)
    expect(playback.libraryMedia.volume).toBe(0.6)
    expect(audio.paused).toBe(true)
    expect(navigator.mediaSession.metadata.title).toBe(track.title)
    act(() => playback.toggle())
    expect(playback.current).toBe(library)
    expect(playback.media).toMatchObject({
      paused: true,
      elapsed: 57,
      volume: 0.6,
    })
    expect(navigator.mediaSession.metadata.title).toBe(library.name)
    expect(navigator.mediaSession.playbackState).toBe('paused')
    expect(store.getState().player).toBe(before)
    expect(audio.togglePlay).not.toHaveBeenCalled()
  })
  it('routes seeking, volume and OS pause to Spotify and guards queue controls', async () => {
    const { audio, store } = mount()
    const before = store.getState().player
    await startSpotify()
    act(() => {
      playback.seek(42)
      playback.volume(0.7)
      playback.next()
      playback.previous()
      playback.toggleShuffle()
      playback.cycleRepeat()
      playback.toggleSmart()
    })
    expect(sdk.client.seek).toHaveBeenCalledWith(42)
    expect(sdk.client.setVolume).toHaveBeenCalledWith(0.7)
    expect(audio.currentTime).toBe(57)
    expect(audio.volume).toBe(0.36)
    expect(audio.playNext).not.toHaveBeenCalled()
    expect(audio.playPrev).not.toHaveBeenCalled()
    expect(store.getState().player).toBe(before)
    act(() => handlers.pause())
    expect(playback.current).toBe(library)
    expect(audio.paused).toBe(true)
    act(() => handlers.play())
    expect(audio.togglePlay).toHaveBeenCalledOnce()
    expect(audio.paused).toBe(false)
  })
  it('allows explicit library resume immediately after stopping external listening in one click', async () => {
    const { audio } = mount()
    await startSpotify()
    act(() => {
      playback.spotifyPlayback.stop()
      playback.toggle()
    })
    expect(audio.togglePlay).toHaveBeenCalledOnce()
    expect(playback.current).toBe(library)
    expect(audio.paused).toBe(false)
  })
  it('shows Spotify with an empty library queue and clears it on track end', async () => {
    const { store } = mount([])
    await startSpotify()
    expect(playback.ready).toBe(true)
    expect(playback.current.name).toBe(track.title)
    act(() => sdk.options.onEnd({ reason: 'ended', track }))
    expect(playback.ready).toBe(false)
    expect(playback.current).toEqual({})
    expect(store.getState().player.queue).toEqual([])
  })
  it('a new explicit library play cancels the external session without pausing the chosen library track', async () => {
    const { audio } = mount()
    await startSpotify()
    act(() => {
      audio.paused = false
      audio.dispatchEvent(new Event('play'))
    })
    expect(playback.externalActive).toBe(false)
    expect(audio.paused).toBe(false)
    expect(sdk.client.pause).toHaveBeenCalledOnce()
  })
})
