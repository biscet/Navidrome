import { describe, it, expect, vi } from 'vitest'
import { playerReducer } from './playerReducer'
import {
  addTracks,
  currentPlaying,
  playNext,
  moveQueuedTrack,
  removeQueuedTrack,
  setRepeat,
  setShuffle,
  shuffleTracks,
  refreshQueue,
} from '../actions/player'

const track = (uuid, trackId = uuid) => ({
  uuid,
  trackId,
  name: uuid,
  musicSrc: '/same.mp3',
})
const base = () => ({
  queue: [
    track('past'),
    track('current'),
    track('a', 'duplicate'),
    track('b', 'duplicate'),
    track('c'),
  ],
  current: { uuid: 'current', currentTime: 35 },
  savedPlayIndex: 1,
  mode: 'order',
  repeat: 'off',
  shuffle: false,
  sourceOrder: ['past', 'current', 'a', 'b', 'c'],
  volume: 0.5,
})

describe('queue occurrence identity and independent listening modes', () => {
  it('reorders future duplicates by UUID, preserving current position and original state', () => {
    const state = base()
    const result = playerReducer(state, moveQueuedTrack('b', 'a'))
    expect(result.queue.map((item) => item.uuid)).toEqual([
      'past',
      'current',
      'b',
      'a',
      'c',
    ])
    expect(state.queue.map((item) => item.uuid)).toEqual([
      'past',
      'current',
      'a',
      'b',
      'c',
    ])
    expect(result.current).toBe(state.current)
    expect(result).toMatchObject({
      savedPlayIndex: 1,
      clear: true,
      autoPlay: false,
    })
    expect(result.playIndex).toBeUndefined()
  })
  it('removes one duplicate, refusing current or history edits', () => {
    const state = base()
    expect(
      playerReducer(state, removeQueuedTrack('a')).queue.map(
        (item) => item.uuid,
      ),
    ).toEqual(['past', 'current', 'b', 'c'])
    expect(playerReducer(state, removeQueuedTrack('current'))).toBe(state)
    expect(playerReducer(state, moveQueuedTrack('past', 'c'))).toBe(state)
  })
  it('toggles shuffle only for the future and restores its source order without changing repeat', () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0)
    const state = { ...base(), repeat: 'one', mode: 'singleLoop' }
    const shuffled = playerReducer(state, setShuffle(true))
    expect(shuffled.queue.slice(0, 2)).toEqual(state.queue.slice(0, 2))
    expect(shuffled.queue.map((item) => item.uuid)).not.toEqual(
      state.queue.map((item) => item.uuid),
    )
    const result = playerReducer(shuffled, setShuffle(false))
    expect(result.queue).toEqual(state.queue)
    expect(result).toMatchObject({ repeat: 'one', mode: 'singleLoop' })
    random.mockRestore()
  })
  it('preserves shuffle through all repeat settings', () => {
    for (const [repeat, mode] of [
      ['off', 'order'],
      ['all', 'orderLoop'],
      ['one', 'singleLoop'],
    ]) {
      const result = playerReducer(
        { ...base(), shuffle: true },
        setRepeat(repeat),
      )
      expect(result).toMatchObject({ shuffle: true, repeat, mode })
    }
  })
  it('allows editing a restored paused queue with pending saved index', () => {
    const state = { ...base(), playIndex: 1, autoPlay: false }
    expect(playerReducer(state, removeQueuedTrack('a')).queue).toHaveLength(4)
  })
  it('inserts Play Next after the restored paused track, not at the queue end', () => {
    const state = {
      ...base(),
      queue: [track('a'), track('b'), track('c')],
      current: {},
      savedPlayIndex: 1,
      playIndex: 1,
      autoPlay: false,
    }
    const result = playerReducer(
      state,
      playNext({ new: { id: 'new', title: 'new' } }),
    )
    expect(result.queue.map((item) => item.trackId)).toEqual([
      'a',
      'b',
      'new',
      'c',
    ])
    expect(result).toMatchObject({
      current: {},
      savedPlayIndex: 1,
      autoPlay: false,
    })
    expect(result.playIndex).toBeUndefined()
    expect(result.queue[1]).toBe(state.queue[1])
  })
  it('protects the restored current track during shuffle, removal and movement', () => {
    const state = {
      ...base(),
      current: {},
      savedPlayIndex: 1,
      playIndex: 1,
      autoPlay: false,
    }
    expect(playerReducer(state, removeQueuedTrack('current'))).toBe(state)
    expect(playerReducer(state, moveQueuedTrack('current', 'c'))).toBe(state)
    const shuffled = playerReducer(state, setShuffle(true))
    expect(shuffled.queue.slice(0, 2)).toEqual(state.queue.slice(0, 2))
    expect(shuffled.savedPlayIndex).toBe(1)
  })
  it('retains independent modes on reload without autoplay', () => {
    const result = playerReducer(
      { ...base(), shuffle: true, repeat: 'all' },
      refreshQueue(),
    )
    expect(result).toMatchObject({
      shuffle: true,
      repeat: 'all',
      mode: 'orderLoop',
      autoPlay: false,
      playIndex: 1,
    })
    expect(result.queue.map((item) => item.uuid)).toEqual(
      base().queue.map((item) => item.uuid),
    )
  })
  it('refuses a reorder while another track selection is pending', () => {
    const state = { ...base(), playIndex: 3, autoPlay: true }
    expect(playerReducer(state, moveQueuedTrack('a', 'c'))).toBe(state)
  })
  it('selects the failed occurrence without rebuilding or starting its queue', () => {
    const state = { ...base(), playIndex: 2, clear: true }
    const failed = {
      ...state.queue[2],
      paused: true,
      ended: false,
      currentTime: 0,
    }
    const result = playerReducer(state, currentPlaying(failed))
    expect(result.current).toBe(failed)
    expect(result.savedPlayIndex).toBe(2)
    expect(result.playIndex).toBeUndefined()
    expect(result.clear).toBe(false)
    expect(result.queue).toBe(state.queue)
  })
})
