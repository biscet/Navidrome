import { describe, expect, it, vi } from 'vitest'
import dataProvider from '../dataProvider'
import { currentPlaying } from '../actions/player'
import { playerReducer } from '../reducers/playerReducer'
import { fetchTracks } from './fetchTracks'
import { handoffQueue } from './localPlayer'

vi.mock('../dataProvider', () => ({ default: { getMany: vi.fn() } }))

const target = {
  status: 'paused', position: 37.5, track: { trackId: 'a' }, queueIndex: 2,
  queue: [{ trackId: 'a' }, { trackId: 'b' }, { trackId: 'a' }],
  shuffle: true, repeat: 'one',
}

describe('device handoff', () => {
  it('resolves the API list and resumes the exact occurrence in queue order', async () => {
    dataProvider.getMany.mockResolvedValue({ data: [{ id: 'b' }, { id: 'a' }] })
    const songs = await fetchTracks(['a', 'b', 'a'])
    const state = playerReducer(undefined, handoffQueue(target, songs, 'source-device'))
    expect(state.queue.map(track => track.trackId)).toEqual(['a', 'b', 'a'])
    expect(state.playIndex).toBe(2)
    expect(state.repeat).toBe('one')
    expect(state.shuffle).toBe(true)
    expect(state.pendingHandoff).toEqual({
      uuid: state.queue[2].uuid, position: 37.5, deviceId: 'source-device',
    })
    expect(playerReducer(state, currentPlaying(state.queue[0])).pendingHandoff).toEqual(state.pendingHandoff)
    const started = { ...currentPlaying(state.queue[2]), handoffStarted: true }
    expect(playerReducer(state, started).pendingHandoff).toBeNull()
  })

  it('keeps the original player when a song is unavailable', () => {
    expect(handoffQueue(target, { a: { id: 'a' } }, 'source-device')).toBeNull()
  })
})
