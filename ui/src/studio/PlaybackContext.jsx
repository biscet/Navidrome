/* eslint-disable react-refresh/only-export-components */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useDispatch, useSelector, useStore } from 'react-redux'
import useAudition from './useAudition'
import usePlaybackMediaSession from './usePlaybackMediaSession'
import {
  clearQueue,
  moveQueuedTrack,
  playTracks,
  removeQueuedTrack,
  setRepeat,
  setShuffle,
  setSmart,
} from '../actions'
import { playbackClient } from '../playback/client'
import { usePlaybackBridge } from '../playback/usePlaybackBridge'
import { remoteDisplay } from '../playback/localPlayer'
import { fetchTracks } from '../playback/fetchTracks'
import { COMMANDS } from '../playback/protocol'
import {
  PBC_SELECT_REMOTE,
  PBC_SELECT_LOCAL,
} from '../playback/reducer'

const PlaybackContext = createContext(null)

const requestedAudioSource = (audio) =>
  audio?.currentSrc ||
  (typeof audio?.getAttribute === 'function'
    ? audio.getAttribute('src')
    : audio?.src)

export const formatPlaybackTime = (seconds = 0) => {
  const value = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`
}

export function useMediaState(audio) {
  const [media, setMedia] = useState({
    paused: true,
    elapsed: 0,
    duration: 0,
    volume: 1,
    waiting: false,
    error: false,
  })
  useEffect(() => {
    if (!audio) return
    const update = (event) => {
      // An idle engine can emit error for src="" during paused restoration.
      // Read the literal attribute: HTMLMediaElement.src can resolve "" to
      // the document URL even though no music source was requested.
      const requestedSource = requestedAudioSource(audio)
      setMedia((previous) => ({
        paused: audio.paused,
        elapsed: Number.isFinite(audio.currentTime) ? audio.currentTime : 0,
        duration: Number.isFinite(audio.duration) ? audio.duration : 0,
        volume: Math.sqrt(audio.volume ?? 1),
        waiting:
          event?.type === 'waiting'
            ? true
            : ['playing', 'canplay', 'pause', 'error', 'emptied'].includes(
                  event?.type,
                )
              ? false
              : previous.waiting,
        error:
          event?.type === 'error'
            ? !!requestedSource?.trim()
            : ['loadstart', 'playing', 'emptied'].includes(event?.type)
              ? false
              : previous.error,
      }))
    }
    const events = [
      'play',
      'playing',
      'pause',
      'timeupdate',
      'loadedmetadata',
      'durationchange',
      'volumechange',
      'ended',
      'emptied',
      'waiting',
      'canplay',
      'error',
      'loadstart',
    ]
    events.forEach((event) => audio.addEventListener(event, update))
    update()
    return () =>
      events.forEach((event) => audio.removeEventListener(event, update))
  }, [audio])
  return media
}

const readPlaybackSession = () =>
  localStorage.getItem('token')
    ? localStorage.getItem('userId') || localStorage.getItem('username') || 'authenticated'
    : ''

function usePlaybackSession() {
  const store = useStore()
  const [session, setSession] = useState(readPlaybackSession)
  const account = useRef(session)
  useEffect(() => {
    const sync = () => {
      const current = readPlaybackSession()
      if (current === account.current) return
      const previous = account.current
      account.current = current
      if (previous) {
        playbackClient.disconnect()
        store.dispatch(clearQueue())
      }
      setSession(current)
    }
    const onStorage = ({ key }) => {
      if (key === null || ['token', 'userId', 'username', 'is-authenticated'].includes(key)) sync()
    }
    // Same-tab login/logout dispatches Redux actions. A second tab changes
    // storage without a local Redux action. JWT renewal keeps the same ID.
    const unsubscribe = store.subscribe(sync)
    window.addEventListener('storage', onStorage)
    window.addEventListener('pageshow', sync)
    sync()
    return () => {
      unsubscribe()
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('pageshow', sync)
    }
  }, [store])
  return session
}

// The engine is mounted once. Every visible transport controls this same audio.
export function PlaybackProvider({ children }) {
  const [audio, setAudio] = useState(null)
  const [queueOpen, setQueueOpen] = useState(false)
  const [smartStatus, setSmartStatus] = useState('idle')
  const [smartRetry, setSmartRetry] = useState(0)
  const [nowPlayingOpen, setNowPlayingOpen] = useState(false)
  const [nowPlayingPanel, setNowPlayingPanel] = useState('cover')
  const [nowPlayingArtworkOrigin, setNowPlayingArtworkOrigin] = useState(null)
  const [nowPlayingFullscreenOwned, setNowPlayingFullscreenOwned] =
    useState(false)
  const openNowPlaying = useCallback((options = {}) => {
    if (['cover', 'lyrics', 'queue'].includes(options.panel))
      setNowPlayingPanel(options.panel)
    setNowPlayingFullscreenOwned(!!options.fullscreenOwned)
    setNowPlayingArtworkOrigin(options.artworkOrigin || null)
    setNowPlayingOpen(true)
  }, [])
  const closeNowPlaying = useCallback(() => setNowPlayingOpen(false), [])
  const state = useSelector((root) => root.player)
  const bridge = useSelector((root) => root.playbackBridge)
  const dispatch = useDispatch()
  const audioMedia = useMediaState(audio)
  // The engine filters its pause/resume fade out of the persisted volume.
  // Keep the controls at the listener's chosen level while audio.volume fades.
  const libraryMedia = useMemo(
    () => ({ ...audioMedia, volume: state.volume ?? audioMedia.volume }),
    [audioMedia, state.volume],
  )
  const session = usePlaybackSession()
  const currentIndex = Math.max(
    0,
    state.queue.findIndex((track) => track.uuid === state.current?.uuid),
  )
  const libraryCurrent = useMemo(
    () =>
      state.current?.uuid &&
      state.queue.some((track) => track.uuid === state.current.uuid)
        ? state.current
        : state.queue[Math.max(0, state.savedPlayIndex || 0)] || {},
    [state],
  )
  const resolvedIndex = libraryCurrent.uuid
    ? state.queue.findIndex((track) => track.uuid === libraryCurrent.uuid)
    : currentIndex
  const audition = useAudition(audio, libraryCurrent, session)
  const {
    active,
    isActive,
    stop,
    seek: seekAudition,
    volume: volumeAudition,
    discoveryPreview,
    spotifyPlayback,
  } = audition
  const externalActive = !!active
  const current = active?.track || libraryCurrent
  const media = active?.media || libraryMedia
  const registerAudio = useCallback((instance) => setAudio(instance), [])
  const toggle = useCallback(() => {
    if (isActive()) {
      stop()
      return
    }
    stop()
    if (audio?.paused && !requestedAudioSource(audio)) {
      audio.playByIndex?.(resolvedIndex)
    } else audio?.togglePlay?.()
  }, [audio, resolvedIndex, isActive, stop])
  const next = useCallback(() => {
    if (!isActive()) {
      stop()
      audio?.playNext?.()
    }
  }, [audio, isActive, stop])
  const previous = useCallback(() => {
    if (!isActive()) {
      stop()
      audio?.playPrev?.()
    }
  }, [audio, isActive, stop])
  const seek = useCallback(
    (value) => {
      if (isActive()) {
        seekAudition(value)
        return
      }
      if (
        audio &&
        Number.isFinite(audio.duration) &&
        audio.duration > 0 &&
        !current.isRadio
      ) {
        audio.currentTime = Math.min(audio.duration, Math.max(0, value))
      }
    },
    [audio, current.isRadio, isActive, seekAudition],
  )
  // The engine fades audio.volume for 200ms while it pauses. Its internal
  // slider state is frozen for the same window, so when the fade completes it
  // restores the frozen value and erases any slider change made during the
  // fade. Remembering the requested level in the app and reapplying it
  // after the pause survives the engine's restore.
  const requestedVolume = useRef(null)
  const volume = useCallback(
    (value) => {
      if (isActive()) {
        volumeAudition(value)
        return
      }
      if (!audio) return
      const level = Math.min(1, Math.max(0, value))
      audio.volume = level ** 2
      requestedVolume.current = level
      if (audio.paused) {
        window.setTimeout(() => {
          if (
            audio.paused &&
            audio.volume !== (requestedVolume.current ** 2)
          )
            audio.volume = requestedVolume.current ** 2
        }, 250)
      }
    },
    [audio, isActive, volumeAudition],
  )
  const playIndex = useCallback(
    (index) => {
      if (!audio || !state.queue[index]) return
      stop()
      if (index === resolvedIndex) {
        if (audio.paused) toggle()
      } else audio.playByIndex?.(index)
    },
    [audio, resolvedIndex, state.queue, toggle, stop],
  )

  // ---- Cross-browser device bridge (Spotify-Connect-like) ----
  // When a remote device is selected, the transport drives it via commands and
  // the now-playing/queue UI reflects its reported state. This browser's own
  // player is always reported to peers (localTransport), never the remote view.
  const remoteSelected = !!bridge?.remoteDeviceId
  const remote = remoteSelected ? bridge.states[bridge.remoteDeviceId] || null : null

  // Tick once per second while the remote plays so progress interpolates
  // locally between the remote's position updates.
  const [remoteNow, setRemoteNow] = useState(Date.now())
  useEffect(() => {
    if (!remoteSelected || remote?.status !== 'playing') return
    const t = window.setInterval(() => setRemoteNow(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [remoteSelected, remote?.status])
  const remoteView = remoteSelected ? remoteDisplay(remote, remoteNow) : null

  const localTransport = {
    state,
    media: libraryMedia,
    current: libraryCurrent,
    isPaused: audio?.paused ?? libraryMedia.paused,
    queue: state.queue,
    toggle,
    next,
    previous,
    seek,
    volume,
    playIndex,
  }
  usePlaybackBridge(localTransport, session)

  const sendToRemote = (name, args = {}) =>
    playbackClient.sendCommand(name, args, bridge.remoteDeviceId).catch(() => {})
  const rToggle = () =>
    remote &&
    sendToRemote(remote.status === 'playing' ? COMMANDS.PAUSE : COMMANDS.PLAY)
  const rNext = () => remote && sendToRemote(COMMANDS.NEXT)
  const rPrevious = () => remote && sendToRemote(COMMANDS.PREVIOUS)
  const rSeek = (value) => remote && sendToRemote(COMMANDS.SEEK, { position: value })
  const rVolume = (value) => remote && sendToRemote(COMMANDS.VOLUME, { volume: value })
  const rPlayIndex = (index) => {
    if (!remote) return
    const trackId = remote.queue?.[index]?.trackId
    if (trackId) sendToRemote(COMMANDS.PLAY_TRACK, { trackId })
  }
  usePlaybackMediaSession({
    current,
    media,
    externalActive,
    toggle,
    stop,
    seek,
    next,
    previous,
  })
  const value = useMemo(
    () => ({
      audio,
      registerAudio,
      state: remoteSelected ? remoteView.state : state,
      media: remoteSelected ? remoteView.media : media,
      current: remoteSelected ? remoteView.current : current,
      libraryCurrent,
      libraryMedia,
      externalActive: remoteSelected ? false : externalActive,
      externalSource: remoteSelected ? null : active?.kind || null,
      discoveryPreview,
      spotifyPlayback,
      currentIndex: remoteSelected ? remoteView.currentIndex : resolvedIndex,
      ready:
        remoteSelected
          ? !!remote
          : externalActive || (!!audio && !!state.queue.length),
      duration: remoteSelected
        ? remoteView.media.duration || remoteView.current.duration || 0
        : media.duration || current.duration || 0,
      toggle: remoteSelected ? rToggle : toggle,
      next: remoteSelected ? rNext : next,
      previous: remoteSelected ? rPrevious : previous,
      seek: remoteSelected ? rSeek : seek,
      volume: remoteSelected ? rVolume : volume,
      playIndex: remoteSelected ? rPlayIndex : playIndex,
      shuffle: remoteSelected ? !!remoteView.state.shuffle : !!state.shuffle,
      repeat: remoteSelected
        ? remoteView.state.repeat || 'off'
        : state.repeat || 'off',
      toggleShuffle: () => {
        if (remoteSelected)
          return sendToRemote(COMMANDS.SET_SHUFFLE, {
            enabled: !remoteView.state.shuffle,
          })
        if (!isActive()) dispatch(setShuffle(!state.shuffle))
      },
      cycleRepeat: () => {
        if (remoteSelected) {
          const mode = remoteView.state.repeat || 'off'
          return sendToRemote(COMMANDS.SET_REPEAT, {
            mode: mode === 'all' ? 'one' : mode === 'one' ? 'off' : 'all',
          })
        }
        !isActive() &&
          dispatch(
            setRepeat(
              state.repeat === 'all'
                ? 'one'
                : state.repeat === 'one'
                  ? 'off'
                  : 'all',
            ),
          )
      },
      removeTrack: (id) => {
        if (remoteSelected) return sendToRemote(COMMANDS.REMOVE_TRACK, { trackId: id })
        dispatch(removeQueuedTrack(id))
      },
      moveTrack: (id, beforeId) => {
        if (remoteSelected)
          return sendToRemote(COMMANDS.MOVE_TRACK, {
            trackId: id,
            beforeTrackId: beforeId,
          })
        dispatch(moveQueuedTrack(id, beforeId))
      },
      // Smart continuation is local-only; disabled while a remote is driven.
      smart: remoteSelected ? false : !!state.smart,
      toggleSmart: () => {
        if (remoteSelected) return
        if (!isActive()) dispatch(setSmart(!state.smart))
      },
      smartStatus,
      setSmartStatus,
      smartRetry,
      retrySmart: () => setSmartRetry((value) => value + 1),
      // Device bridge.
      bridge,
      remoteSelected,
      remoteState: remote,
      selectRemote: (deviceId) =>
        dispatch({ type: PBC_SELECT_REMOTE, deviceId }),
      selectLocal: () => dispatch({ type: PBC_SELECT_LOCAL }),
      // "Play here": move the target device's queue to this browser and stop
      // it. If the browser blocks autoplay, the queue is staged (paused) and
      // the transport reflects that — we never report success for a device
      // that did not actually start.
      takeover: async (deviceId) => {
        const target = bridge?.states?.[deviceId]
        if (!target) return false
        const trackIds = (target.queue || []).map((q) => q.trackId).filter(Boolean)
        if (!trackIds.length) return false
        const data = await fetchTracks(trackIds)
        if (!Object.keys(data).length) return false
        const currentId = target.track?.trackId
        const startId =
          currentId && data[currentId] ? currentId : trackIds[0]
        // Switch this browser to local control first, so the play below drives
        // its own engine (not the device we are replacing) and the middleware
        // stops intercepting it.
        dispatch({ type: PBC_SELECT_LOCAL })
        dispatch(playTracks(data, trackIds, startId))
        // Tell the old device to stop and release the active pointer.
        playbackClient
          .sendCommand(COMMANDS.TAKEOVER, {}, deviceId)
          .catch(() => {})
        return true
      },
      nowPlayingOpen,
      nowPlayingPanel,
      setNowPlayingPanel,
      nowPlayingFullscreenOwned,
      nowPlayingArtworkOrigin,
      openNowPlaying,
      closeNowPlaying,
      queueOpen,
      toggleQueue: () => setQueueOpen((open) => !open),
      closeQueue: () => setQueueOpen(false),
    }),
    [
      audio,
      registerAudio,
      state,
      media,
      current,
      libraryCurrent,
      libraryMedia,
      externalActive,
      active,
      discoveryPreview,
      spotifyPlayback,
      isActive,
      resolvedIndex,
      toggle,
      next,
      previous,
      seek,
      volume,
      playIndex,
      dispatch,
      queueOpen,
      smartStatus,
      smartRetry,
      nowPlayingOpen,
      nowPlayingPanel,
      nowPlayingFullscreenOwned,
      nowPlayingArtworkOrigin,
      openNowPlaying,
      closeNowPlaying,
      bridge,
      remoteSelected,
      remote,
      remoteView,
      rToggle,
      rNext,
      rPrevious,
      rSeek,
      rVolume,
      rPlayIndex,
      sendToRemote,
    ],
  )
  return (
    <PlaybackContext.Provider value={value}>
      {children}
    </PlaybackContext.Provider>
  )
}

export function usePlayback() {
  const context = useContext(PlaybackContext)
  if (!context)
    throw new Error('PlaybackProvider must wrap the music application')
  return context
}
