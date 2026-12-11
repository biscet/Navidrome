import { v4 as uuidv4 } from 'uuid'
import subsonic from '../subsonic'
import { decisionService } from '../transcode'
import {
  PLAYER_ADD_TRACKS,
  PLAYER_SET_SMART,
  PLAYER_APPEND_SMART,
  PLAYER_CLEAR_QUEUE,
  PLAYER_CURRENT,
  PLAYER_PLAY_NEXT,
  PLAYER_PLAY_TRACKS,
  PLAYER_SET_TRACK,
  PLAYER_SET_VOLUME,
  PLAYER_SYNC_QUEUE,
  PLAYER_SET_MODE,
  PLAYER_REFRESH_QUEUE,
  PLAYER_SET_SHUFFLE,
  PLAYER_SET_REPEAT,
  PLAYER_MOVE_QUEUED_TRACK,
  PLAYER_REMOVE_QUEUED_TRACK,
} from '../actions'
import config from '../config'

const initialState = {
  queue: [],
  current: {},
  clear: false,
  volume: config.defaultUIVolume / 100,
  savedPlayIndex: 0,
  shuffle: false,
  repeat: 'off',
  mode: 'order',
  sourceOrder: [],
  smart: false,
}

export const repeatMode = (repeat) =>
  repeat === 'one' ? 'singleLoop' : repeat === 'all' ? 'orderLoop' : 'order'

const shuffledCopy = (items) => {
  const result = [...items]
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[result[i], result[j]] = [result[j], result[i]]
  }
  return result
}

const activeIndex = (state) => {
  const index = state.queue.findIndex(
    (item) => item.uuid === state.current?.uuid,
  )
  return index >= 0
    ? index
    : Math.max(0, Math.min(state.savedPlayIndex || 0, state.queue.length - 1))
}

const switchingTrack = (state) =>
  state.playIndex != null && state.autoPlay !== false

// Queue edits retain each occurrence's UUID and never request a track switch.
const editQueue = (state, queue) => ({
  ...state,
  queue,
  savedPlayIndex: activeIndex(state),
  playIndex: switchingTrack(state) ? state.playIndex : undefined,
  clear: true,
  autoPlay: switchingTrack(state) ? state.autoPlay : false,
})

const pad = (value) => {
  const str = value.toString()
  if (str.length === 1) {
    return `0${str}`
  } else {
    return str
  }
}

const makeMusicSrc = (trackId) =>
  decisionService.getProfile()
    ? () =>
        decisionService
          .resolveStreamUrl(trackId)
          .catch(() => subsonic.streamUrl(trackId))
    : subsonic.streamUrl(trackId)

const mapToAudioLists = (item) => {
  // If item comes from a playlist, trackId is mediaFileId
  const trackId = item.mediaFileId || item.id

  if (item.isRadio) {
    return {
      trackId,
      uuid: uuidv4(),
      name: item.name,
      song: item,
      musicSrc: item.streamUrl,
      cover: item.cover,
      isRadio: true,
    }
  }

  const { lyrics } = item
  let lyricText = ''

  if (lyrics) {
    const structured = JSON.parse(lyrics)
    for (const structuredLyric of structured) {
      if (structuredLyric.synced) {
        for (const line of structuredLyric.line) {
          let time = Math.floor(line.start / 10)
          const ms = time % 100
          time = Math.floor(time / 100)
          const sec = time % 60
          time = Math.floor(time / 60)
          const min = time % 60

          ms.toString()
          lyricText += `[${pad(min)}:${pad(sec)}.${pad(ms)}] ${line.value}\n`
        }
      }
    }
  }

  return {
    trackId,
    uuid: uuidv4(),
    song: item,
    name: item.title,
    lyric: lyricText,
    singer: item.artist,
    duration: item.duration,
    musicSrc: makeMusicSrc(trackId),
    cover: subsonic.getCoverArtUrl(
      {
        id: trackId,
        updatedAt: item.updatedAt,
        album: item.album,
      },
      300,
    ),
  }
}

const reduceClearQueue = (state) => ({
  ...initialState,
  volume: state.volume,
  smart: !!state.smart,
  shuffle: state.shuffle || false,
  repeat: state.repeat || 'off',
  mode: repeatMode(state.repeat),
  clear: true,
})

