import React, { useCallback, useEffect, useMemo } from 'react'
import {
  BulkActionsToolbar,
  TextField,
  NumberField,
  useVersion,
  useListContext,
  useTranslate,
  FunctionField,
} from 'react-admin'
import clsx from 'clsx'
import {
  Button,
  Card,
  IconButton,
  Tooltip,
  useMediaQuery,
} from '@material-ui/core'
import ArrowUpwardIcon from '@material-ui/icons/ArrowUpward'
import ArrowDownwardIcon from '@material-ui/icons/ArrowDownward'
import { makeStyles } from '@material-ui/core/styles'
import ReactDragListView from 'react-drag-listview'
import {
  DurationField,
  SongInfo,
  SongContextMenu,
  SongDatagrid,
  SongTitleField,
  QualityInfo,
  useSelectedFields,
  useResourceRefresh,
  DateField,
  ArtistLinkField,
  RatingField,
  ToggleFieldsMenu,
} from '../common'
import { AlbumLinkField } from '../song/AlbumLinkField'
import PlaylistSongBulkActions from './PlaylistSongBulkActions'
import ExpandInfoDialog from '../dialogs/ExpandInfoDialog'
import config from '../config'
import { usePlaylistReorder } from './usePlaylistReorder'

const useStyles = makeStyles(
  (theme) => ({
    root: {},
    main: {
      display: 'flex',
    },
    content: {
      marginTop: 0,
      transition: theme.transitions.create('margin-top'),
      position: 'relative',
      flex: '1 1 auto',
      [theme.breakpoints.down('xs')]: {
        boxShadow: 'none',
      },
    },
    bulkActionsDisplayed: {
      marginTop: -theme.spacing(8),
      transition: theme.transitions.create('margin-top'),
    },
    actions: {
      zIndex: 2,
      display: 'flex',
      justifyContent: 'flex-end',
      flexWrap: 'wrap',
    },
    noResults: { padding: 20 },
    toolbar: {
      justifyContent: 'flex-start',
    },
    row: {
      '&:hover': {
        '& $contextMenu': {
          visibility: 'visible',
        },
        '& $ratingField': {
          visibility: 'visible',
        },
      },
    },
    contextMenu: {
      visibility: (props) => (props.isDesktop ? 'hidden' : 'visible'),
    },
    ratingField: {
      visibility: 'hidden',
    },
  }),
  { name: 'RaList' },
)

const ReorderableList = ({ readOnly, children, ...rest }) => {
  if (readOnly) {
    return children
  }
  return <ReactDragListView {...rest}>{children}</ReactDragListView>
}

