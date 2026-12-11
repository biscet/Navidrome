import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PLAYER_PLAY_TRACKS } from '../actions/player'
import { createRemotePlaybackMiddleware } from './remoteMiddleware'

vi.mock('./client', () => ({
  playbackClient: { sendCommand: vi.fn(() => Promise.resolve()) },
}))

// Import after the mock is in place.
import { playbackClient } from './client'

const makeStore = (remoteDeviceId) => ({
  getState: () => ({ playbackBridge: { remoteDeviceId } }),
})

beforeEach(() => {
  playbackClient.sendCommand.mockReset()
})

describe('createRemotePlaybackMiddleware', () => {
  it('converts playTracks to a remote command when a remote is selected', () => {
    const mw = createRemotePlaybackMiddleware()
    const next = vi.fn()
    const action = { type: PLAYER_PLAY_TRACKS, id: 'b', data: { a: { id: 'a' }, b: { id: 'b' } } }
    mw(makeStore('dev-1'))(next)(action)
    expect(playbackClient.sendCommand).toHaveBeenCalledWith(
      'playTracks',
      { trackIds: ['a', 'b'], trackId: 'b' },
      'dev-1',
    )
    expect(next).not.toHaveBeenCalled()
  })

  it('passes the action through when no remote is selected', () => {
    const mw = createRemotePlaybackMiddleware()
    const next = vi.fn()
    const action = { type: PLAYER_PLAY_TRACKS, data: { a: { id: 'a' } } }
    mw(makeStore(null))(next)(action)
    expect(playbackClient.sendCommand).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledWith(action)
  })

  it('ignores non-playback actions even when a remote is selected', () => {
    const mw = createRemotePlaybackMiddleware()
    const next = vi.fn()
    const action = { type: 'SOME_OTHER_ACTION' }
    mw(makeStore('dev-1'))(next)(action)
    expect(playbackClient.sendCommand).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledWith(action)
  })

  it('passes through a playTracks action with no resolvable tracks', () => {
    const mw = createRemotePlaybackMiddleware()
    const next = vi.fn()
    const action = { type: PLAYER_PLAY_TRACKS, data: {} }
    mw(makeStore('dev-1'))(next)(action)
    expect(playbackClient.sendCommand).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledWith(action)
  })
})
