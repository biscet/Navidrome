import { useEffect, useRef, useState } from 'react'
import { FaSpotify } from 'react-icons/fa'
import {
  LuPlay,
  LuPause,
  LuSkipBack,
  LuSkipForward,
  LuShuffle,
  LuRepeat,
  LuRepeat1,
  LuListMusic,
  LuVolume2,
  LuVolumeX,
  LuDisc3,
  LuX,
  LuGripVertical,
  LuChevronUp,
  LuChevronDown,
  LuMaximize2,
  LuInfinity,
} from 'react-icons/lu'
import PlayerToolbar from '../audioplayer/PlayerToolbar'
import { formatPlaybackTime, usePlayback } from './PlaybackContext'
import DeviceSelector from '../playback/DeviceSelector'
import './player.css'

const continuationLabels = {
  playlist: 'Подбор по плейлисту',
  library: 'Продолжение из медиатеки',
}

export function ExternalAttribution({ playback }) {
  if (!playback.externalActive) return null
  const spotify = playback.externalSource === 'spotify'
  let href
  try {
    const url = new URL(playback.current.externalUrl)
    if (['https:', 'http:'].includes(url.protocol)) href = url.href
  } catch {
    // A source can be unavailable while playback is still being restored.
  }
  const label = spotify ? 'Spotify' : '30 с'
  const content = (
    <>
      {spotify && <FaSpotify aria-hidden="true" />}
      {label}
    </>
  )
  return href ? (
    <a
      className="music-player-attribution"
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`Открыть ${playback.current.name || 'трек'} ${spotify ? 'в Spotify' : 'на сайте источника'}`}
    >
      {content}
    </a>
  ) : (
    <span className="music-player-attribution">{content}</span>
  )
}

export function TrackArtwork({ track, onLoad, loading = 'lazy' }) {
  const [failed, setFailed] = useState('')
  return track.cover && failed !== track.cover ? (
    <img
      src={track.cover}
      alt=""
      loading={loading}
      onLoad={onLoad}
      onError={() => setFailed(track.cover)}
    />
  ) : (
    <LuDisc3 aria-hidden="true" />
  )
}

export function RepeatButton({ playback }) {
  return (
    <button
      className="music-player-button music-player-mode"
      aria-label={
        playback.repeat === 'one' ? 'Повтор одного трека' : 'Повтор очереди'
      }
      aria-pressed={playback.repeat !== 'off'}
      disabled={
        !playback.ready || playback.current.isRadio || playback.externalActive
      }
      onClick={playback.cycleRepeat}
      title="Повтор: выключен → все → один"
    >
      {playback.repeat === 'one' ? <LuRepeat1 /> : <LuRepeat />}
    </button>
  )
}

export function SmartToggle({ playback, label = false }) {
  return (
    <button
      className={`music-player-button music-player-smart ${label ? 'with-label' : ''}`}
      role="switch"
      aria-checked={playback.smart}
      aria-label="Умный подбор"
      title="Умный подбор"
      disabled={playback.current.isRadio || playback.externalActive}
      onClick={playback.toggleSmart}
    >
      <LuInfinity />
      {label && <span>Умный подбор</span>}
    </button>
  )
}

export function SmartQueueStatus({ playback }) {
  const next = playback.state?.queue?.[(playback.currentIndex || 0) + 1]
  return (
    <div className="music-smart-status">
      <SmartToggle playback={playback} label />
      {playback.smart && (
        <span role="status">
          {playback.externalActive
            ? 'Приостановлен: прослушивание'
            : playback.repeat !== 'off'
              ? 'Приостановлен: повтор'
              : {
                  loading: 'Подбираем…',
                  waiting:
                    continuationLabels[next?.song?.smartRecommendationSource] ||
                    'После очереди',
                  empty: 'Нет похожих треков',
                  error: 'Не удалось подобрать',
                }[playback.smartStatus]}
        </span>
      )}
      {playback.smart &&
        !playback.externalActive &&
        ['error', 'empty'].includes(playback.smartStatus) && (
          <button className="music-smart-retry" onClick={playback.retrySmart}>
            Повторить
          </button>
        )}
    </div>
  )
}