const PlaylistSongs = ({ playlistId, readOnly, actions, ...props }) => {
  const listContext = useListContext()
  const {
    data,
    ids,
    selectedIds,
    onUnselectItems,
    refetch,
    setPage,
    total,
    currentSort,
    setSort,
    loading,
    error,
  } = listContext
  const isDesktop = useMediaQuery((theme) => theme.breakpoints.up('md'))
  const classes = useStyles({ isDesktop })
  const translate = useTranslate()
  const {
    reorder,
    nativeOrder,
    pending: reordering,
    refreshFailed,
    retryRefresh,
  } = usePlaylistReorder({
    playlistId,
    readOnly,
    currentSort,
    data,
    loading,
    error,
    refetch,
    onUnselectItems,
  })
  const version = useVersion()
  useResourceRefresh('song', 'playlist')

  useEffect(() => {
    setPage(1)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }, [playlistId, setPage])

  const onAddToPlaylist = useCallback(
    (pls) => {
      if (pls.id === playlistId) {
        refetch()
      }
    },
    [playlistId, refetch],
  )

  const handleDragEnd = useCallback(
    (from, to) => {
      if (from === to || !ids[from] || !ids[to]) return
      const toId = ids[to]
      const fromId = ids[from]
      reorder(fromId, toId)
    },
    [reorder, ids],
  )

  const toggleableFields = useMemo(() => {
    return {
      trackNumber: isDesktop && <TextField source="id" label={'#'} />,
      title: <SongTitleField source="title" showTrackNumbers={false} />,
      album: isDesktop && <AlbumLinkField source="album" />,
      artist: isDesktop && <ArtistLinkField source="artist" />,
      albumArtist: isDesktop && <ArtistLinkField source="albumArtist" />,
      duration: (
        <DurationField source="duration" className={classes.draggable} />
      ),
      year: isDesktop && (
        <FunctionField
          source="year"
          render={(r) => r.year || ''}
          sortByOrder={'DESC'}
        />
      ),
      playCount: isDesktop && (
        <NumberField source="playCount" sortByOrder={'DESC'} />
      ),
      playDate: isDesktop && (
        <DateField source="playDate" sortByOrder={'DESC'} showTime />
      ),
      quality: isDesktop && <QualityInfo source="quality" sortable={false} />,
      channels: isDesktop && <NumberField source="channels" />,
      bpm: isDesktop && <NumberField source="bpm" />,
      genre: <TextField source="genre" />,
      rating: config.enableStarRating && (
        <RatingField
          source="rating"
          sortByOrder={'DESC'}
          resource={'song'}
          className={classes.ratingField}
        />
      ),
    }
  }, [isDesktop, classes.draggable, classes.ratingField])

  const columns = useSelectedFields({
    resource: 'playlistTrack',
    columns: toggleableFields,
    defaultOff: [
      'channels',
      'quality',
      'bpm',
      'year',
      'playCount',
      'playDate',
      'albumArtist',
      'genre',
      'rating',
    ],
  })

  return (
    <>
      {(isDesktop || (!readOnly && !nativeOrder)) && (
        <div className="music-detail-track-toolbar">
          {!readOnly && !nativeOrder && (
            <Button
              size="small"
              color="primary"
              disabled={reordering}
              onClick={() => {
                onUnselectItems()
                setSort('id', 'ASC')
              }}
            >
              Порядок плейлиста
            </Button>
          )}
          {isDesktop && <ToggleFieldsMenu resource="playlistTrack" />}
        </div>
      )}
      {refreshFailed && (
        <div role="alert" className="music-playlist-refresh-error">
          Не удалось обновить порядок песен. Обновите список перед следующим
          изменением.
          <Button onClick={retryRefresh} color="primary">
            Повторить
          </Button>
        </div>
      )}
      <div className={classes.main}>
        <Card
          className={clsx(classes.content, 'music-detail-song-table', {
            [classes.bulkActionsDisplayed]: selectedIds.length > 0,
          })}
          key={version}
        >
          {!readOnly && !reordering && (
            <BulkActionsToolbar>
              <PlaylistSongBulkActions
                playlistId={playlistId}
                onUnselectItems={onUnselectItems}
                readOnly={readOnly}
              />
            </BulkActionsToolbar>
          )}
          <ReorderableList
            readOnly={readOnly || !isDesktop || !nativeOrder}
            onDragEnd={handleDragEnd}
            nodeSelector={'tbody tr'}
            ignoreSelector={'button, a, input'}
          >
            <SongDatagrid
              {...listContext}
              playbackSource={{
                resource: 'playlistTrack',
                filter: { playlist_id: playlistId },
                sort: currentSort || { field: 'id', order: 'ASC' },
              }}
              hasBulkActions={!readOnly}
              contextAlwaysVisible={!isDesktop}
              classes={{ row: classes.row }}
            >
              {columns}
              {!isDesktop && !readOnly && nativeOrder && (
                <FunctionField
                  label=""
                  sortable={false}
                  render={(record) => (
                    <span
                      className="music-playlist-order"
                      onClick={(event) => event.stopPropagation()}
                    >
                      <Tooltip
                        title={translate('music.moveEarlier', {
                          _: 'Переместить выше',
                        })}
                      >
                        <span>
                          <IconButton
                            aria-label={translate('music.moveEarlier', {
                              _: 'Переместить выше',
                            })}
                            disabled={reordering || Number(record.id) <= 1}
                            onClick={(event) => {
                              event.stopPropagation()
                              reorder(record.id, Number(record.id) - 1)
                            }}
                          >
                            <ArrowUpwardIcon fontSize="small" />
                          </IconButton>
                        </span>
                      </Tooltip>
                      <Tooltip
                        title={translate('music.moveLater', {
                          _: 'Переместить ниже',
                        })}
                      >
                        <span>
                          <IconButton
                            aria-label={translate('music.moveLater', {
                              _: 'Переместить ниже',
                            })}
                            disabled={reordering || Number(record.id) >= total}
                            onClick={(event) => {
                              event.stopPropagation()
                              reorder(record.id, Number(record.id) + 1)
                            }}
                          >
                            <ArrowDownwardIcon fontSize="small" />
                          </IconButton>
                        </span>
                      </Tooltip>
                    </span>
                  )}
                />
              )}
              <SongContextMenu
                onAddToPlaylist={onAddToPlaylist}
                showLove={true}
                className={classes.contextMenu}
              />
            </SongDatagrid>
          </ReorderableList>
        </Card>
      </div>
      <ExpandInfoDialog content={<SongInfo />} />
      {React.cloneElement(props.pagination, listContext)}
    </>
  )
}

const SanitizedPlaylistSongs = (props) => {
  const { loaded, ...rest } = props
  return (
    <>
      {(loaded || props.ids?.length > 0 || props.error) && (
        <PlaylistSongs
          playlistId={props.id}
          actions={props.actions}
          pagination={props.pagination}
          {...rest}
        />
      )}
    </>
  )
}

export default SanitizedPlaylistSongs
