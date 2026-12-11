// Maps between the local Navidrome player (redux `player` slice + the audio
// element's media state) and the wire `State` / commands used by the device
// bridge. Kept free of React so it can be unit-tested in isolation.
import {
  clearQueue,
  moveQueuedTrack,
  playTracks,
  removeQueuedTrack,
  setRepeat,
  setShuffle,
} from '../actions/player'
import { MAX_QUEUE_ITEMS } from './protocol'

const clampIndex = (index, length) =>
  Math.max(0, Math.min(length ? length - 1 : 0, index || 0))

// Convert a local queue item to the wire TrackInfo shape.
export const toTrackInfo = (item) => ({
  trackId: String(item?.trackId ?? ''),
  title: item?.name || item?.song?.title || '',
  artist: item?.singer || item?.song?.artist || '',
  album: item?.song?.album || '',
  cover: item?.cover || '',
  duration: item?.duration || item?.song?.duration || 0,
  isRadio: !!item?.isRadio,
})

// Build the State to report for this device, or null when there is nothing
// to report (no queue and no current track). The server stamps positionAt.
export const buildState = ({ state, media, current }) => {
  const localQueue = state?.queue || []
  // Oversized queues cannot be transferred in one frame. Their current
  // track still supports remote transport without offering a partial takeover.
  const queue = localQueue.length <= MAX_QUEUE_ITEMS ? localQueue.map(toTrackInfo) : []
  const hasTrack = !!current?.uuid
  const hasQueue = localQueue.length > 0
  if (!hasTrack && !hasQueue) return null

  const status = media?.error
    ? 'error'
    : media?.waiting
      ? 'buffering'
      : media?.paused
        ? 'paused'
        : hasTrack
          ? 'playing'
          : 'paused'

  const queueIndex = clampIndex(state?.savedPlayIndex, queue.length)
  return {
    status,
    position: media?.elapsed || 0,
    duration: media?.duration || current?.duration || 0,
    track: hasTrack ? toTrackInfo(current) : null,
    queue,
    queueIndex,
    shuffle: !!state?.shuffle,
    repeat: state?.repeat || 'off',
    volume: state?.volume ?? media?.volume ?? 0,
    volumeSupported: true,
    positionAt: 0,
  }
}

// Elapsed time of a remote state, interpolated forward from positionAt while
// playing. Device clocks are never trusted; positionAt is the server stamp.
export const interpolatedElapsed = (state, now = Date.now()) => {
  if (!state) return 0
  const base = state.position || 0
  const playing = state.status === 'playing'
  const at = state.positionAt || now
  const dt = Math.max(0, (now - at) / 1000)
  const value = playing ? base + dt : base
  const duration = state.duration || 0
  return duration ? Math.min(value, duration) : value
}

// Key by queue slot so repeated songs retain their order and the selected occurrence.
export function handoffQueue(target, songs, deviceId) {
  const { queue, queueIndex, track } = target
  if (!queue.length || queue.some(item => !songs[item.trackId] || songs[item.trackId].missing)) return null
  let index = queueIndex
  if (queue[index]?.trackId !== track?.trackId) {
    index = queue.findIndex(item => item.trackId === track?.trackId)
  }
  if (index < 0 || !queue[index]) return null

  const data = Object.fromEntries(queue.map((item, i) => [`slot-${i}`, songs[item.trackId]]))
  return {
    ...playTracks(data, undefined, `slot-${index}`),
    handoff: { deviceId, position: interpolatedElapsed(target), shuffle: target.shuffle, repeat: target.repeat },
  }
}

