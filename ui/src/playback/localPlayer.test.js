import { describe, expect, it, vi } from 'vitest'
import {
  buildState,
  createCommandApplier,
  indexOfTrackId,
  interpolatedElapsed,
  remoteDisplay,
} from './localPlayer'

const queue = [
  { uuid: 'u-a', trackId: 'a', name: 'A', singer: 'S', song: { album: 'Al', artist: 'S', title: 'A' }, cover: 'x', duration: 100 },
  { uuid: 'u-b', trackId: 'b', name: 'B', singer: 'S', song: {}, cover: 'y', duration: 200, isRadio: false },
]
const current = { uuid: 'u-a', trackId: 'a', name: 'A', singer: 'S' }

describe('buildState', () => {
  it('reports null when there is no queue and no current track', () => {
    expect(buildState({ state: { queue: [] }, media: { paused: true }, current: {} })).toBeNull()
  })

  it('maps a playing local player to the wire state', () => {
    const st = buildState({
      state: { queue, savedPlayIndex: 1, shuffle: true, repeat: 'one', volume: 0.5 },
      media: { paused: false, elapsed: 42, duration: 100 },
      current,
    })
    expect(st.status).toBe('playing')
    expect(st.position).toBe(42)
    expect(st.duration).toBe(100)
    expect(st.queue).toHaveLength(2)
    expect(st.queue[0].trackId).toBe('a')
    expect(st.queue[1].isRadio).toBe(false)
    expect(st.queueIndex).toBe(1)
    expect(st.shuffle).toBe(true)
    expect(st.repeat).toBe('one')
    expect(st.volume).toBe(0.5)
    expect(st.track.trackId).toBe('a')
  })

  it('keeps transport controls live when a queue exceeds the server limit', () => {
    const st = buildState({
      state: { queue: Array(301).fill(current), savedPlayIndex: 300 },
      media: { paused: false },
      current,
    })
    expect(st).toMatchObject({
      status: 'playing', track: { trackId: 'a' }, queue: [], queueIndex: 0,
    })
  })

  it('reports paused and buffering correctly', () => {
    expect(
      buildState({ state: { queue }, media: { paused: true, elapsed: 0, duration: 0 }, current })
        .status,
    ).toBe('paused')
    expect(
      buildState({ state: { queue }, media: { paused: false, waiting: true, elapsed: 0, duration: 0 }, current })
        .status,
    ).toBe('buffering')
    expect(
      buildState({ state: { queue }, media: { paused: true, error: true, elapsed: 0, duration: 0 }, current })
        .status,
    ).toBe('error')
  })

  it('clamps the queue index into range', () => {
    const st = buildState({
      state: { queue, savedPlayIndex: 99 },
      media: { paused: true },
      current,
    })
    expect(st.queueIndex).toBe(1)
  })
})

describe('remoteDisplay', () => {
  const remote = {
    status: 'playing',
    position: 10,
    duration: 100,
    track: { trackId: 'a', title: 'A', artist: 'S', album: 'Al', cover: 'x', duration: 100 },
    queue: [
      { trackId: 'a', title: 'A', artist: 'S', album: 'Al', cover: 'x', duration: 100 },
      { trackId: 'b', title: 'B', artist: 'S', album: '', cover: 'y', duration: 200 },
    ],
    queueIndex: 0,
    shuffle: false,
    repeat: 'off',
    volume: 0.7,
    positionAt: 1000,
  }

  it('maps a remote state to a local-shaped view', () => {
    const view = remoteDisplay(remote, 1000)
    expect(view.current.uuid).toBe('a')
    expect(view.current.name).toBe('A')
    expect(view.media.paused).toBe(false)
    expect(view.media.elapsed).toBe(10)
    expect(view.state.queue).toHaveLength(2)
    expect(view.state.queue[0].uuid).toBe('a')
    expect(view.currentIndex).toBe(0)
  })

  it('returns an empty view for a null state', () => {
    const view = remoteDisplay(null)
    expect(view.current).toEqual({})
    expect(view.state.queue).toEqual([])
    expect(view.media.paused).toBe(true)
  })
})