const reducePlayTracks = (state, { data, id, shuffle, handoff }) => {
  let playIndex = 0
  let queue = Object.keys(data).map((key, idx) => {
    if (key === id) {
      playIndex = idx
    }
    return mapToAudioLists(data[key])
  })
  const sourceOrder = queue.map((item) => item.uuid)
  const shouldShuffle = handoff ? !!handoff.shuffle : shuffle === true || state.shuffle === true
  const repeat = handoff?.repeat || state.repeat || 'off'
  if (shouldShuffle && !handoff) {
    queue =
      shuffle && !id
        ? shuffledCopy(queue)
        : [
            ...queue.slice(0, playIndex + 1),
            ...shuffledCopy(queue.slice(playIndex + 1)),
          ]
  }
  return {
    ...state,
    queue,
    playIndex,
    clear: true,
    autoPlay: true,
    sourceOrder,
    shuffle: shouldShuffle,
    repeat,
    mode: repeatMode(repeat),
    pendingHandoff: handoff
      ? { uuid: queue[playIndex].uuid, position: handoff.position, deviceId: handoff.deviceId }
      : null,
  }
}

const reduceSetTrack = (state, { data }) => {
  return reducePlayTracks(state, { data: { [data.id]: data }, id: data.id })
}

const reduceAddTracks = (state, { data }) => {
  const newTracks = Object.keys(data).map((id) => mapToAudioLists(data[id]))
  return {
    ...editQueue(state, [...state.queue, ...newTracks]),
    sourceOrder: [
      ...(state.sourceOrder || state.queue.map((item) => item.uuid)),
      ...newTracks.map((item) => item.uuid),
    ],
  }
}

const reducePlayNext = (state, { data }) => {
  const newTracks = Object.keys(data).map((id) => mapToAudioLists(data[id]))
  const insertAt = state.queue.length ? activeIndex(state) + 1 : 0
  const newQueue = [
    ...state.queue.slice(0, insertAt),
    ...newTracks,
    ...state.queue.slice(insertAt),
  ]

  return {
    ...editQueue(state, newQueue),
    sourceOrder: newQueue.map((item) => item.uuid),
  }
}

const reduceSetVolume = (state, { data: { volume } }) => {
  return {
    ...state,
    volume,
  }
}

const reduceSyncQueue = (state, { data: { audioInfo, audioLists } }) => {
  // Keep clear and playIndex alive when there is a pending track switch.
  // A switch is pending when playIndex is set AND either:
  //   - playIndex differs from savedPlayIndex, OR
  //   - clear is true (a new queue was loaded, e.g. after clearQueue + playTracks)
  // The clear check handles the edge case where both playIndex and
  // savedPlayIndex are 0 (close player then play a new album from track 1).
  const hasPendingSwitch =
    state.autoPlay !== false &&
    state.playIndex != null &&
    (state.clear || state.playIndex !== state.savedPlayIndex)
  return {
    ...state,
    queue: audioLists,
    clear: hasPendingSwitch ? state.clear : false,
    playIndex: hasPendingSwitch ? state.playIndex : undefined,
  }
}

const reduceCurrent = (state, { data, handoffStarted }) => {
  // Retain the last occurrence at the end of the queue, including while a
  // recommendation request is still finishing.
  const current = data
  const savedPlayIndex = state.queue.findIndex(
    (item) => item.uuid === current.uuid,
  )
  // When a track selection is pending (playIndex is set), keep it alive
  // until the music player confirms it actually switched to the requested
  // track. Without this, a premature onAudioPlay callback for the
  // still-playing old track would overwrite the pending selection.
  const pending = state.playIndex != null && savedPlayIndex !== state.playIndex
  return {
    ...state,
    current,
    pendingHandoff: handoffStarted && state.pendingHandoff?.uuid === current.uuid ? null : state.pendingHandoff,
    playIndex: pending ? state.playIndex : undefined,
    clear: pending ? state.clear : false,
    savedPlayIndex: pending ? state.savedPlayIndex : savedPlayIndex,
    volume: state.volume,
  }
}

const reduceMode = (state, { data: { mode } }) => {
  const repeat =
    mode === 'singleLoop' ? 'one' : mode === 'orderLoop' ? 'all' : 'off'
  return {
    ...state,
    repeat,
    mode: repeatMode(repeat),
  }
}

