import { useEffect, useRef } from 'react'

// Both engines share the OS controls; SDK and ReactJk handlers are disabled.
export default function usePlaybackMediaSession(playback) {
  const latest = useRef(playback)
  latest.current = playback
  useEffect(() => {
    const session = navigator.mediaSession
    if (!session) return
    const handle = (action, handler) => {
      try {
        session.setActionHandler(action, handler)
      } catch {
        /* Browser support varies by action. */
      }
    }
    const handlers = {
      play: () => {
        const p = latest.current
        if (p.media.paused) p.toggle()
      },
      pause: () => {
        const p = latest.current
        if (!p.media.paused) p.toggle()
      },
      stop: () => {
        const p = latest.current
        if (p.externalActive) p.stop()
        else if (!p.media.paused) p.toggle()
      },
      seekto: ({ seekTime }) => latest.current.seek(seekTime),
      seekbackward: ({ seekOffset = 10 }) =>
        latest.current.seek(latest.current.media.elapsed - seekOffset),
      seekforward: ({ seekOffset = 10 }) =>
        latest.current.seek(latest.current.media.elapsed + seekOffset),
      previoustrack: () => latest.current.previous(),
      nexttrack: () => latest.current.next(),
    }
    Object.entries(handlers).forEach(([action, handler]) =>
      handle(action, handler),
    )
    return () => Object.keys(handlers).forEach((action) => handle(action, null))
  }, [])
  const { current, media } = playback
  useEffect(() => {
    const session = navigator.mediaSession
    if (!session || typeof MediaMetadata === 'undefined') return
    try {
      session.metadata = current.uuid
        ? new MediaMetadata({
            title: current.name || '',
            artist: current.singer || '',
            album:
              current.externalSource === 'spotify'
                ? 'Spotify'
                : current.song?.album || '',
            ...(current.cover ? { artwork: [{ src: current.cover }] } : {}),
          })
        : null
    } catch {
      /* Invalid artwork must not interrupt audio. */
    }
  }, [
    current.uuid,
    current.name,
    current.singer,
    current.cover,
    current.externalSource,
    current.song?.album,
  ])
  useEffect(() => {
    const session = navigator.mediaSession
    if (!session) return
    session.playbackState = media.paused ? 'paused' : 'playing'
    try {
      if (
        Number.isFinite(media.duration) &&
        media.duration > 0 &&
        !current.isRadio
      )
        session.setPositionState?.({
          duration: media.duration,
          playbackRate: 1,
          position: Math.max(0, Math.min(media.duration, media.elapsed || 0)),
        })
      else session.setPositionState?.()
    } catch {
      /* Position state is optional on older browsers. */
    }
  }, [media.paused, media.duration, media.elapsed, current.isRadio])
}
