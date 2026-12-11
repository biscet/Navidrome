import { useEffect, useRef, useState } from 'react'
import {
  LuArrowUpLeft,
  LuDisc3,
  LuHeart,
  LuInfo,
  LuLoaderCircle,
  LuPause,
  LuPlay,
  LuSearch,
} from 'react-icons/lu'
import { FaSpotify } from 'react-icons/fa'
import { discoveryRequest, externalLink } from './api'
import { previewSeconds } from './usePreview'
import { selectionSummary } from './choices'
import SearchInfoDialog from './SearchInfoDialog'
import './likedTracks.css'

const trackNoun = (count) =>
  ({ one: 'трек', few: 'трека', many: 'треков', other: 'трека' })[
    new Intl.PluralRules('ru').select(count)
  ]

function Artwork({ url }) {
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [url])
  return url && !failed ? (
    <img
      src={url}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  ) : (
    <LuDisc3 aria-hidden="true" />
  )
}

function Origin({ track, onInfo }) {
  const { discovery } = track
  if (!discovery)
    return <span className="discovery-like-origin is-legacy">Ранний поиск</span>
  const reference = discovery.reference
  const byTrack = discovery.input?.mode === 'track'
  const summary = byTrack
    ? reference?.title || 'Исходный трек'
    : selectionSummary(discovery.input?.preferences || {}) ||
      discovery.input?.text ||
      'По описанию'
  return (
    <button
      type="button"
      className="discovery-like-origin"
      onClick={() => onInfo(track)}
      aria-label={`Источник находки: ${track.title}`}
    >
      {byTrack ? (
        <LuArrowUpLeft aria-hidden="true" />
      ) : (
        <LuSearch aria-hidden="true" />
      )}
      <span>
        <small>{byTrack ? 'По треку' : 'По описанию'}</small>
        <strong title={summary}>{summary}</strong>
        {byTrack && reference?.artist && (
          <span title={reference.artist}>{reference.artist}</span>
        )}
      </span>
    </button>
  )
}

