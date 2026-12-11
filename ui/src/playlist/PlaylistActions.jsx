import { useState } from 'react'
import { useDispatch } from 'react-redux'
import { useTranslate, useNotify } from 'react-admin'
import { useHistory } from 'react-router-dom'
import { Button } from '@material-ui/core'
import PlayArrowIcon from '@material-ui/icons/PlayArrow'
import ShuffleIcon from '@material-ui/icons/Shuffle'
import PlaylistPlayIcon from '@material-ui/icons/PlaylistPlay'
import PlaylistAddIcon from '@material-ui/icons/PlaylistAdd'
import CloudDownloadOutlinedIcon from '@material-ui/icons/CloudDownloadOutlined'
import QueueMusicIcon from '@material-ui/icons/QueueMusic'
import EditIcon from '@material-ui/icons/Edit'
import ShareIcon from '@material-ui/icons/Share'
import { httpClient } from '../dataProvider'
import {
  playNext,
  addTracks,
  openAddToPlaylist,
  openDownloadMenu,
  DOWNLOAD_MENU_PLAY,
  openShareMenu,
} from '../actions'
import { M3U_MIME_TYPE, REST_URL } from '../consts'
import { formatBytes } from '../utils'
import config from '../config'
import { isWritable } from '../common'
import { useSourcePlayback } from '../common/useSourcePlayback'
import DetailActionsMenu from '../album/DetailActionsMenu'
import { useDetailTracks } from '../album/useDetailTracks'

const PlaylistActions = ({ record = {} }) => {
  const dispatch = useDispatch()
  const translate = useTranslate()
  const history = useHistory()
  const notify = useNotify()
  const source = {
    resource: 'playlistTrack',
    filter: { playlist_id: record.id },
    sort: { field: 'id', order: 'ASC' },
  }
  const playSource = useSourcePlayback(source)
  const { withTracks, loading } = useDetailTracks(source)
  const [playing, setPlaying] = useState(false)
  const busy = loading || playing
  const empty = !record.songCount
  const play = async (shuffle = false) => {
    setPlaying(true)
    try {
      await playSource(undefined, { shuffle })
    } finally {
      setPlaying(false)
    }
  }
  const handleExport = async () => {
    try {
      const res = await httpClient(`${REST_URL}/playlist/${record.id}/tracks`, {
        headers: new Headers({ Accept: M3U_MIME_TYPE }),
      })
      const url = window.URL.createObjectURL(
        new Blob([res.body], { type: M3U_MIME_TYPE }),
      )
      const link = document.createElement('a')
      link.href = url
      link.download = `${record.name}.m3u`
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.URL.revokeObjectURL(url)
    } catch (error) {
      notify('ra.page.error', 'warning')
    }
  }
  const items = [
    isWritable(record.ownerId) && {
      label: translate('ra.action.edit'),
      icon: <EditIcon />,
      onClick: () => history.push(`/playlist/${record.id}`),
    },
    {
      label: translate('resources.album.actions.playNext'),
      icon: <PlaylistPlayIcon />,
      disabled: empty,
      onClick: () => withTracks((data, ids) => dispatch(playNext(data, ids))),
    },
    {
      label: translate('resources.album.actions.addToQueue'),
      icon: <PlaylistAddIcon />,
      disabled: empty,
      onClick: () => withTracks((data, ids) => dispatch(addTracks(data, ids))),
    },
    {
      label: translate('resources.album.actions.addToPlaylist'),
      icon: <PlaylistAddIcon />,
      disabled: empty,
      onClick: () =>
        withTracks((data, ids) =>
          dispatch(
            openAddToPlaylist({
              selectedIds: ids
                .filter((id) => !data[id].missing)
                .map((id) => data[id].mediaFileId || id),
            }),
          ),
        ),
    },
    config.enableSharing && {
      label: translate('ra.action.share'),
      icon: <ShareIcon />,
      onClick: () =>
        dispatch(openShareMenu([record.id], 'playlist', record.name)),
    },
    config.enableDownloads && {
      label: `${translate('ra.action.download')} (${formatBytes(record.size)})`,
      icon: <CloudDownloadOutlinedIcon />,
      onClick: () => dispatch(openDownloadMenu(record, DOWNLOAD_MENU_PLAY)),
    },
    {
      label: translate('resources.playlist.actions.export'),
      icon: <QueueMusicIcon />,
      onClick: handleExport,
    },
  ]
  return (
    <>
      <Button
        onClick={() => play()}
        disabled={busy || empty}
        variant="contained"
        color="primary"
        startIcon={<PlayArrowIcon />}
      >
        {translate('resources.album.actions.playAll', { _: 'Играть' })}
      </Button>
      <Button
        onClick={() => play(true)}
        disabled={busy || empty}
        className="music-detail-shuffle"
        startIcon={<ShuffleIcon />}
      >
        {translate('resources.album.actions.shuffle')}
      </Button>
      <DetailActionsMenu
        id={`playlist-${record.id}`}
        items={items}
        disabled={busy}
      />
    </>
  )
}

export default PlaylistActions
