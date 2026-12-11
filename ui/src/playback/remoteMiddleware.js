// Redux middleware: while a remote device is selected (playbackBridge
// .remoteDeviceId set), "start playing this set of tracks" actions are turned
// into a remote playTracks command instead of driving the local engine. This
// is the single choke point every song-selection path (library, album,
// playlist, tracks row, batch button) funnels through via PLAYER_PLAY_TRACKS.
import { PLAYER_PLAY_TRACKS } from '../actions/player'
import { playbackClient } from './client'
import { COMMANDS } from './protocol'

const trackIdsOf = (action) =>
  (action.data ? Object.keys(action.data) : []).filter((id) => action.data[id])

export const createRemotePlaybackMiddleware = () => (store) => (next) => (action) => {
  const remoteId = store.getState().playbackBridge?.remoteDeviceId
  if (remoteId && action.type === PLAYER_PLAY_TRACKS) {
    const trackIds = trackIdsOf(action)
    if (trackIds.length) {
      playbackClient
        .sendCommand(
          COMMANDS.PLAY_TRACKS,
          { trackIds, trackId: action.id || trackIds[0] },
          remoteId,
        )
        .catch(() => {})
      return undefined
    }
  }
  return next(action)
}