export default function LikedTracks({ feedback, preview, spotify, onSearch }) {
  const [tracks, setTracks] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [selected, setSelected] = useState(null)
  const [removing, setRemoving] = useState(new Set())
  const timers = useRef(new Set())
  const mounted = useRef(true)
  const playback = useRef({ preview, spotify })
  playback.current = { preview, spotify }
  const firstLoad = useRef(true)
  const loaded = useRef(false)
  const revision = feedback.revision || 0
  useEffect(() => {
    mounted.current = true
    const pendingTimers = timers.current
    return () => {
      mounted.current = false
      pendingTimers.forEach(window.clearTimeout)
    }
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    if (!loaded.current) setLoading(true)
    setError('')
    const refresh = () =>
      discoveryRequest('/likes', { signal: controller.signal })
        .then((data) => {
          if (!Array.isArray(data.tracks))
            throw new Error('Не удалось загрузить понравившиеся треки.')
          if (!controller.signal.aborted) {
            loaded.current = true
            setTracks(data.tracks)
          }
        })
        .catch((failure) => {
          if (!controller.signal.aborted) setError(failure.message)
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false)
        })
    // Refresh after every confirmed rating, including requests started on the
    // search tab. Let a local removal finish its 180 ms exit first.
    const timer = firstLoad.current ? null : window.setTimeout(refresh, 220)
    if (firstLoad.current) refresh()
    firstLoad.current = false
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [retry, revision])

  const remove = async (track) => {
    if (removing.has(track.id)) return
    const saved = await feedback.submit(track.id, null)
    if (!saved || !mounted.current) return
    if (playback.current.preview.id === track.id)
      playback.current.preview.stop()
    if (playback.current.spotify.id === track.id)
      playback.current.spotify.stop()
    setRemoving((previous) => new Set([...previous, track.id]))
    const timer = window.setTimeout(
      () => {
        timers.current.delete(timer)
        setTracks((previous) => previous.filter((item) => item.id !== track.id))
        setRemoving(
          (previous) => new Set([...previous].filter((id) => id !== track.id)),
        )
      },
      window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 180,
    )
    timers.current.add(timer)
  }

  return (
    <section
      className="discovery-likes"
      aria-label="Понравившиеся находки"
      aria-busy={loading}
    >
      <div className="discovery-likes-heading">
        <h2>Понравилось</h2>
        {!loading && !error && (
          <span>
            {tracks.length} {trackNoun(tracks.length)}
          </span>
        )}
      </div>
      {loading ? (
        <div className="discovery-likes-loading" role="status">
          <span className="discovery-motion-accessible">
            Загрузка понравившихся треков
          </span>
          {[0, 1, 2, 3].map((index) => (
            <div
              className="discovery-like-skeleton"
              key={index}
              aria-hidden="true"
            >
              <i />
              <span />
              <span />
            </div>
          ))}
        </div>
      ) : error ? (
        <div className="discovery-likes-message" role="alert">
          <p>{error}</p>
          <button
            type="button"
            className="discovery-text-button"
            onClick={() => setRetry((value) => value + 1)}
          >
            Повторить
          </button>
        </div>
      ) : !tracks.length ? (
        <div className="discovery-likes-empty" role="status">
          <LuHeart aria-hidden="true" />
          <h3>Пока нет понравившихся треков</h3>
          <p>Нажмите сердечко рядом с находкой.</p>
          <button type="button" className="studio-button" onClick={onSearch}>
            Найти музыку
          </button>
        </div>
      ) : (
        <>
          <div className="discovery-likes-columns" aria-hidden="true">
            <span>Песня</span>
            <span>Найдено из</span>
            <span />
          </div>
          <ul className="discovery-liked-list" aria-label="Понравившиеся треки">
            {tracks.map((track, index) => {
              const active = preview.id === track.id
              const spotifyActive = spotify.id === track.id
              const entry = feedback.entries[track.id] || {}
              const sourceUrl = externalLink(track.url)
              const spotifyUrl = externalLink(track.spotifyUrl)
              const seconds = previewSeconds(track)
              return (
                <li
                  key={track.id}
                  className={`discovery-like-row ${active || spotifyActive ? 'is-playing' : ''} ${removing.has(track.id) ? 'is-removing' : ''}`}
                  style={{ '--like-order': Math.min(index, 8) }}
                >
                  <div className="discovery-like-song">
                    <button
                      type="button"
                      className="discovery-like-cover"
                      disabled={!track.previewUrl || removing.has(track.id)}
                      aria-label={`${active ? 'Остановить' : 'Превью'}: ${track.title}`}
                      title={
                        track.previewUrl
                          ? `Превью · ${seconds} с`
                          : 'Превью недоступно'
                      }
                      onClick={() =>
                        active ? preview.stop() : preview.play(track)
                      }
                    >
                      <Artwork url={externalLink(track.artwork)} />
                      {track.previewUrl && (
                        <span
                          className={`discovery-like-cover-play ${active ? 'is-active' : ''}`}
                        >
                          {active && preview.loading ? (
                            <LuLoaderCircle className="discovery-spin" />
                          ) : active ? (
                            <LuPause />
                          ) : (
                            <LuPlay />
                          )}
                        </span>
                      )}
                    </button>
                    <div className="discovery-like-name">
                      <strong title={track.title}>
                        {track.title || 'Без названия'}
                      </strong>
                      <span title={track.artist}>
                        {track.artist || 'Неизвестный исполнитель'}
                      </span>
                      <small>
                        {sourceUrl ? (
                          <a
                            href={sourceUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {track.source || 'Каталог'}
                          </a>
                        ) : (
                          track.source || ''
                        )}
                        {active && (
                          <span className="discovery-like-time">
                            {' '}
                            ·{' '}
                            {Math.min(
                              seconds,
                              Math.floor(preview.elapsed || 0),
                            )}{' '}
                            / {seconds} с
                          </span>
                        )}
                      </small>
                    </div>
                  </div>
                  <Origin track={track} onInfo={setSelected} />
                  <div className="discovery-like-actions">
                    {spotifyUrl && (
                      <button
                        type="button"
                        disabled={
                          spotify.configured === false || removing.has(track.id)
                        }
                        className={spotifyActive ? 'is-active' : ''}
                        aria-label={`${spotifyActive ? 'Приостановить Spotify' : 'Слушать в Spotify'}: ${track.title}`}
                        title="Слушать в Spotify"
                        onClick={() =>
                          spotifyActive ? spotify.stop() : spotify.play(track)
                        }
                      >
                        {spotifyActive && spotify.loading ? (
                          <LuLoaderCircle className="discovery-spin" />
                        ) : spotifyActive ? (
                          <LuPause />
                        ) : (
                          <FaSpotify />
                        )}
                      </button>
                    )}
                    <button
                      type="button"
                      className="is-liked"
                      disabled={entry.pending || removing.has(track.id)}
                      aria-label={`Убрать из понравившихся: ${track.title}`}
                      title="Убрать из понравившихся"
                      aria-pressed="true"
                      onClick={() => remove(track)}
                    >
                      {entry.pending ? (
                        <LuLoaderCircle className="discovery-spin" />
                      ) : (
                        <LuHeart />
                      )}
                    </button>
                    <button
                      type="button"
                      aria-label={`О поиске: ${track.title}`}
                      title="О поиске"
                      onClick={() => setSelected(track)}
                    >
                      <LuInfo />
                    </button>
                  </div>
                  {entry.error && (
                    <p className="discovery-like-error" role="alert">
                      {entry.error}
                    </p>
                  )}
                </li>
              )
            })}
          </ul>
        </>
      )}
      {(preview.error || spotify.error) && (
        <p className="discovery-like-error" role="alert">
          {preview.error || spotify.error}
        </p>
      )}
      <SearchInfoDialog track={selected} onClose={() => setSelected(null)} />
    </section>
  )
}
