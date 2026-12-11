import { useEffect, useRef, useState } from 'react'
import { Dialog, useMediaQuery } from '@material-ui/core'
import {
  LuChevronDown,
  LuMaximize,
  LuMinimize,
  LuListMusic,
  LuAlignLeft,
  LuDisc3,
} from 'react-icons/lu'
import PlayerToolbar from '../audioplayer/PlayerToolbar'
import { usePlayback } from './PlaybackContext'
import {
  QueueContents,
  SeekControl,
  TransportControls,
  VolumeControl,
  SmartQueueStatus,
  ExternalAttribution,
} from './DesktopPlayer'
import subsonic from '../subsonic'
import NowPlayingArtwork from './NowPlayingArtwork'
import { DIALOG_FADE_DURATION } from './albumRoll'
import './player.css'

function lyricsFor(track) {
  try {
    const lyrics = JSON.parse(track?.song?.lyrics || '[]')
    return lyrics[0]?.line?.map((line) => line.value).join('\n') || ''
  } catch {
    return ''
  }
}

export default function NowPlaying({ visible }) {
  const playback = usePlayback()
  const {
    current,
    media,
    state,
    nowPlayingOpen,
    closeNowPlaying,
    nowPlayingPanel: panel,
    setNowPlayingPanel: setPanel,
    nowPlayingFullscreenOwned,
    nowPlayingArtworkOrigin,
  } = playback
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
  const [fullscreen, setFullscreen] = useState(false)
  const [fullscreenError, setFullscreenError] = useState(false)
  const ownsFullscreen = useRef(false)
  const open = (!!visible || playback.externalActive) && nowPlayingOpen
  useEffect(() => {
    if (open && nowPlayingFullscreenOwned && document.fullscreenElement) {
      ownsFullscreen.current = true
      setFullscreen(true)
    }
  }, [open, nowPlayingFullscreenOwned])
  useEffect(() => {
    const changed = () => {
      setFullscreen(!!document.fullscreenElement)
      if (!document.fullscreenElement) ownsFullscreen.current = false
    }
    document.addEventListener('fullscreenchange', changed)
    return () => document.removeEventListener('fullscreenchange', changed)
  }, [])
  const afterExit = () => {
    if (ownsFullscreen.current && document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {})
      ownsFullscreen.current = false
    }
  }
  useEffect(
    () => () => {
      if (ownsFullscreen.current && document.fullscreenElement)
        document.exitFullscreen?.().catch(() => {})
    },
    [],
  )
  const toggleFullscreen = async () => {
    setFullscreenError(false)
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else {
        await document.documentElement.requestFullscreen()
        ownsFullscreen.current = true
      }
    } catch {
      setFullscreenError(true)
    }
  }
  const artist = current.singer || current.song?.artist
  const remaining = Math.max(0, state.queue.length - playback.currentIndex - 1)
  return (
    <Dialog
      fullScreen
      open={open}
      onClose={closeNowPlaying}
      transitionDuration={
        reducedMotion
          ? 0
          : {
              enter: nowPlayingArtworkOrigin ? 0 : DIALOG_FADE_DURATION,
              exit: DIALOG_FADE_DURATION,
            }
      }
      TransitionProps={{ onExited: afterExit }}
      PaperProps={{
        className: `music-player-full music-now-playing ${nowPlayingArtworkOrigin ? 'music-now-from-roulette' : ''}`,
      }}
      aria-labelledby="music-player-full-title"
    >
      {current.cover && (
        <div className="music-now-backdrop" aria-hidden="true">
          <img src={current.cover} alt="" />
        </div>
      )}
      <header className="music-player-full-header">
        <button
          className="music-player-button"
          aria-label="Свернуть плеер"
          onClick={closeNowPlaying}
        >
          <LuChevronDown />
        </button>
        <span id="music-player-full-title">Сейчас играет</span>
        <div className="music-now-window-actions">
          {typeof document.documentElement.requestFullscreen === 'function' && (
            <button
              className="music-player-button"
              aria-label={
                fullscreen ? 'Выйти из полноэкранного режима' : 'На весь экран'
              }
              title={
                fullscreen ? 'Выйти из полноэкранного режима' : 'На весь экран'
              }
              onClick={toggleFullscreen}
            >
              {fullscreen ? <LuMinimize /> : <LuMaximize />}
            </button>
          )}
        </div>
      </header>
      {fullscreenError && (
        <p role="status" className="music-now-error">
          Полноэкранный режим недоступен
        </p>
      )}
      <div className={`music-now-layout music-now-panel-${panel}`}>
        <NowPlayingArtwork
          origin={nowPlayingArtworkOrigin}
          reducedMotion={reducedMotion}
          track={
            current.trackId && !current.isRadio && !playback.externalActive
              ? {
                  ...current,
                  cover: subsonic.getCoverArtUrl(
                    {
                      id: current.trackId,
                      album: current.song?.album || true,
                      updatedAt: current.song?.updatedAt,
                    },
                    1000,
                    true,
                  ),
                }
              : current
          }
        />
        <div className="music-now-details">
          <div className="music-player-full-info">
            <div>
              <h2 title={current.name}>{current.name}</h2>
              <p>{artist}</p>
              <ExternalAttribution playback={playback} />
              {!playback.externalActive && current.song?.album && (
                <a
                  className="music-now-album"
                  href={`#/album/${current.song.albumId}/show`}
                  onClick={closeNowPlaying}
                >
                  {current.song.album}
                </a>
              )}
            </div>
            {!playback.externalActive && (
              <ul className="music-player-track-actions">
                <PlayerToolbar id={current.trackId} isRadio={current.isRadio} />
              </ul>
            )}
          </div>
          <div className="music-now-seek">
            <p role="status" className="music-now-error">
              {media.error ? 'Не удалось воспроизвести' : ''}
            </p>
            <SeekControl playback={playback} />
          </div>
          <TransportControls playback={playback} large />
          <div className="music-now-volume">
            <VolumeControl playback={playback} />
          </div>
        </div>
        {panel !== 'cover' && (
          <section
            className="music-now-panel"
            aria-label={
              panel === 'queue' ? 'Очередь воспроизведения' : 'Текст песни'
            }
          >
            {panel === 'queue' ? (
              <>
                <header>
                  <h2>Далее</h2>
                  <span>{remaining}</span>
                </header>
                <SmartQueueStatus playback={playback} />
                <QueueContents playback={playback} />
              </>
            ) : (
              <div className="music-player-lyrics">
                <h2>Текст песни</h2>
                <p>{lyricsFor(current) || 'Текста пока нет'}</p>
              </div>
            )}
          </section>
        )}
      </div>
      <footer className="music-now-footer">
        <span className="music-player-quality">
          {current.song?.suffix?.toUpperCase()}
        </span>
        <div className="music-player-full-tabs">
          <button
            aria-pressed={panel === 'cover'}
            onClick={() => setPanel('cover')}
          >
            <LuDisc3 />
            Обложка
          </button>
          <button
            aria-pressed={panel === 'lyrics'}
            onClick={() => setPanel(panel === 'lyrics' ? 'cover' : 'lyrics')}
          >
            <LuAlignLeft />
            Текст песни
          </button>
          <button
            aria-pressed={panel === 'queue'}
            onClick={() => setPanel(panel === 'queue' ? 'cover' : 'queue')}
          >
            <LuListMusic />
            Очередь · {state.queue.length}
          </button>
        </div>
        <span />
      </footer>
    </Dialog>
  )
}
