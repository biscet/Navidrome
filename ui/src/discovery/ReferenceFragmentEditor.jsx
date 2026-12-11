import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { LuLoaderCircle, LuPause, LuPlay, LuRotateCcw } from 'react-icons/lu'
import subsonic from '../subsonic'
import { usePlayback } from '../studio/PlaybackContext'
import { discoveryRequest, subsonicCredentials } from './api'
import {
  formatFragmentDuration,
  formatFragmentTime,
  fragmentMaxSeconds,
  fragmentMinSeconds,
  isValidFragment,
  normalizeFragment,
  parseFragmentTime,
} from './fragmentTime'
import './referenceFragment.css'

const clamp = (number, min, max) => Math.max(min, Math.min(max, number))
const hundredths = (number) => Math.round(number * 100) / 100

function wavePath(peaks) {
  const points = peaks.map((peak, index) => [
    (index / Math.max(1, peaks.length - 1)) * 1000,
    Math.abs(clamp(Number(peak) || 0, -1, 1)) * 43,
  ])
  return `M0,50 ${points.map(([x, y]) => `L${x.toFixed(2)},${(50 - y).toFixed(2)}`).join(' ')} ${points
    .reverse()
    .map(([x, y]) => `L${x.toFixed(2)},${(50 + y).toFixed(2)}`)
    .join(' ')} Z`
}

