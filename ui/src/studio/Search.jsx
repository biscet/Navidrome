import { useEffect, useState } from 'react'
import { Link, useHistory, useLocation } from 'react-router-dom'
import {
  Title,
  useDataProvider,
  ListContextProvider,
  BulkActionsToolbar,
  useRecordSelection,
} from 'react-admin'
import { useSelector } from 'react-redux'
import { useMediaQuery } from '@material-ui/core'
import { LuSearch, LuX } from 'react-icons/lu'
import { AlbumShelf, Artwork } from './Home'
import {
  ArtistLinkField,
  SongDatagrid,
  SongSimpleList,
  SongTitleField,
  SongContextMenu,
  DurationField,
  SongBulkActions,
} from '../common'
import { AlbumLinkField } from '../song/AlbumLinkField'

export function SearchField({ compact = false }) {
  const history = useHistory()
  const location = useLocation()
  const initial = new URLSearchParams(location.search).get('q') || ''
  const [value, setValue] = useState(initial)
  useEffect(() => {
    setValue(initial)
  }, [initial])
  useEffect(() => {
    if (
      !compact ||
      location.pathname === '/search' ||
      value === initial ||
      !value.trim()
    )
      return
    const timer = setTimeout(
      () => history.push('/search?q=' + encodeURIComponent(value.trim())),
      250,
    )
    return () => clearTimeout(timer)
  }, [compact, history, initial, location.pathname, value])
  return (
    <form
      className={`studio-search ${compact ? 'studio-search-compact' : ''}`}
      role="search"
      onSubmit={(e) => {
        e.preventDefault()
        history.push('/search?q=' + encodeURIComponent(value.trim()))
      }}
    >
      <LuSearch aria-hidden="true" />
      <input
        aria-label="Поиск музыки"
        placeholder={compact ? 'Поиск' : 'Песни, альбомы, исполнители'}
        value={value}
        onChange={(e) => {
          setValue(e.target.value)
          if (!compact || location.pathname === '/search')
            history.replace('/search?q=' + encodeURIComponent(e.target.value))
        }}
      />
      {value ? (
        <button
          type="button"
          aria-label="Очистить поиск"
          onClick={() => {
            setValue('')
            if (!compact || location.pathname === '/search')
              history.replace('/search')
          }}
        >
          <LuX />
        </button>
      ) : (
        <span className="studio-search-hint">Поиск</span>
      )}
    </form>
  )
}

const searchCache = new Map()

function SearchSongs({ songs, query, desktop }) {
  const [selectedIds, { select, toggle, clearSelection }] =
    useRecordSelection('song')
  useEffect(() => {
    clearSelection()
  }, [query, clearSelection])
  const context = {
    resource: 'song',
    basePath: '/song',
    ids: songs.map((song) => song.id),
    data: Object.fromEntries(songs.map((song) => [song.id, song])),
    selectedIds,
    onSelect: select,
    onToggleItem: toggle,
    onUnselectItems: clearSelection,
    currentSort: { field: 'title', order: 'ASC' },
    filterValues: { title: query },
    total: songs.length,
    loaded: true,
    loading: false,
    setSort: () => {},
  }
  return (
    <ListContextProvider value={context}>
      <BulkActionsToolbar>
        <SongBulkActions />
      </BulkActionsToolbar>
      {desktop ? (
        <SongDatagrid hasBulkActions>
          <SongTitleField source="title" sortable={false} />
          <ArtistLinkField source="artist" sortable={false} />
          <AlbumLinkField source="album" sortable={false} />
          <DurationField source="duration" sortable={false} />
          <SongContextMenu source="starred" label="" sortable={false} />
        </SongDatagrid>
      ) : (
        <SongSimpleList {...context} hasBulkActions />
      )}
    </ListContextProvider>
  )
}

export default function Search() {
  const query = (
    new URLSearchParams(useLocation().search).get('q') || ''
  ).trim()
  const provider = useDataProvider()
  const desktop = useMediaQuery('(min-width:960px)')
  const libraries = useSelector((state) => state.library.selectedLibraries)
  const cacheKey = JSON.stringify([query, libraries])
  const [result, setResult] = useState(() => searchCache.get(cacheKey) || null)
  const [error, setError] = useState(false)
  useEffect(() => {
    let active = true
    setResult(searchCache.get(cacheKey) || null)
    setError(false)
    if (!query) return
    const timer = setTimeout(() => {
      const params = (field) => ({
        pagination: { page: 1, perPage: 12 },
        sort: { field, order: 'ASC' },
        filter: {
          [field]: query,
          ...(libraries?.length ? { library_id: [...libraries] } : {}),
        },
      })
      Promise.all([
        provider.getList('album', params('name')),
        provider.getList('artist', params('name')),
        provider.getList('song', params('title')),
      ])
        .then(([albums, artists, songs]) => {
          if (active) {
            const next = {
              albums: albums.data,
              artists: artists.data,
              songs: songs.data,
            }
            searchCache.set(cacheKey, next)
            if (searchCache.size > 20)
              searchCache.delete(searchCache.keys().next().value)
            setResult(next)
          }
        })
        .catch(() => {
          if (active) setError(true)
        })
    }, 250)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [provider, query, libraries, cacheKey])
  return (
    <div className="studio-search-page">
      <Title title="Поиск" />
      <div className="studio-page-heading">
        <div>
          <h1>Поиск</h1>
        </div>
      </div>
      {!desktop && <SearchField />}
      {!query ? (
        <div className="studio-empty">
          <LuSearch />
          <h2>С чего начнём?</h2>
          <p>Введите название трека, альбома или имя исполнителя.</p>
        </div>
      ) : error ? (
        <div className="studio-empty" role="alert">
          <h2>Поиск недоступен</h2>
          <p>Проверьте соединение с сервером и повторите запрос.</p>
        </div>
      ) : !result ? (
        <div className="studio-empty" role="status">
          Ищем музыку…
        </div>
      ) : (
        <>
          {!result.albums.length &&
            !result.artists.length &&
            !result.songs.length && (
              <div className="studio-empty">
                <h2>Ничего не нашлось</h2>
                <p>Попробуйте другое название или более короткий запрос.</p>
              </div>
            )}
          {!!result.songs.length && (
            <section className="studio-shelf">
              <div className="studio-section-heading">
                <h2>Треки</h2>
                <Link
                  to={
                    '/song?sort=title&order=ASC&filter=' +
                    encodeURIComponent(JSON.stringify({ title: query }))
                  }
                >
                  Все треки
                </Link>
              </div>
              <SearchSongs
                songs={result.songs}
                query={query}
                desktop={desktop}
              />
            </section>
          )}
          <AlbumShelf
            title="Альбомы"
            albums={result.albums}
            to={
              '/album/all?sort=name&order=ASC&filter=' +
              encodeURIComponent(JSON.stringify({ name: query }))
            }
          />
          {!!result.artists.length && (
            <section className="studio-shelf">
              <div className="studio-section-heading">
                <h2>Исполнители</h2>
                <Link
                  to={
                    '/artist?sort=name&order=ASC&filter=' +
                    encodeURIComponent(JSON.stringify({ name: query }))
                  }
                >
                  Все исполнители
                </Link>
              </div>
              <div className="studio-artist-results">
                {result.artists.map((artist) => (
                  <Link key={artist.id} to={`/artist/${artist.id}/show`}>
                    <Artwork record={artist} />
                    <strong>{artist.name}</strong>
                  </Link>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  )
}