export function TransportControls({ playback, large = false }) {
  return (
    <div
      className={`music-player-controls ${large ? 'music-player-controls-large' : ''}`}
    >
      <button
        className="music-player-button music-player-mode"
        aria-label="Перемешать"
        aria-pressed={playback.shuffle}
        disabled={
          !playback.ready ||
          playback.externalActive ||
          playback.current.isRadio ||
          (playback.state.playIndex != null &&
            playback.state.autoPlay !== false)
        }
        onClick={playback.toggleShuffle}
      >
        <LuShuffle />
      </button>
      <button
        className="music-player-button"
        aria-label="Предыдущий трек"
        disabled={!playback.ready || playback.externalActive}
        onClick={playback.previous}
      >
        <LuSkipBack />
      </button>
      <button
        className="music-player-button music-player-toggle"
        aria-label={
          playback.media.paused ? 'Продолжить воспроизведение' : 'Пауза'
        }
        disabled={!playback.ready}
        onClick={playback.toggle}
      >
        {playback.media.paused ? <LuPlay /> : <LuPause />}
      </button>
      <button
        className="music-player-button"
        aria-label="Следующий трек"
        disabled={!playback.ready || playback.externalActive}
        onClick={playback.next}
      >
        <LuSkipForward />
      </button>
      <RepeatButton playback={playback} />
      <SmartToggle playback={playback} />
    </div>
  )
}

export function SeekControl({ playback, showTimes = true }) {
  return playback.current.isRadio ? (
    <div className="music-player-live">
      <span />
      Прямой эфир
    </div>
  ) : (
    <SeekSlider
      key={`${playback.externalSource || 'library'}:${playback.current.uuid}`}
      playback={playback}
      showTimes={showTimes}
    />
  )
}

function SeekSlider({ playback, showTimes }) {
  const { media, duration } = playback
  const [draft, setDraft] = useState(null)
  const pointer = useRef(null)
  const elapsed = Math.max(0, Math.min(draft?.value ?? media.elapsed, duration))
  const disabled = !playback.ready || !media.duration

  // Keep the thumb under the pointer, then at the requested position until the
  // asynchronous media/SDK update catches up. Never seek on every drag event.
  useEffect(() => {
    if (
      draft?.pending &&
      (media.elapsed === draft.value ||
        (media.elapsed !== draft.from &&
          Math.abs(media.elapsed - draft.value) <= 1))
    )
      setDraft(null)
  }, [draft, media.elapsed])
  useEffect(() => {
    if (!draft?.pending) return
    const timeout = setTimeout(() => setDraft(null), 2000)
    return () => clearTimeout(timeout)
  }, [draft])
  useEffect(() => {
    if (disabled || media.error) {
      pointer.current = null
      setDraft(null)
    }
  }, [disabled, media.error])

  const commit = (value) => {
    setDraft({ value, from: media.elapsed, pending: true })
    playback.seek(value)
  }
  const cancel = () => {
    if (pointer.current === null) return
    pointer.current = null
    setDraft(null)
  }

  return (
    <div className="music-player-seek">
      {showTimes && <time>{formatPlaybackTime(elapsed)}</time>}
      <input
        type="range"
        min="0"
        max={duration || 1}
        step="0.1"
        value={elapsed}
        style={{
          background: `linear-gradient(to right, #ededf0 ${duration ? (elapsed / duration) * 100 : 0}%, #ffffff30 0)`,
        }}
        aria-label="Позиция воспроизведения"
        disabled={disabled}
        onPointerDown={(event) => {
          if (event.button !== 0) return
          pointer.current = event.pointerId
          setDraft({ value: elapsed, pending: false })
          event.currentTarget.setPointerCapture?.(event.pointerId)
        }}
        onChange={(event) => {
          const value = Number(event.target.value)
          if (pointer.current !== null) setDraft({ value, pending: false })
          else commit(value)
        }}
        onPointerUp={(event) => {
          if (pointer.current !== event.pointerId) return
          pointer.current = null
          commit(Number(event.currentTarget.value))
        }}
        onPointerCancel={cancel}
        onLostPointerCapture={cancel}
        onBlur={cancel}
      />
      {showTimes && (
        <time>−{formatPlaybackTime(Math.max(0, duration - elapsed))}</time>
      )}
    </div>
  )
}

