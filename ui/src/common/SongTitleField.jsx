import { useContext, useState } from 'react'
import { useSelector } from 'react-redux'
import { LuDisc3, LuPlay, LuPause, LuAudioLines } from 'react-icons/lu'
import subsonic from '../subsonic'
import { SongSelectionContext } from './SongSelectionContext'

export function SongArtwork({ record }) {
  const [failed, setFailed] = useState('')
  const id = record.mediaFileId || record.id
  return (
    <span className="music-song-artwork">
      {record.album && failed !== id ? (
        <img
          loading="lazy"
          src={subsonic.getCoverArtUrl({ ...record, id }, 80, true)}
          alt=""
          onError={() => setFailed(id)}
        />
      ) : (
        <LuDisc3 />
      )}
    </span>
  )
}

export const SongTitleField = ({
  record = {},
  showTrackNumbers = false,
  showArtwork = false,
}) => {
  const selection = useContext(SongSelectionContext)
  const current = useSelector((state) => state?.player?.current || {})
  const isCurrent =
    current.trackId &&
    (current.trackId === record.id || current.trackId === record.mediaFileId)
  const Icon = isCurrent ? (current.paused ? LuPause : LuAudioLines) : LuPlay
  const subtitle = record.tags?.subtitle
  return (
    <div className={`music-song-title ${isCurrent ? 'is-current' : ''}`}>
      <span
        className={`music-song-leading ${showArtwork ? 'has-artwork' : ''}`}
      >
        {showArtwork && <SongArtwork record={record} />}
        {showTrackNumbers && (
          <span className="music-song-number">{record.trackNumber}</span>
        )}
        <button
          className="music-song-play"
          aria-label={`Слушать ${record.title}`}
          disabled={record.missing || !selection?.playSource}
          onClick={(event) => {
            event.stopPropagation()
            selection?.playSource(record.id)
          }}
        >
          <Icon />
        </button>
      </span>
      <span className="music-song-name" title={record.title}>
        {record.title}
        {subtitle && <small> ({subtitle})</small>}
      </span>
    </div>
  )
}
