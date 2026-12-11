import { useCallback, useEffect, useRef, useState } from 'react'
import { createAudition } from './audition'

const idle = { id: null, loading: false, elapsed: 0, error: '' }
const initial = {
  active: null,
  preview: idle,
  spotify: { ...idle, configured: null, connected: false },
}

export default function useAudition(audio, libraryCurrent, session) {
  const library = useRef(audio)
  library.current = audio
  const controller = useRef(null)
  const [state, setState] = useState(initial)
  useEffect(() => {
    let mounted = true
    const next = createAudition({
      getLibraryAudio: () => library.current,
      onChange: (value) => {
        if (mounted) setState(value)
      },
    })
    controller.current = next
    setState(initial)
    if (session) next.refreshSpotify()
    return () => {
      mounted = false
      next.dispose()
      if (controller.current === next) controller.current = null
    }
  }, [session])
  useEffect(() => {
    if (!audio) return
    const playing = () => controller.current?.libraryStarted()
    audio.addEventListener('play', playing)
    return () => audio.removeEventListener('play', playing)
  }, [audio])
  const priorLibrary = useRef(libraryCurrent?.uuid)
  useEffect(() => {
    if (priorLibrary.current !== libraryCurrent?.uuid)
      controller.current?.libraryStarted()
    priorLibrary.current = libraryCurrent?.uuid
  }, [libraryCurrent?.uuid])
  useEffect(() => {
    const stop = () => controller.current?.stop()
    window.addEventListener('pagehide', stop)
    return () => window.removeEventListener('pagehide', stop)
  }, [])
  const playPreview = useCallback(
    (track) => controller.current?.playPreview(track),
    [],
  )
  const stopPreview = useCallback(() => controller.current?.stopPreview(), [])
  const playSpotify = useCallback(
    (track) => controller.current?.playSpotify(track),
    [],
  )
  const stopSpotify = useCallback(() => controller.current?.stopSpotify(), [])
  const login = useCallback(() => controller.current?.loginSpotify(), [])
  const disconnect = useCallback(
    () => controller.current?.disconnectSpotify(),
    [],
  )
  const refreshStatus = useCallback(
    () => controller.current?.refreshSpotify(),
    [],
  )
  const stop = useCallback(() => controller.current?.stop(), [])
  const isActive = useCallback(() => !!controller.current?.isActive(), [])
  const seek = useCallback((value) => controller.current?.seek(value), [])
  const volume = useCallback((value) => controller.current?.volume(value), [])
  return {
    active: state.active,
    isActive,
    stop,
    seek,
    volume,
    discoveryPreview: {
      ...state.preview,
      play: playPreview,
      stop: stopPreview,
    },
    spotifyPlayback: {
      ...state.spotify,
      play: playSpotify,
      stop: stopSpotify,
      login,
      disconnect,
      refreshStatus,
    },
  }
}
