import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  Title,
  useDataProvider,
  useNotify,
  useTranslate,
  useVersion,
} from 'react-admin'
import { useDispatch, useSelector } from 'react-redux'
import {
  LuArrowUpRight,
  LuPlay,
  LuShuffle,
  LuHeadphones,
  LuDisc3,
} from 'react-icons/lu'
import subsonic from '../subsonic'
import {
  AlbumContextMenu,
  ArtistLinkField,
  PlayButton,
  useImageUrl,
} from '../common'
import { shuffleTracks } from '../actions'

export function Artwork({ record, className = '' }) {
  const { imgUrl } = useImageUrl(subsonic.getCoverArtUrl(record, 600, true))
  return (
    <div className={`studio-artwork ${className}`}>
      {imgUrl ? (
        <img src={imgUrl} alt={record.name || record.title} loading="lazy" />
      ) : (
        <LuDisc3 aria-hidden="true" />
      )}
    </div>
  )
}

export function AlbumCard({ record }) {
  return (
    <article className="studio-album-card">
      <div className="studio-cover-wrap">
        <Link to={`/album/${record.id}/show`} className="studio-cover-link">
          <Artwork record={record} />
        </Link>
        {!record.missing && (
          <PlayButton record={record} className="studio-cover-play" />
        )}
        <div className="studio-cover-menu">
          <AlbumContextMenu record={record} color="white" />
        </div>
      </div>
      <Link
        className="studio-album-title"
        to={`/album/${record.id}/show`}
        title={record.name}
      >
        {record.name}
      </Link>
      <ArtistLinkField record={record} className="studio-album-artist" />
    </article>
  )
}

export function AlbumShelf({ title, subtitle, albums, to }) {
  if (!albums.length) return null
  return (
    <section className="studio-shelf">
      <div className="studio-section-heading">
        <div>
          <h2>{title}</h2>
          {subtitle && <p>{subtitle}</p>}
        </div>
        {to && (
          <Link to={to}>
            Все <LuArrowUpRight aria-hidden="true" />
          </Link>
        )}
      </div>
      <div className="studio-album-grid">
        {albums.map((record) => (
          <AlbumCard key={record.id} record={record} />
        ))}
      </div>
    </section>
  )
}

const listParams = (field, filter = {}, perPage = 6) => ({
  pagination: { page: 1, perPage },
  sort: { field, order: 'DESC' },
  filter,
})

export default function Home() {
  const provider = useDataProvider()
  const dispatch = useDispatch()
  const notify = useNotify()
  const translate = useTranslate()
  const version = useVersion()
  const libraries = useSelector((state) => state.library.selectedLibraries)
  const [data, setData] = useState(null)
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let active = true
    setFailed(false)
    setData(null)
    Promise.all([
      provider.getList('album', listParams('recently_added')),
      provider.getList(
        'album',
        listParams('play_date', { recently_played: true }),
      ),
      provider.getList(
        'album',
        listParams('random', {
          seed: 'studio-daily-' + new Date().toDateString(),
        }),
      ),
    ])
      .then(([recent, played, discovery]) => {
        if (active)
          setData({
            recent: recent.data,
            played: played.data,
            discovery: discovery.data,
          })
      })
      .catch(() => {
        if (active) setFailed(true)
      })
    return () => {
      active = false
    }
  }, [provider, version, libraries, retry])

  const surprise = async () => {
    setBusy(true)
    try {
      const { data: songs } = await provider.getList(
        'song',
        listParams('random', {}, 40),
      )
      if (!songs.length) {
        notify('Нет треков для воспроизведения', 'info')
        return
      }
      dispatch(shuffleTracks(Object.fromEntries(songs.map((s) => [s.id, s]))))
    } catch {
      notify('Не удалось загрузить музыку. Попробуйте ещё раз.', 'warning')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="studio-home">
      <Title title="Слушать" />
      <div className="studio-page-heading">
        <div>
          <h1>Слушать</h1>
        </div>
        <button
          className="studio-button studio-button-subtle"
          onClick={surprise}
          disabled={busy || !data?.recent.length}
        >
          <LuShuffle aria-hidden="true" />
          {busy ? 'Загружаем…' : 'Перемешать всё'}
        </button>
      </div>
      {failed ? (
        <div className="studio-empty" role="alert">
          <LuHeadphones />
          <h2>Коллекция пока недоступна</h2>
          <p>Проверьте соединение с сервером и повторите загрузку.</p>
          <button
            className="studio-button"
            onClick={() => setRetry((n) => n + 1)}
          >
            Повторить
          </button>
        </div>
      ) : !data ? (
        <div
          className="studio-skeleton-grid"
          aria-label="Загрузка альбомов"
          aria-busy="true"
        >
          {Array.from({ length: 6 }, (_, i) => (
            <div className="studio-skeleton" key={i} />
          ))}
        </div>
      ) : !data.recent.length ? (
        <div className="studio-empty">
          <LuDisc3 />
          <h2>Здесь будет ваша музыка</h2>
          <p>
            Добавьте музыку в библиотеку Navidrome — альбомы появятся после
            сканирования.
          </p>
        </div>
      ) : (
        <>
          {!!data.played.length && (
            <section className="studio-continue">
              <div className="studio-section-heading">
                <h2>Вернуться к любимому</h2>
                <Link to="/album/recentlyPlayed">
                  История <LuArrowUpRight />
                </Link>
              </div>
              <div className="studio-continue-grid">
                {data.played.map((record) => (
                  <div className="studio-continue-card" key={record.id}>
                    <Link to={`/album/${record.id}/show`}>
                      <Artwork record={record} />
                      <span>
                        <strong>{record.name}</strong>
                        <small>{record.albumArtist || record.artist}</small>
                      </span>
                    </Link>
                    <PlayButton record={record} />
                  </div>
                ))}
              </div>
            </section>
          )}
          <AlbumShelf
            title={translate('resources.album.lists.recentlyAdded')}
            subtitle="Свежие пополнения вашей коллекции"
            albums={data.recent}
            to="/album/recentlyAdded"
          />
          <div className="studio-listening-note">
            <LuHeadphones aria-hidden="true" />
            <span>Хороший момент, чтобы услышать что-то заново.</span>
            <button onClick={surprise} disabled={busy}>
              <LuPlay aria-hidden="true" />
              Включить музыку
            </button>
          </div>
          <AlbumShelf
            title="На другой волне"
            subtitle="Знакомые альбомы в новом порядке"
            albums={data.discovery}
            to="/album/random"
          />
        </>
      )}
    </div>
  )
}