describe('interpolatedElapsed', () => {
  it('advances forward while playing from the server stamp', () => {
    const state = { status: 'playing', position: 10, positionAt: 1000, duration: 100 }
    expect(interpolatedElapsed(state, 6000)).toBe(15)
  })

  it('does not advance while paused', () => {
    const state = { status: 'paused', position: 10, positionAt: 1000, duration: 100 }
    expect(interpolatedElapsed(state, 6000)).toBe(10)
  })

  it('clamps to the duration', () => {
    const state = { status: 'playing', position: 99, positionAt: 1000, duration: 100 }
    expect(interpolatedElapsed(state, 6000)).toBe(100)
  })

  it('does not go backwards if the local clock lags the stamp', () => {
    const state = { status: 'playing', position: 10, positionAt: 6000, duration: 100 }
    expect(interpolatedElapsed(state, 1000)).toBe(10)
  })
})

describe('indexOfTrackId', () => {
  it('finds an index by stable track id', () => {
    expect(indexOfTrackId(queue, 'b')).toBe(1)
    expect(indexOfTrackId(queue, 'zzz')).toBe(-1)
    expect(indexOfTrackId(queue, null)).toBe(-1)
  })
})

describe('createCommandApplier', () => {
  const makeTransport = (overrides = {}) => ({
    state: { queue },
    media: { paused: true, elapsed: 0, duration: 0 },
    current,
    isPaused: true,
    queue,
    toggle: vi.fn(),
    next: vi.fn(),
    previous: vi.fn(),
    seek: vi.fn(),
    volume: vi.fn(),
    playIndex: vi.fn(),
    ...overrides,
  })

  it('routes transport commands to the local player', () => {
    const t = makeTransport()
    const apply = createCommandApplier({
      getTransport: () => t,
      dispatch: vi.fn(),
      fetchTracks: vi.fn(),
    })
    apply('play')
    expect(t.toggle).toHaveBeenCalled()
    apply('pause')
    expect(t.toggle).toHaveBeenCalledTimes(1) // already playing -> no second toggle
    apply('next')
    expect(t.next).toHaveBeenCalled()
    apply('seek', { position: 12.5 })
    expect(t.seek).toHaveBeenCalledWith(12.5)
    apply('volume', { volume: 0.3 })
    expect(t.volume).toHaveBeenCalledWith(0.3)
  })

  it('plays a track already in the local queue by index', () => {
    const t = makeTransport()
    const dispatch = vi.fn()
    const apply = createCommandApplier({ getTransport: () => t, dispatch, fetchTracks: vi.fn() })
    apply('playTrack', { trackId: 'b' })
    expect(t.playIndex).toHaveBeenCalledWith(1)
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('fetches and dispatches a track not in the local queue', async () => {
    const t = makeTransport()
    const dispatch = vi.fn()
    const fetchTracks = vi.fn().mockResolvedValue({ z: { id: 'z' } })
    const apply = createCommandApplier({ getTransport: () => t, dispatch, fetchTracks })
    const p = apply('playTrack', { trackId: 'z' })
    await p
    expect(fetchTracks).toHaveBeenCalledWith(['z'])
    expect(dispatch).toHaveBeenCalled()
  })

  it('maps queue edits by stable track id to local uuids', () => {
    const t = makeTransport()
    const dispatch = vi.fn()
    const apply = createCommandApplier({ getTransport: () => t, dispatch, fetchTracks: vi.fn() })
    apply('removeTrack', { trackId: 'b' })
    expect(dispatch).toHaveBeenCalled()
    const lastAction = dispatch.mock.calls.at(-1)[0]
    expect(lastAction.data.uuid).toBe('u-b')
  })

  it('clears the local queue on takeover', () => {
    const t = makeTransport()
    const dispatch = vi.fn()
    const apply = createCommandApplier({ getTransport: () => t, dispatch, fetchTracks: vi.fn() })
    apply('takeover')
    const action = dispatch.mock.calls.at(-1)[0]
    expect(action.type).toBe('PLAYER_CLEAR_QUEUE')
  })

  it('throws on unknown commands', () => {
    const apply = createCommandApplier({
      getTransport: () => makeTransport(),
      dispatch: vi.fn(),
      fetchTracks: vi.fn(),
    })
    expect(() => apply('nope')).toThrow()
  })
})