export default function ReferenceFragmentEditor({
  track,
  value,
  onChange,
  onReadyChange,
  disabled = false,
  active = true,
}) {
  const playback = usePlayback()
  const audio = useRef(null)
  const surface = useRef(null)
  const drag = useRef(null)
  const request = useRef(null)
  const frame = useRef(null)
  const endTimer = useRef(null)
  const playRevision = useRef(0)
  const playIntent = useRef(null)
  const callbacks = useRef({ onChange, onReadyChange, playback })
  callbacks.current = { onChange, onReadyChange, playback }
  const [wave, setWave] = useState(null)
  const [waveState, setWaveState] = useState('idle')
  const [waveError, setWaveError] = useState('')
  const [retry, setRetry] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [loadingAudio, setLoadingAudio] = useState(false)
  const [audioError, setAudioError] = useState('')
  const [cursor, setCursor] = useState(0)
  const [fieldError, setFieldError] = useState('')
  const duration = wave?.id === track?.id ? wave.duration : 0
  const selection = normalizeFragment(value, duration)
  const selectionRef = useRef(selection)
  selectionRef.current = selection
  const valueRef = useRef(value)
  valueRef.current = value
  const allowed = active && !disabled
  const allowedRef = useRef(allowed)
  allowedRef.current = allowed
  const ready = !!duration && isValidFragment(selection)
  const [startText, setStartText] = useState(() =>
    formatFragmentTime(value?.startSeconds),
  )
  const [endText, setEndText] = useState(() =>
    formatFragmentTime(value?.endSeconds),
  )
  const preciseDraft = {
    startSeconds: parseFragmentTime(startText),
    endSeconds: parseFragmentTime(endText),
  }
  const fieldsValid =
    isValidFragment(preciseDraft) && preciseDraft.endSeconds <= duration
  const start = selection?.startSeconds || 0
  const end = selection?.endSeconds || 0
  const left = duration ? (start / duration) * 100 : 0
  const right = duration ? (end / duration) * 100 : 0
  const path = useMemo(() => (wave?.peaks ? wavePath(wave.peaks) : ''), [wave])
  const auditioning = playing || loadingAudio
  const [playTimeWhole, playTimeFraction = ''] = formatFragmentTime(
    playing ? cursor : start,
  ).split('.')
  const playTimeWidth =
    formatFragmentTime(Math.ceil(duration || end)).split('.')[0].length + 3

  const stop = useCallback(() => {
    playRevision.current += 1
    playIntent.current = null
    cancelAnimationFrame(frame.current)
    clearTimeout(endTimer.current)
    frame.current = null
    endTimer.current = null
    audio.current?.pause()
    setPlaying(false)
    setLoadingAudio(false)
  }, [])

  // A collapsed editor neither loads a track nor discards an already loaded wave.
  useEffect(() => {
    setWave(null)
    setWaveState('idle')
    setWaveError('')
    setAudioError('')
    setFieldError('')
    return () => {
      request.current?.controller.abort()
      request.current = null
      stop()
      audio.current?.removeAttribute('src')
      audio.current?.load()
    }
  }, [track?.id, stop])

  useEffect(() => {
    if (!active || !track?.id) return
    if (request.current?.id === track.id && request.current?.retry === retry)
      return
    request.current?.controller.abort()
    const controller = new AbortController()
    request.current = { id: track.id, retry, controller }
    setWaveState('loading')
    setWaveError('')
    discoveryRequest(`/reference/${encodeURIComponent(track.id)}/waveform`, {
      method: 'POST',
      body: JSON.stringify({ subsonic: subsonicCredentials() }),
      signal: controller.signal,
    })
      .then((result) => {
        if (controller.signal.aborted) return
        if (
          !Number.isFinite(result.duration) ||
          result.duration < fragmentMinSeconds ||
          !Array.isArray(result.peaks) ||
          !result.peaks.length ||
          result.peaks.some((peak) => !Number.isFinite(peak))
        )
          throw new Error('Не удалось прочитать звуковую волну этого трека.')
        setWave({
          id: track.id,
          duration: result.duration,
          peaks: result.peaks,
        })
        setWaveState('ready')
        const next = normalizeFragment(valueRef.current, result.duration)
        if (
          next.startSeconds !== valueRef.current?.startSeconds ||
          next.endSeconds !== valueRef.current?.endSeconds
        )
          callbacks.current.onChange(next)
      })
      .catch((error) => {
        if (controller.signal.aborted) return
        setWaveState('error')
        setWaveError(error.message || 'Не удалось загрузить звуковую волну.')
      })
  }, [active, track?.id, retry])

  useEffect(() => {
    callbacks.current.onReadyChange?.(ready && fieldsValid)
  }, [ready, fieldsValid])
  useEffect(() => () => callbacks.current.onReadyChange?.(false), [])

  useEffect(() => {
    setStartText(formatFragmentTime(start))
    setEndText(formatFragmentTime(end))
    setCursor(start)
    stop()
  }, [start, end, stop])
  useEffect(() => {
    if (!allowed) {
      stop()
      drag.current = null
    }
  }, [allowed, stop])
  useEffect(() => {
    if (!active) return
    const otherStarted = (event) => {
      if (event.target !== audio.current) stop()
    }
    const libraryAudio = playback.audio
    libraryAudio?.addEventListener('play', stop)
    document.addEventListener('play', otherStarted, true)
    window.addEventListener('pagehide', stop)
    const hidden = () => {
      if (document.hidden) stop()
    }
    document.addEventListener('visibilitychange', hidden)
    return () => {
      libraryAudio?.removeEventListener('play', stop)
      document.removeEventListener('play', otherStarted, true)
      window.removeEventListener('pagehide', stop)
      document.removeEventListener('visibilitychange', hidden)
    }
  }, [active, playback.audio, stop])
  useEffect(() => {
    if (playback.discoveryPreview?.id || playback.spotifyPlayback?.id) stop()
  }, [playback.discoveryPreview?.id, playback.spotifyPlayback?.id, stop])

  const commit = (next) => {
    stop()
    setAudioError('')
    setFieldError('')
    const normalized = normalizeFragment(next, duration)
    selectionRef.current = normalized
    callbacks.current.onChange(normalized)
  }

  const position = (clientX) => {
    const box = surface.current.getBoundingClientRect()
    return hundredths(
      clamp((clientX - box.left) / Math.max(1, box.width), 0, 1) * duration,
    )
  }
  const pointerDown = (event, kind = 'draw') => {
    if (
      !allowed ||
      !ready ||
      (event.button !== undefined && event.button !== 0)
    )
      return
    event.preventDefault()
    event.stopPropagation()
    stop()
    drag.current = {
      pointerId: event.pointerId,
      kind,
      anchor: position(event.clientX),
    }
    surface.current.setPointerCapture?.(event.pointerId)
    if (kind === 'draw') {
      const anchor = Math.min(
        duration - fragmentMinSeconds,
        drag.current.anchor,
      )
      drag.current.anchor = anchor
      commit({ startSeconds: anchor, endSeconds: anchor + fragmentMinSeconds })
    }
  }
  const pointerMove = (event) => {
    const gesture = drag.current
    if (!allowed || !gesture || gesture.pointerId !== event.pointerId) return
    event.preventDefault()
    const seconds = position(event.clientX)
    const current = selectionRef.current
    if (gesture.kind === 'start')
      commit({
        ...current,
        startSeconds: clamp(
          seconds,
          Math.max(0, current.endSeconds - fragmentMaxSeconds),
          current.endSeconds - fragmentMinSeconds,
        ),
      })
    else if (gesture.kind === 'end')
      commit({
        ...current,
        endSeconds: clamp(
          seconds,
          current.startSeconds + fragmentMinSeconds,
          Math.min(duration, current.startSeconds + fragmentMaxSeconds),
        ),
      })
    else {
      const anchor = gesture.anchor
      commit(
        seconds < anchor
          ? {
              startSeconds: Math.max(seconds, anchor - fragmentMaxSeconds),
              endSeconds: Math.max(anchor, seconds + fragmentMinSeconds),
            }
          : {
              startSeconds: anchor,
              endSeconds: clamp(
                seconds,
                anchor + fragmentMinSeconds,
                Math.min(duration, anchor + fragmentMaxSeconds),
              ),
            },
      )
    }
  }
  const pointerUp = (event) => {
    if (drag.current?.pointerId !== event.pointerId) return
    if (event.type !== 'pointercancel') pointerMove(event)
    drag.current = null
    if (surface.current.hasPointerCapture?.(event.pointerId))
      surface.current.releasePointerCapture(event.pointerId)
  }

  const handleKey = (event, kind) => {
    const steps = {
      ArrowLeft: -1,
      ArrowDown: -1,
      ArrowRight: 1,
      ArrowUp: 1,
      PageDown: -10,
      PageUp: 10,
    }
    if (
      !allowed ||
      !ready ||
      (!(event.key in steps) && !['Home', 'End'].includes(event.key))
    )
      return
    event.preventDefault()
    const min =
      kind === 'start'
        ? Math.max(0, end - fragmentMaxSeconds)
        : start + fragmentMinSeconds
    const max =
      kind === 'start'
        ? end - fragmentMinSeconds
        : Math.min(duration, start + fragmentMaxSeconds)
    const next =
      event.key === 'Home'
        ? min
        : event.key === 'End'
          ? max
          : (kind === 'start' ? start : end) +
            steps[event.key] * (event.shiftKey ? 10 : event.altKey ? 0.01 : 1)
    commit({
      ...selection,
      [kind === 'start' ? 'startSeconds' : 'endSeconds']: hundredths(
        clamp(next, min, max),
      ),
    })
  }

  const commitField = (kind) => {
    const seconds = parseFragmentTime(kind === 'start' ? startText : endText)
    if (seconds === null) {
      setStartText(formatFragmentTime(start))
      setEndText(formatFragmentTime(end))
      setFieldError('Введите время в формате 01:20 или 01:20.25.')
      return
    }
    const length = end - start
    if (kind === 'start') {
      const nextStart = clamp(seconds, 0, duration - fragmentMinSeconds)
      commit({
        startSeconds: nextStart,
        endSeconds:
          nextStart >= end
            ? nextStart + length
            : Math.min(end, nextStart + fragmentMaxSeconds),
      })
    } else {
      const nextEnd = clamp(seconds, fragmentMinSeconds, duration)
      commit({
        startSeconds:
          nextEnd <= start
            ? Math.max(0, nextEnd - length)
            : Math.max(start, nextEnd - fragmentMaxSeconds),
        endSeconds: nextEnd,
      })
    }
    const next = selectionRef.current
    setStartText(formatFragmentTime(next.startSeconds))
    setEndText(formatFragmentTime(next.endSeconds))
  }

  const updateCursor = useCallback(() => {
    const element = audio.current
    const interval = selectionRef.current
    if (!element || !interval) return
    if (!allowedRef.current || element.currentTime >= interval.endSeconds) {
      stop()
      element.currentTime = interval.endSeconds
      setCursor(interval.endSeconds)
      return
    }
    setCursor(
      clamp(element.currentTime, interval.startSeconds, interval.endSeconds),
    )
    if (!element.paused) frame.current = requestAnimationFrame(updateCursor)
  }, [stop])

  const started = () => {
    if (!allowedRef.current || !playIntent.current) return stop()
    const element = audio.current
    const interval = selectionRef.current
    setPlaying(true)
    setLoadingAudio(false)
    cancelAnimationFrame(frame.current)
    clearTimeout(endTimer.current)
    updateCursor()
    // The timer also bounds playback between animation frames; hidden pages stop.
    endTimer.current = setTimeout(
      () => {
        if (element.currentTime >= interval.endSeconds - 0.005) {
          stop()
          element.currentTime = interval.endSeconds
          setCursor(interval.endSeconds)
        } else if (!element.paused) started()
      },
      Math.max(
        10,
        ((interval.endSeconds - element.currentTime) * 1000) /
          (element.playbackRate || 1),
      ),
    )
  }

  const play = async () => {
    if (playing || loadingAudio) return stop()
    if (!allowed || !ready) return
    const element = audio.current
    const revision = ++playRevision.current
    playIntent.current = { revision, startSeconds: start }
    setAudioError('')
    setLoadingAudio(true)
    const other = callbacks.current.playback
    other.discoveryPreview?.stop()
    other.spotifyPlayback?.stop()
    other.audio?.pause()
    element.volume = other.audio?.volume ?? 1
    const source = subsonic.streamUrl(track.id)
    if (element.getAttribute('src') !== source) element.src = source
    try {
      element.currentTime = start
      setCursor(start)
      await element.play()
      if (
        (revision !== playRevision.current || !allowedRef.current) &&
        (!playIntent.current || playIntent.current.revision === revision)
      )
        element.pause()
    } catch {
      if (revision !== playRevision.current) return
      stop()
      setAudioError('Не удалось прослушать фрагмент. Повторите попытку.')
    }
  }

  const waveform = (highlighted = false) => (
    <svg
      className={`discovery-fragment-wave ${highlighted ? 'is-selected' : ''}`}
      viewBox="0 0 1000 100"
      preserveAspectRatio="none"
      aria-hidden="true"
      style={
        highlighted
          ? { clipPath: `inset(0 ${100 - right}% 0 ${left}%)` }
          : undefined
      }
    >
      <path d={path} />
    </svg>
  )

  // Retain the detached element until effect cleanup can release its stream.
  const registerAudio = useCallback((element) => {
    if (element) audio.current = element
  }, [])

  return (
    <section
      className={`discovery-fragment-editor ${disabled ? 'is-disabled' : ''}`}
      aria-label="Выбор фрагмента"
      aria-busy={waveState === 'loading'}
    >
      <div className="discovery-fragment-heading">
        <span>Выберите фрагмент</span>
        <span>
          {ready ? formatFragmentDuration(end - start) : 'От 1 до 120 секунд'}
        </span>
      </div>
      <div className="discovery-fragment-wave-frame">
        <div
          className="discovery-fragment-surface"
          ref={surface}
          role="group"
          aria-label="Звуковая волна и границы фрагмента"
          onPointerDown={pointerDown}
          onPointerMove={pointerMove}
          onPointerUp={pointerUp}
          onPointerCancel={pointerUp}
          onLostPointerCapture={() => {
            drag.current = null
          }}
        >
          {ready ? (
            <>
              <span className="discovery-fragment-midline" />
              <span
                className="discovery-fragment-selection"
                style={{ left: `${left}%`, width: `${right - left}%` }}
              />
              {waveform()}
              {waveform(true)}
              {['start', 'end'].map((kind) => (
                <button
                  key={kind}
                  type="button"
                  role="slider"
                  className={`discovery-fragment-handle is-${kind}`}
                  style={{ left: `${kind === 'start' ? left : right}%` }}
                  aria-label={
                    kind === 'start' ? 'Начало фрагмента' : 'Конец фрагмента'
                  }
                  aria-valuemin={
                    kind === 'start'
                      ? Math.max(0, end - fragmentMaxSeconds)
                      : start + fragmentMinSeconds
                  }
                  aria-valuemax={
                    kind === 'start'
                      ? end - fragmentMinSeconds
                      : Math.min(duration, start + fragmentMaxSeconds)
                  }
                  aria-valuenow={kind === 'start' ? start : end}
                  aria-valuetext={formatFragmentTime(
                    kind === 'start' ? start : end,
                  )}
                  aria-orientation="horizontal"
                  disabled={!allowed}
                  onPointerDown={(event) => pointerDown(event, kind)}
                  onKeyDown={(event) => handleKey(event, kind)}
                />
              ))}
              <span
                className={`discovery-fragment-cursor ${playing || cursor > start ? 'is-visible' : ''}`}
                style={{ left: `${duration ? (cursor / duration) * 100 : 0}%` }}
                aria-hidden="true"
              />
            </>
          ) : (
            <div
              className="discovery-fragment-wave-status"
              role={waveState === 'error' ? 'alert' : 'status'}
            >
              {waveState === 'error' ? (
                <>
                  <span>{waveError}</span>
                  <button
                    type="button"
                    className="discovery-text-button"
                    onClick={() => setRetry((previous) => previous + 1)}
                    disabled={!allowed}
                  >
                    <LuRotateCcw aria-hidden="true" />
                    Повторить
                  </button>
                </>
              ) : (
                <>
                  <LuLoaderCircle
                    className="discovery-spin"
                    aria-hidden="true"
                  />
                  <span>Загружаем звуковую волну…</span>
                </>
              )}
            </div>
          )}
        </div>
        <div className="discovery-fragment-ruler" aria-hidden="true">
          {[0, 0.25, 0.5, 0.75, 1].map((part) => (
            <span key={part}>
              {duration ? formatFragmentTime(Math.floor(duration * part)) : '—'}
            </span>
          ))}
        </div>
      </div>
      <div className="discovery-fragment-controls">
        <div className="discovery-fragment-fields">
          {[
            ['start', 'Начало', startText, setStartText],
            ['end', 'Конец', endText, setEndText],
          ].map(([kind, label, text, setText]) => (
            <label key={kind} className="discovery-fragment-time">
              <span>{label}</span>
              <input
                type="text"
                inputMode="decimal"
                aria-label={`${label}, время фрагмента`}
                value={text}
                disabled={!allowed || !ready}
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => {
                  stop()
                  setText(event.target.value)
                }}
                onBlur={() => {
                  if (allowed && ready) commitField(kind)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    commitField(kind)
                  }
                  if (event.key === 'Escape') {
                    event.preventDefault()
                    setText(formatFragmentTime(kind === 'start' ? start : end))
                    setFieldError('')
                  }
                }}
              />
            </label>
          ))}
        </div>
        <button
          type="button"
          className="discovery-fragment-listen"
          onClick={play}
          disabled={!allowed || !ready}
          aria-pressed={playing}
          aria-label={
            auditioning ? 'Остановить фрагмент' : 'Прослушать фрагмент'
          }
        >
          {loadingAudio ? (
            <LuLoaderCircle className="discovery-spin" aria-hidden="true" />
          ) : playing ? (
            <LuPause aria-hidden="true" />
          ) : (
            <LuPlay aria-hidden="true" />
          )}
          <span className="discovery-fragment-listen-label" aria-hidden="true">
            <span className={auditioning ? 'is-hidden' : undefined}>
              Прослушать
            </span>
            <span className={auditioning ? undefined : 'is-hidden'}>
              Остановить
            </span>
          </span>
          <span
            className="discovery-fragment-play-time"
            style={{ width: `${playTimeWidth}ch` }}
          >
            {playTimeWhole}.{playTimeFraction.padEnd(2, '0')}
          </span>
        </button>
      </div>
      <p
        className={`discovery-fragment-hint ${fieldError || audioError ? 'is-error' : ''}`}
        role={fieldError || audioError ? 'alert' : undefined}
      >
        {fieldError ||
          audioError ||
          'Выделите участок на волне или передвиньте границы. От 1 до 120 секунд.'}
      </p>
      <audio
        ref={registerAudio}
        preload="none"
        onPlaying={started}
        onPause={() => {
          cancelAnimationFrame(frame.current)
          clearTimeout(endTimer.current)
          setPlaying(false)
          setLoadingAudio(false)
        }}
        onEnded={stop}
        onLoadedMetadata={() => {
          if (allowedRef.current && playIntent.current)
            audio.current.currentTime = playIntent.current.startSeconds
        }}
        onTimeUpdate={() => {
          if (
            audio.current?.currentTime >=
            (selectionRef.current?.endSeconds || Infinity)
          )
            updateCursor()
        }}
        onError={() => {
          if (audio.current?.getAttribute('src')) {
            stop()
            setAudioError('Не удалось прослушать фрагмент. Повторите попытку.')
          }
        }}
      />
    </section>
  )
}
