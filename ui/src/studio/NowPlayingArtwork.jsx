import { useCallback, useEffect, useRef, useState } from 'react'
import { TrackArtwork } from './DesktopPlayer'
import { HANDOFF_DURATION } from './albumRoll'

export default function NowPlayingArtwork({ track, origin, reducedMotion }) {
  const animation = useRef(null)
  const [loadedSrc, setLoadedSrc] = useState('')
  const matchingOrigin = origin?.albumId === track.song?.albumId ? origin : null
  const attach = useCallback(
    (element) => {
      animation.current?.cancel()
      animation.current = null
      if (!element || !matchingOrigin || reducedMotion || !element.animate)
        return
      const target = element.getBoundingClientRect()
      if (
        !target.width ||
        !target.height ||
        !matchingOrigin.width ||
        !matchingOrigin.height
      )
        return
      const x = matchingOrigin.x - target.x
      const y = matchingOrigin.y - target.y
      const scaleX = matchingOrigin.width / target.width
      const scaleY = matchingOrigin.height / target.height
      animation.current = element.animate(
        [
          {
            transform: `translate3d(${x}px, ${y}px, 0) scale(${scaleX}, ${scaleY})`,
            borderRadius: '6px',
          },
          {
            transform: 'translate3d(0, 0, 0) scale(1, 1)',
            borderRadius: '12px',
          },
        ],
        { duration: HANDOFF_DURATION, easing: 'cubic-bezier(.22,1,.36,1)' },
      )
    },
    [matchingOrigin, reducedMotion],
  )

  useEffect(() => {
    // A rotation or resized window changes the destination. Settle into the
    // new layout instead of carrying obsolete pixel coordinates forward.
    const settle = () => animation.current?.cancel()
    window.addEventListener('resize', settle)
    return () => {
      settle()
      window.removeEventListener('resize', settle)
    }
  }, [])

  return (
    <div className="music-now-art" ref={attach}>
      <TrackArtwork
        track={track}
        loading="eager"
        onLoad={() => setLoadedSrc(track.cover)}
      />
      {matchingOrigin?.src && (
        <img
          className={`music-now-art-preview ${loadedSrc === track.cover ? 'is-loaded' : ''}`}
          src={matchingOrigin.src}
          alt=""
          draggable={false}
        />
      )}
    </div>
  )
}
