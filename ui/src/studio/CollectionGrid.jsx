import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useListContext, useTranslate } from 'react-admin'
import { useDrag } from 'react-dnd'
import { LuPlay, LuPencil, LuGrid2X2, LuList } from 'react-icons/lu'
import { Artwork } from './Home'
import { ArtistContextMenu, isWritable } from '../common'
import { DraggableTypes } from '../consts'
import { useSourcePlayback } from '../common/useSourcePlayback'

export function ViewSwitch({ table, setTable }) {
  return (
    <div className="studio-view-switch" role="group" aria-label="Вид коллекции">
      <button aria-pressed={!table} onClick={() => setTable(false)}>
        <LuGrid2X2 />
        Обложки
      </button>
      <button aria-pressed={table} onClick={() => setTable(true)}>
        <LuList />
        Таблица
      </button>
    </div>
  )
}

function CollectionCard({ record, kind }) {
  const translate = useTranslate()
  const [busy, setBusy] = useState(false)
  const playSource = useSourcePlayback({
    resource: 'playlistTrack',
    filter: { playlist_id: record.id },
    sort: { field: 'id', order: 'ASC' },
  })
  const [, dragRef] = useDrag(
    () => ({
      type: DraggableTypes.ARTIST,
      item: { artistIds: [record.id] },
    }),
    [record.id, kind],
  )
  const play = async () => {
    setBusy(true)
    try {
      await playSource()
    } finally {
      setBusy(false)
    }
  }
  return (
    <article
      ref={kind === 'artist' ? dragRef : undefined}
      className={`studio-collection-card studio-collection-${kind}`}
    >
      <div className="studio-cover-wrap">
        <Link className="studio-cover-link" to={`/${kind}/${record.id}/show`}>
          <Artwork record={record} />
        </Link>
        {kind === 'playlist' && (
          <button
            className="studio-collection-play"
            aria-label={`Слушать ${record.name}`}
            disabled={busy}
            onClick={play}
          >
            <LuPlay />
          </button>
        )}
      </div>
      <div className="studio-collection-meta">
        <div>
          <Link
            className="studio-album-title"
            to={`/${kind}/${record.id}/show`}
          >
            {record.name}
          </Link>
          <p>
            {kind === 'artist'
              ? `${record.albumCount || 0} ${translate('resources.album.name', { smart_count: record.albumCount || 0 }).toLowerCase()}`
              : `${record.songCount || 0} ${translate('resources.song.name', { smart_count: record.songCount || 0 }).toLowerCase()}`}
          </p>
        </div>
        {kind === 'artist' ? (
          <ArtistContextMenu record={record} />
        ) : (
          isWritable(record.ownerId) && (
            <Link
              className="studio-icon-button"
              to={`/playlist/${record.id}`}
              aria-label={`Изменить ${record.name}`}
            >
              <LuPencil />
            </Link>
          )
        )}
      </div>
    </article>
  )
}

export default function CollectionGrid({ kind }) {
  const { ids = [], data = {}, loading } = useListContext()
  if (loading && !ids.length)
    return (
      <div className="studio-empty" role="status">
        Загружаем коллекцию…
      </div>
    )
  return (
    <div className="studio-collection-grid">
      {ids.map(
        (id) =>
          data[id] && <CollectionCard key={id} record={data[id]} kind={kind} />,
      )}
    </div>
  )
}
