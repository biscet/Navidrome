import { useEffect, useRef } from 'react'
import { useDataProvider } from 'react-admin'
import { useDispatch, useSelector } from 'react-redux'
import { appendSmartTracks } from '../actions'
import config from '../config'
import subsonic from '../subsonic'
import { usePlayback } from './PlaybackContext'
import { loadRecommendations } from './recommendations'

const emptyLibraries = []
export default function SmartQueue() {
  const provider = useDataProvider()
  const dispatch = useDispatch()
  const playback = usePlayback()
  const {
    state,
    currentIndex,
    setSmartStatus,
    smartRetry,
    audio,
    externalActive,
  } = playback
  const current = playback.libraryCurrent || playback.current
  const libraries = useSelector(
    (root) => root.library?.selectedLibraries || emptyLibraries,
  )
  const completed = useRef('')
  const suspendedAutoplay = useRef(false)
  const enabled = !!state.smart && !externalActive
  const pending = state.playIndex != null && state.autoPlay !== false
  const tail = state.queue.at(-1)?.uuid
  const remaining = state.queue.length - currentIndex - 1
  // Only track queue identity, not progress events from the shared audio element.
  const queueKey = state.queue.map((track) => track.uuid).join(',')
  const nextIsRecommendation =
    !!state.queue[currentIndex + 1]?.song?.smartRecommendation
  useEffect(() => {
    if (externalActive) suspendedAutoplay.current = true
  }, [externalActive])
  useEffect(() => {
    const resumed = () => {
      suspendedAutoplay.current = false
    }
    audio?.addEventListener('play', resumed)
    return () => audio?.removeEventListener('play', resumed)
  }, [audio])
  useEffect(() => {
    // A lookup may finish after the last song ended. Continue only an ended
    // audio element; appending to a queue that the listener paused stays quiet.
    if (
      enabled &&
      !suspendedAutoplay.current &&
      audio?.ended &&
      nextIsRecommendation &&
      !pending &&
      (!state.repeat || state.repeat === 'off')
    )
      audio.playNext?.()
  }, [
    audio,
    enabled,
    nextIsRecommendation,
    pending,
    state.repeat,
    current.uuid,
  ])
  useEffect(() => {
    if (
      !enabled ||
      !current.uuid ||
      current.isRadio ||
      (state.repeat !== 'off' && state.repeat != null) ||
      pending
    ) {
      if (!state.smart) completed.current = ''
      setSmartStatus('idle')
      return
    }
    if (remaining > 2) {
      setSmartStatus('waiting')
      return
    }
    const attemptKey = `${current.uuid}:${JSON.stringify(libraries)}:${smartRetry}`
    if (completed.current === attemptKey) return
    let active = true
    const controller = new AbortController()
    setSmartStatus('loading')
    // Exclude future/manual tracks and recent history, while allowing older
    // tracks again once a long listening session exhausts a small collection.
    const excludedIds = state.queue
      .slice(Math.max(0, currentIndex - 80))
      .map((track) => track.trackId)
    loadRecommendations({
      provider,
      subsonic,
      seed: current.song || { id: current.trackId },
      excludedIds,
      libraries,
      signal: controller.signal,
      externalEnabled: config.enableExternalServices,
    })
      .then((songs) => {
        if (!active) return
        completed.current = attemptKey
        if (!songs.length) {
          setSmartStatus('empty')
          return
        }
        dispatch(appendSmartTracks(songs, current.uuid, tail))
        setSmartStatus('waiting')
      })
      .catch(() => {
        if (active) {
          completed.current = attemptKey
          setSmartStatus('error')
        }
      })

    return () => {
      active = false
      controller.abort()
    }
    // queueKey represents the complete queue; media ticks don't restart lookup.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    enabled,
    state.smart,
    current.uuid,
    current.isRadio,
    queueKey,
    state.repeat,
    pending,
    libraries,
    smartRetry,
    provider,
    dispatch,
    setSmartStatus,
  ])
  return null
}
