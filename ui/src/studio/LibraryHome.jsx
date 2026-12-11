import { useEffect, useState } from 'react'
import { Link, useHistory, useLocation } from 'react-router-dom'
import { Title, useDataProvider, useVersion, useTranslate } from 'react-admin'
import { useSelector } from 'react-redux'
import {
  LuDisc3,
  LuMicVocal,
  LuMusic2,
  LuHeart,
  LuChevronRight,
} from 'react-icons/lu'
import { AlbumCard } from './Home'
import config from '../config'

const PAGE_SIZE = 24
const sections = [
  ['/artist', 'Исполнители', LuMicVocal],
  ['/album', 'Альбомы', LuDisc3],
  ['/song', 'Песни', LuMusic2],
  ...(config.enableFavourites ? [['/album/starred', 'Любимое', LuHeart]] : []),
]

export default function LibraryHome() {
  const provider = useDataProvider()
  const translate = useTranslate()
  const history = useHistory()
  const location = useLocation()
  const page = Math.max(
    1,
    Number(new URLSearchParams(location.search).get('page')) || 1,
  )
  const version = useVersion()
  const libraries = useSelector((state) => state.library.selectedLibraries)
  const [result, setResult] = useState(null)
  const [error, setError] = useState(false)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let active = true
    setResult(null)
    setError(false)
    provider
      .getList('album', {
        pagination: { page, perPage: PAGE_SIZE },
        sort: { field: 'recently_added', order: 'DESC' },
        filter: {},
      })
      .then((response) => {
        if (active) setResult(response)
      })
      .catch(() => {
        if (active) setError(true)
      })
    return () => {
      active = false
    }
  }, [provider, page, version, libraries, retry])
  const changePage = (next) => history.push(next === 1 ? '/' : '/?page=' + next)
  return (
    <div className="studio-library-home">
      <Title title="Медиатека" />
      <div className="studio-mobile-library">
        <h1>Медиатека</h1>
        <nav aria-label="Разделы медиатеки">
          {sections.map(([to, label, Icon]) => (
            <Link key={to} to={to}>
              <Icon />
              <span>{label}</span>
              <LuChevronRight />
            </Link>
          ))}
        </nav>
      </div>
      <div className="studio-page-heading">
        <h1>Недавно добавлено</h1>
        {result?.total > 0 && (
          <span className="studio-library-count">
            {result.total}{' '}
            {translate('resources.album.name', {
              smart_count: result.total,
            }).toLowerCase()}
          </span>
        )}
      </div>
      {error ? (
        <div className="studio-empty" role="alert">
          <h2>Медиатека недоступна</h2>
          <p>Проверьте соединение с сервером и повторите загрузку.</p>
          <button
            className="studio-button"
            onClick={() => setRetry((value) => value + 1)}
          >
            Повторить
          </button>
        </div>
      ) : !result ? (
        <div
          className="studio-skeleton-grid"
          aria-label="Загрузка медиатеки"
          aria-busy="true"
        >
          {Array.from({ length: 12 }, (_, i) => (
            <div key={i} className="studio-skeleton" />
          ))}
        </div>
      ) : !result.data.length ? (
        <div className="studio-empty">
          <LuDisc3 />
          <h2>В медиатеке пока нет альбомов</h2>
          <p>Музыка появится после сканирования вашей коллекции.</p>
        </div>
      ) : (
        <>
          <div className="studio-album-grid">
            {result.data.map((album) => (
              <AlbumCard key={album.id} record={album} />
            ))}
          </div>
          {result.total > PAGE_SIZE && (
            <nav className="studio-pagination" aria-label="Страницы медиатеки">
              <button
                className="studio-button studio-button-subtle"
                disabled={page === 1}
                onClick={() => changePage(page - 1)}
              >
                Назад
              </button>
              <span>
                {page} / {Math.ceil(result.total / PAGE_SIZE)}
              </span>
              <button
                className="studio-button studio-button-subtle"
                disabled={page * PAGE_SIZE >= result.total}
                onClick={() => changePage(page + 1)}
              >
                Далее
              </button>
            </nav>
          )}
        </>
      )}
    </div>
  )
}