export const playerReducer = (previousState = initialState, payload) => {
  const { type } = payload
  switch (type) {
    case PLAYER_CLEAR_QUEUE:
      return reduceClearQueue(previousState)
    case PLAYER_PLAY_TRACKS:
      return reducePlayTracks(previousState, payload)
    case PLAYER_SET_TRACK:
      return reduceSetTrack(previousState, payload)
    case PLAYER_ADD_TRACKS:
      return reduceAddTracks(previousState, payload)
    case PLAYER_PLAY_NEXT:
      return reducePlayNext(previousState, payload)
    case PLAYER_SET_VOLUME:
      return reduceSetVolume(previousState, payload)
    case PLAYER_SYNC_QUEUE:
      return reduceSyncQueue(previousState, payload)
    case PLAYER_CURRENT:
      return reduceCurrent(previousState, payload)
    case PLAYER_SET_MODE:
      return reduceMode(previousState, payload)
    case PLAYER_SET_SMART: {
      const smart = !!payload.data.enabled
      const index = activeIndex(previousState)
      // Turning off removes only unplayed recommendations, preserving the
      // current occurrence, manual entries and playback position.
      const queue = smart
        ? previousState.queue
        : previousState.queue.filter(
            (track, i) => i <= index || !track.song?.smartRecommendation,
          )
      if (queue.length === previousState.queue.length)
        return { ...previousState, smart }
      return {
        ...editQueue(previousState, queue),
        smart,
        sourceOrder: (previousState.sourceOrder || []).filter((uuid) =>
          queue.some((track) => track.uuid === uuid),
        ),
      }
    }
    case PLAYER_APPEND_SMART: {
      const { songs, seedUuid, tailUuid } = payload.data
      if (
        !previousState.smart ||
        switchingTrack(previousState) ||
        (previousState.repeat && previousState.repeat !== 'off') ||
        previousState.queue.at(-1)?.uuid !== tailUuid ||
        previousState.queue[activeIndex(previousState)]?.uuid !== seedUuid
      )
        return previousState
      const existing = new Set(
        previousState.queue
          .slice(Math.max(0, activeIndex(previousState) - 80))
          .map((track) => String(track.trackId)),
      )
      const data = {}
      for (const song of songs) {
        const id = String(song.mediaFileId || song.id)
        if (!song.id || song.missing || existing.has(id)) continue
        existing.add(id)
        data['smart:' + id] = { ...song, smartRecommendation: true }
      }
      return Object.keys(data).length
        ? reduceAddTracks(previousState, { data })
        : previousState
    }
    case PLAYER_SET_REPEAT: {
      const repeat = ['off', 'all', 'one'].includes(payload.data.repeat)
        ? payload.data.repeat
        : 'off'
      return { ...previousState, repeat, mode: repeatMode(repeat) }
    }
    case PLAYER_SET_SHUFFLE: {
      if (switchingTrack(previousState)) return previousState
      const shuffle = !!payload.data.shuffle
      const index = activeIndex(previousState)
      const prefix = previousState.queue.slice(0, index + 1)
      const future = previousState.queue.slice(index + 1)
      const sourceOrder =
        previousState.sourceOrder ||
        previousState.queue.map((item) => item.uuid)
      const queue = [
        ...prefix,
        ...(shuffle
          ? shuffledCopy(future)
          : [...future].sort(
              (a, b) =>
                sourceOrder.indexOf(a.uuid) - sourceOrder.indexOf(b.uuid),
            )),
      ]
      return { ...editQueue(previousState, queue), sourceOrder, shuffle }
    }
    case PLAYER_MOVE_QUEUED_TRACK: {
      if (switchingTrack(previousState)) return previousState
      const { uuid, beforeUuid } = payload.data
      const index = activeIndex(previousState)
      const from = previousState.queue.findIndex((item) => item.uuid === uuid)
      const to =
        beforeUuid == null
          ? previousState.queue.length
          : previousState.queue.findIndex((item) => item.uuid === beforeUuid)
      if (from <= index || to <= index || from === to) return previousState
      const queue = previousState.queue.filter((item) => item.uuid !== uuid)
      const destination =
        beforeUuid == null
          ? queue.length
          : queue.findIndex((item) => item.uuid === beforeUuid)
      queue.splice(destination, 0, previousState.queue[from])
      return {
        ...editQueue(previousState, queue),
        sourceOrder: queue.map((item) => item.uuid),
      }
    }
    case PLAYER_REMOVE_QUEUED_TRACK: {
      if (switchingTrack(previousState)) return previousState
      const index = previousState.queue.findIndex(
        (item) => item.uuid === payload.data.uuid,
      )
      if (index <= activeIndex(previousState)) return previousState
      const queue = previousState.queue.filter(
        (item) => item.uuid !== payload.data.uuid,
      )
      return {
        ...editQueue(previousState, queue),
        sourceOrder: (previousState.sourceOrder || []).filter(
          (uuid) => uuid !== payload.data.uuid,
        ),
      }
    }
    case PLAYER_REFRESH_QUEUE: {
      const resolvedUrls = payload.data || {}
      return {
        ...previousState,
        shuffle: previousState.shuffle || false,
        repeat: previousState.repeat || 'off',
        mode: repeatMode(previousState.repeat),
        queue: previousState.queue.map((item) => ({
          ...item,
          musicSrc: item.isRadio
            ? item.musicSrc
            : resolvedUrls[item.trackId] || subsonic.streamUrl(item.trackId),
        })),
        clear: true,
        autoPlay: false,
        playIndex:
          previousState.savedPlayIndex >= 0 ? previousState.savedPlayIndex : 0,
      }
    }
    default:
      return previousState
  }
}
