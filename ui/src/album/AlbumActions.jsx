import { useState } from 'react'
import { useDispatch } from 'react-redux'
import { useTranslate } from 'react-admin'
import { Button } from '@material-ui/core'
import PlayArrowIcon from '@material-ui/icons/PlayArrow'
import ShuffleIcon from '@material-ui/icons/Shuffle'
import PlaylistPlayIcon from '@material-ui/icons/PlaylistPlay'
import PlaylistAddIcon from '@material-ui/icons/PlaylistAdd'
import CloudDownloadOutlinedIcon from '@material-ui/icons/CloudDownloadOutlined'
import ShareIcon from '@material-ui/icons/Share'
import {
  playNext,
  addTracks,
  openAddToPlaylist,
  openDownloadMenu,
  DOWNLOAD_MENU_ALBUM,
  openShareMenu,
} from '../actions'
import { formatBytes } from '../utils'
import config from '../config'
import { useSourcePlayback } from '../common/useSourcePlayback'
import DetailActionsMenu from './DetailActionsMenu'
import { useDetailTracks } from './useDetailTracks'

const AlbumActions = ({ record = {} }) => {
  const dispatch = useDispatch()
  const translate = useTranslate()
  const source = {
    resource: 'song',
    filter: { album_id: record.id },
    sort: { field: 'album', order: 'ASC' },
  }
  const playSource = useSourcePlayback(source)
  const { withTracks, loading } = useDetailTracks(source)
  const [playing, setPlaying] = useState(false)
  const disabled = Boolean(
    record.missing || !record.songCount || loading || playing,
  )
  const play = async (shuffle = false) => {
    setPlaying(true)
    try {
      await playSource(undefined, { shuffle })
    } finally {
      setPlaying(false)
    }
  }
  const items = [
    {
      label: translate('resources.album.actions.playNext'),
      icon: <PlaylistPlayIcon />,
      onClick: () => withTracks((data, ids) => dispatch(playNext(data, ids))),
    },
    {
      label: translate('resources.album.actions.addToQueue'),
      icon: <PlaylistAddIcon />,
      onClick: () => withTracks((data, ids) => dispatch(addTracks(data, ids))),
    },
    {
      label: translate('resources.album.actions.addToPlaylist'),
      icon: <PlaylistAddIcon />,
      onClick: () =>
        withTracks((data, ids) =>
          dispatch(
            openAddToPlaylist({
              selectedIds: ids.filter((id) => !data[id].missing),
            }),
          ),
        ),
    },
    config.enableSharing && {
      label: translate('ra.action.share'),
      icon: <ShareIcon />,
      onClick: () => dispatch(openShareMenu([record.id], 'album', record.name)),
    },
    config.enableDownloads && {
      label: `${translate('ra.action.download')} (${formatBytes(record.size)})`,
      icon: <CloudDownloadOutlinedIcon />,
      onClick: () => dispatch(openDownloadMenu(record, DOWNLOAD_MENU_ALBUM)),
    },
  ]
  return (
    <>
      <Button
        onClick={() => play()}
        disabled={disabled}
        variant="contained"
        color="primary"
        startIcon={<PlayArrowIcon />}
      >
        {translate('resources.album.actions.playAll', { _: 'Играть' })}
      </Button>
      <Button
        onClick={() => play(true)}
        disabled={disabled}
        className="music-detail-shuffle"
        startIcon={<ShuffleIcon />}
      >
        {translate('resources.album.actions.shuffle')}
      </Button>
      <DetailActionsMenu
        id={`album-${record.id}`}
        items={items}
        disabled={disabled}
      />
    </>
  )
}

export default AlbumActions