// Map a remote device state to the shape the player UI already consumes:
// { current, media } for now-playing display, plus a local-shaped `state`
// (queue items keyed by stable trackId) and `currentIndex` so the existing
// queue/transport components render and drive the remote unchanged.
export const remoteDisplay = (state, now = Date.now()) => {
  if (!state) {
    return {
      current: {},
      media: {
        paused: true,
        elapsed: 0,
        duration: 0,
        volume: 0,
        waiting: false,
        error: false,
      },
      state: { queue: [], savedPlayIndex: 0, shuffle: false, repeat: 'off', volume: 0 },
      currentIndex: 0,
    }
  }
  const track = state.track
  const current = track
    ? {
        uuid: track.trackId,
        trackId: track.trackId,
        name: track.title,
        singer: track.artist,
        song: { album: track.album, artist: track.artist, title: track.title },
        cover: track.cover,
        duration: state.duration || track.duration || 0,
        isRadio: track.isRadio,
      }
    : {}
  const queue = (state.queue || []).map((q) => ({
    uuid: q.trackId,
    trackId: q.trackId,
    name: q.title,
    singer: q.artist,
    song: { album: q.album, artist: q.artist, title: q.title },
    cover: q.cover,
    duration: q.duration,
    isRadio: q.isRadio,
  }))
  const stateLocal = {
    queue,
    savedPlayIndex: state.queueIndex || 0,
    shuffle: !!state.shuffle,
    repeat: state.repeat || 'off',
    volume: state.volume ?? 0,
  }
  const media = {
    paused: state.status !== 'playing',
    elapsed: interpolatedElapsed(state, now),
    duration: state.duration || 0,
    volume: state.volume ?? 0,
    waiting: state.status === 'buffering',
    error: state.status === 'error',
  }
  return {
    current,
    media,
    state: stateLocal,
    currentIndex: state.queueIndex || 0,
  }
}

// Find a queue item index by its stable track id.
export const indexOfTrackId = (queue, trackId) => {
  if (!trackId) return -1
  return (queue || []).findIndex((item) => String(item?.trackId) === String(trackId))
}

// Create a function that applies an inbound command to the local player.
// `getTransport` returns the current local transport (a getter, so the
// applier created once always sees fresh callbacks) plus `queue`/`isPaused`;
// `dispatch` drives queue/mode changes; `fetchTracks` resolves remote track
// lists for playTrack/playTracks. Queue edits and track selection are addressed
// by stable trackId, which both devices share (local uuids differ per tab).
export const createCommandApplier = ({
  getTransport,
  dispatch,
  fetchTracks,
}) => {
  const localIndex = (trackId) => indexOfTrackId(getTransport().queue, trackId)
  const toUuid = (trackId) => {
    const index = localIndex(trackId)
    return index >= 0 ? getTransport().queue[index].uuid : null
  }

  return (name, args = {}) => {
    const t = getTransport()
    switch (name) {
      case 'play':
        if (t.isPaused) t.toggle()
        break
      case 'pause':
        if (!t.isPaused) t.toggle()
        break
      case 'next':
        t.next()
        break
      case 'previous':
        t.previous()
        break
      case 'seek':
        t.seek(Number(args.position) || 0)
        break
      case 'volume':
        t.volume(Number(args.volume) || 0)
        break
      case 'setShuffle':
        dispatch(setShuffle(!!args.enabled))
        break
      case 'setRepeat':
        dispatch(setRepeat(args.mode || 'off'))
        break
      case 'removeTrack': {
        const uuid = toUuid(args.trackId)
        if (uuid) dispatch(removeQueuedTrack(uuid))
        break
      }
      case 'moveTrack': {
        const uuid = toUuid(args.trackId)
        const beforeUuid = args.beforeTrackId ? toUuid(args.beforeTrackId) : null
        if (uuid) dispatch(moveQueuedTrack(uuid, beforeUuid))
        break
      }
      case 'clearQueue':
        dispatch(clearQueue())
        break
      // This device was replaced by a "Play here" takeover: stop and give up
      // the active pointer (clearing the queue reports no state).
      case 'takeover':
        dispatch(clearQueue())
        break
      case 'playTrack': {
        const index = localIndex(args.trackId)
        if (index >= 0) {
          t.playIndex(index)
        } else {
          return fetchTracks([args.trackId]).then((data) =>
            dispatch(playTracks(data, [args.trackId])),
          )
        }
        break
      }
      case 'playTracks':
        return fetchTracks(args.trackIds || []).then((data) =>
          dispatch(playTracks(data, args.trackIds, args.trackId)),
        )
      default:
        throw new Error(`unknown command: ${name}`)
    }
  }
}
