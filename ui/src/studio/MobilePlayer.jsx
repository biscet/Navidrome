import { LuPlay, LuPause, LuSkipForward } from 'react-icons/lu'
import { usePlayback } from './PlaybackContext'
import { ExternalAttribution, TrackArtwork } from './DesktopPlayer'
import './player.css'

export default function MobilePlayer({ visible }) {
  const playback = usePlayback()
  const { current, media, duration } = playback
  if (!visible && !playback.externalActive) return null
  return (
    <>
      <div className="music-player-mini" aria-label="Плеер">
        <button
          className="music-player-mini-track"
          onClick={playback.openNowPlaying}
          aria-label={`Открыть плеер: ${current.name || 'Музыка'}`}
        >
          <span className="music-player-mini-art">
            <TrackArtwork track={current} />
          </span>
          <span>
            <strong>{current.name}</strong>
            <small>
              {media.error
                ? 'Не удалось воспроизвести'
                : current.singer || current.song?.artist}
            </small>
          </span>
        </button>
        <ExternalAttribution playback={playback} />
        <button
          className="music-player-button"
          aria-label={media.paused ? 'Продолжить воспроизведение' : 'Пауза'}
          disabled={!playback.ready}
          onClick={playback.toggle}
        >
          {media.paused ? <LuPlay /> : <LuPause />}
        </button>
        <button
          className="music-player-button"
          aria-label="Следующий трек"
          disabled={!playback.ready || playback.externalActive}
          onClick={playback.next}
        >
          <LuSkipForward />
        </button>
        {!current.isRadio && (
          <div className="music-player-mini-progress">
            <span
              style={{
                width: `${duration ? Math.min(100, (media.elapsed / duration) * 100) : 0}%`,
              }}
            />
          </div>
        )}
      </div>
    </>
  )
}