export function QueueContents({ playback }) {
  const { state, currentIndex, playIndex, removeTrack, moveTrack } = playback
  const current = playback.libraryCurrent || playback.current
  const queue = state.queue.slice(Math.max(0, currentIndex))
  const [dragged, setDragged] = useState(null)
  if (!queue.length)
    return (
      <p className="music-queue-empty">Выберите песню, чтобы начать слушать.</p>
    )
  return (
    <div className="music-queue-list">
      {queue.map((track, offset) => {
        const index = currentIndex + offset
        const isCurrent = track.uuid === current.uuid
        const editable =
          !playback.externalActive &&
          !isCurrent &&
          (state.playIndex == null || state.autoPlay === false)
        return (
          <div
            className={`music-queue-row ${isCurrent ? 'is-current' : ''}`}
            key={track.uuid}
            draggable={editable}
            onDragStart={(event) => {
              setDragged(track.uuid)
              event.dataTransfer.effectAllowed = 'move'
              event.dataTransfer.setData('text/plain', track.uuid)
            }}
            onDragEnd={() => setDragged(null)}
            onDragOver={(event) => {
              if (editable && dragged) event.preventDefault()
            }}
            onDrop={(event) => {
              event.preventDefault()
              if (editable && dragged) moveTrack(dragged, track.uuid)
              setDragged(null)
            }}
          >
            <span className="music-queue-grip" aria-hidden="true">
              {isCurrent ? (
                <span className="music-queue-playing">♫</span>
              ) : (
                <LuGripVertical />
              )}
            </span>
            <button
              className="music-queue-track"
              onClick={() => playIndex(index)}
              disabled={playback.externalActive}
              aria-label={`Слушать ${track.name}`}
            >
              <span className="music-queue-art">
                <TrackArtwork track={track} />
              </span>
              <span>
                <strong>
                  {track.song?.smartRecommendation && (
                    <LuInfinity
                      className="music-queue-smart-mark"
                      aria-label={
                        continuationLabels[
                          track.song.smartRecommendationSource
                        ] || 'Умный подбор'
                      }
                    />
                  )}
                  {track.name}
                </strong>
                <small>
                  {track.singer ||
                    track.song?.artist ||
                    'Неизвестный исполнитель'}
                </small>
              </span>
            </button>
            {isCurrent ? (
              <small className="music-queue-current-label">
                {playback.externalActive ? 'На паузе' : 'Сейчас'}
              </small>
            ) : (
              <div className="music-queue-actions">
                <button
                  aria-label={`Выше: ${track.name}`}
                  disabled={!editable || offset < 2}
                  onClick={() =>
                    moveTrack(track.uuid, state.queue[index - 1]?.uuid)
                  }
                >
                  <LuChevronUp />
                </button>
                <button
                  aria-label={`Ниже: ${track.name}`}
                  disabled={!editable || index === state.queue.length - 1}
                  onClick={() =>
                    moveTrack(track.uuid, state.queue[index + 2]?.uuid || null)
                  }
                >
                  <LuChevronDown />
                </button>
                <button
                  aria-label={`Убрать из очереди: ${track.name}`}
                  disabled={!editable}
                  onClick={() => removeTrack(track.uuid)}
                >
                  <LuX />
                </button>
              </div>
            )}
          </div>
        )
      })}
      {queue.length === 1 && <p className="music-queue-empty">Очередь пуста</p>}
    </div>
  )
}

export function PlaybackQueue() {
  const playback = usePlayback()
  if (!playback.queueOpen) return null
  return (
    <aside className="music-queue" aria-label="Очередь воспроизведения">
      <header>
        <div>
          <h2>Далее</h2>
          <span>
            {Math.max(
              0,
              playback.state.queue.length - playback.currentIndex - 1,
            )}{' '}
            в очереди
          </span>
        </div>
        <button
          className="music-player-button"
          aria-label="Закрыть очередь"
          onClick={playback.closeQueue}
        >
          <LuX />
        </button>
      </header>
      <SmartQueueStatus playback={playback} />
      <QueueContents playback={playback} />
      {!!playback.state.queue.length && !playback.externalActive && (
        <ul className="music-queue-footer">
          <PlayerToolbar
            id={playback.current.trackId}
            isRadio={playback.current.isRadio}
          />
        </ul>
      )}
    </aside>
  )
}

export function VolumeControl({ playback }) {
  const { media } = playback
  const [unmuted, setUnmuted] = useState(0.5)
  return (
    <div className="music-player-volume">
      <button
        className="music-player-button"
        disabled={!playback.ready}
        aria-label={media.volume ? 'Выключить звук' : 'Включить звук'}
        onClick={() => {
          if (media.volume) {
            setUnmuted(media.volume)
            playback.volume(0)
          } else playback.volume(unmuted)
        }}
      >
        {media.volume ? <LuVolume2 /> : <LuVolumeX />}
      </button>
      <input
        type="range"
        min="0"
        max="1"
        step="0.01"
        value={media.volume}
        style={{
          background: `linear-gradient(to right, #ededf0 ${media.volume * 100}%, #ffffff30 0)`,
        }}
        disabled={!playback.ready}
        aria-label="Громкость"
        onChange={(event) => playback.volume(Number(event.target.value))}
      />
    </div>
  )
}

export default function DesktopPlayer() {
  const playback = usePlayback()
  const { current, media } = playback
  const title = current.name || 'Navidrome'
  const subtitle =
    current.uuid && media.error
      ? 'Не удалось воспроизвести — выберите другую песню'
      : current.singer || current.song?.artist || 'Выберите песню'
  return (
    <div className="music-player-desktop" aria-label="Плеер">
      {!playback.queueOpen &&
        !playback.nowPlayingOpen &&
        !playback.externalActive && (
          <ul className="music-player-shortcuts" aria-hidden="true">
            <PlayerToolbar id={current.trackId} isRadio={current.isRadio} />
          </ul>
        )}
      <TransportControls playback={playback} />
      <div className="music-player-display">
        <button
          className="music-player-art"
          disabled={!current.uuid}
          onClick={playback.openNowPlaying}
          aria-label={`Открыть плеер: ${title}`}
        >
          <TrackArtwork track={current} />
          <LuMaximize2 className="music-player-art-expand" />
        </button>
        <div className="music-player-display-content">
          <div className="music-player-title">
            <button onClick={playback.openNowPlaying} disabled={!current.uuid}>
              {title}
            </button>
            <div className="music-player-subtitle">
              <span aria-live="polite">{subtitle}</span>
              {playback.remoteSelected && (
                <span className="music-player-now-on">
                  Сейчас играет на:{' '}
                  {playback.bridge?.devices.find(
                    (d) => d.id === playback.bridge.remoteDeviceId,
                  )?.name || 'устройстве'}
                </span>
              )}
              <ExternalAttribution playback={playback} />
            </div>
          </div>
          <SeekControl playback={playback} />
        </div>
      </div>
      <VolumeControl playback={playback} />
      {playback.remoteSelected && (
        <span className="music-player-remote-indicator" aria-live="polite">
          Управляется
        </span>
      )}
      <DeviceSelector />
      <button
        className="music-player-button"
        aria-label="Развернуть плеер"
        title="Сейчас играет"
        disabled={!current.uuid}
        onClick={playback.openNowPlaying}
      >
        <LuMaximize2 />
      </button>
      <button
        className="music-player-button music-player-queue-button"
        aria-label="Очередь воспроизведения"
        aria-pressed={playback.queueOpen}
        onClick={playback.toggleQueue}
      >
        <LuListMusic />
      </button>
    </div>
  )
}
