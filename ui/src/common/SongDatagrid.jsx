import React, {
  isValidElement,
  useMemo,
  useCallback,
  useState,
  forwardRef,
  useRef,
} from 'react'
import {
  Datagrid,
  PureDatagridBody,
  PureDatagridRow,
  useTranslate,
  useListContext,
} from 'react-admin'
import {
  TableCell,
  TableRow,
  Typography,
  useMediaQuery,
} from '@material-ui/core'
import PropTypes from 'prop-types'
import { makeStyles } from '@material-ui/core/styles'
import AlbumIcon from '@material-ui/icons/Album'
import clsx from 'clsx'
import { useDrag } from 'react-dnd'
import Lightbox from 'react-image-lightbox'
import 'react-image-lightbox/style.css'
import subsonic from '../subsonic'
import { AlbumContextMenu } from '../common'
import { DraggableTypes } from '../consts'
import { useSourcePlayback } from './useSourcePlayback'
import { isSongRowAction, selectSongRows } from './songSelection'
import { SongSelectionContext } from './SongSelectionContext'
import { SongSelectionBar } from './SongSelectionBar'
import './library.css'

const useStyles = makeStyles({
  subtitle: {
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    verticalAlign: 'middle',
    display: 'flex',
    alignItems: 'center',
  },
  discIcon: {
    marginRight: '14px',
  },
  discCoverArt: {
    width: '48px',
    height: '48px',
    marginRight: '14px',
    objectFit: 'cover',
    borderRadius: '4px',
    flexShrink: 0,
    cursor: 'pointer',
  },
  row: {
    cursor: 'pointer',
    userSelect: 'none',
    '&:focus-visible': { outline: '2px solid #fa586a', outlineOffset: -2 },
    '&[aria-selected="true"]': { backgroundColor: 'rgba(250, 88, 106, 0.18)' },
    '&:hover': {
      '& $contextMenu': {
        visibility: 'visible',
      },
    },
  },
  missingRow: {
    cursor: 'inherit',
    opacity: 0.3,
  },
  headerStyle: {
    '& thead': {
      boxShadow: '0px 3px 3px rgba(0, 0, 0, 0.15)',
    },
    '& th': {
      fontWeight: 500,
      padding: '10px 12px',
    },
    '& td': { padding: '7px 12px' },
  },
  contextMenu: {
    visibility: (props) => (props.isDesktop ? 'hidden' : 'visible'),
  },
})

const DiscSubtitleRow = forwardRef(
  ({ record, onClick, colSpan, contextAlwaysVisible }, ref) => {
    const translate = useTranslate()
    const isDesktop = useMediaQuery((theme) => theme.breakpoints.up('md'))
    const classes = useStyles({ isDesktop })
    const [imageError, setImageError] = useState(false)
    const [isLightboxOpen, setLightboxOpen] = useState(false)
    const lightboxClosedAt = React.useRef(0)
    const handlePlaySubset = (discNumber) => () => {
      // Ignore clicks shortly after the lightbox was closed to prevent
      // mobile touch events from "falling through" the overlay and
      // triggering playback.
      if (Date.now() - lightboxClosedAt.current < 400) {
        return
      }
      onClick(discNumber)
    }

    const coverArtUrl = subsonic.getDiscCoverArtUrl(
      record.albumId,
      record.discNumber,
      record.updatedAt,
      96,
    )

    const fullImageUrl = subsonic.getDiscCoverArtUrl(
      record.albumId,
      record.discNumber,
      record.updatedAt,
    )

    const handleOpenLightbox = useCallback(
      (e) => {
        if (!imageError) {
          e.stopPropagation()
          setLightboxOpen(true)
        }
      },
      [imageError],
    )

    const handleCloseLightbox = useCallback(() => {
      lightboxClosedAt.current = Date.now()
      setLightboxOpen(false)
    }, [])

    const subtitle = record.discSubtitle
      ? record.discSubtitle
      : translate('resources.song.fields.disc', {
          discNumber: record.discNumber,
        })

    return (
      <TableRow
        hover
        ref={ref}
        onClick={handlePlaySubset(record.discNumber)}
        className={classes.row}
      >
        <TableCell colSpan={colSpan}>
          <Typography variant="h6" className={classes.subtitle}>
            {!imageError ? (
              <img
                src={coverArtUrl}
                className={classes.discCoverArt}
                alt=""
                onClick={handleOpenLightbox}
                onError={() => setImageError(true)}
              />
            ) : (
              <AlbumIcon className={classes.discIcon} fontSize={'small'} />
            )}
            {subtitle}
          </Typography>
          {isLightboxOpen && !imageError && (
            <Lightbox
              imagePadding={50}
              animationDuration={200}
              imageTitle={record.album + ' - ' + subtitle}
              mainSrc={fullImageUrl}
              onCloseRequest={handleCloseLightbox}
            />
          )}
        </TableCell>
        <TableCell>
          <AlbumContextMenu
            record={{ id: record.albumId }}
            discNumber={record.discNumber}
            showLove={false}
            className={classes.contextMenu}
            hideShare={true}
            hideInfo={true}
            visible={contextAlwaysVisible}
          />
        </TableCell>
      </TableRow>
    )
  },
)

DiscSubtitleRow.displayName = 'DiscSubtitleRow'

export const SongDatagridRow = ({
  record,
  children,
  firstTracksOfDiscs,
  contextAlwaysVisible,
  onClickSubset,
  onSongClick,
  onSongPlay,
  selectedDragIds,
  className,
  ...rest
}) => {
  const classes = useStyles()
  const dragging = useRef(false)
  const dragEndedAt = useRef(0)
  const fields = React.Children.toArray(children).filter((c) =>
    isValidElement(c),
  )

  const [, dragDiscRef] = useDrag(
    () => ({
      type: DraggableTypes.DISC,
      item: {
        discs: [
          {
            albumId: record?.albumId,
            discNumber: record?.discNumber,
          },
        ],
      },
      options: { dropEffect: 'copy' },
    }),
    [record],
  )

  const [, dragSongRef] = useDrag(
    () => ({
      type: DraggableTypes.SONG,
      item: () => {
        dragging.current = true
        return {
          ids: rest.selected
            ? selectedDragIds
            : [record?.mediaFileId || record?.id],
        }
      },
      end: () => {
        dragging.current = false
        dragEndedAt.current = Date.now()
      },
      options: { dropEffect: 'copy' },
    }),
    [record, rest.selected, selectedDragIds],
  )

  if (!record || !record.title) {
    return null
  }

  const canHandle = (event) =>
    !record.missing &&
    !isSongRowAction(event) &&
    !dragging.current &&
    Date.now() - dragEndedAt.current > 200

  const computedClasses = clsx(
    className,
    classes.row,
    record.missing && classes.missingRow,
  )
  const childCount = fields.length
  return (
    <>
      {firstTracksOfDiscs.has(record.id) && (
        <DiscSubtitleRow
          ref={dragDiscRef}
          record={record}
          onClick={onClickSubset}
          contextAlwaysVisible={contextAlwaysVisible}
          colSpan={
            childCount - (rest.hasBulkActions ? 0 : 1) + (rest.expand ? 1 : 0)
          }
        />
      )}
      <PureDatagridRow
        ref={dragSongRef}
        record={record}
        {...rest}
        rowClick={undefined}
        tabIndex={record.missing ? -1 : 0}
        aria-selected={!!rest.selected}
        onClickCapture={(event) => {
          if (event.target?.closest?.('input[type="checkbox"]'))
            onSongClick(record.id, { ctrlKey: true, checkboxOnly: true })
        }}
        onClick={(event) => {
          if (canHandle(event) && event.detail < 2)
            onSongClick(record.id, event)
        }}
        onDoubleClick={(event) => {
          if (canHandle(event)) onSongPlay(record.id)
        }}
        onKeyDown={(event) => {
          if (!canHandle(event)) return
          if (event.key === 'Enter') {
            event.preventDefault()
            event.stopPropagation()
            onSongPlay(record.id)
          } else if (event.key === ' ') {
            event.preventDefault()
            event.stopPropagation()
            onSongClick(record.id, { ...event, ctrlKey: true })
          }
        }}
        className={computedClasses}
      >
        {fields}
      </PureDatagridRow>
    </>
  )
}

SongDatagridRow.propTypes = {
  record: PropTypes.object,
  children: PropTypes.node,
  firstTracksOfDiscs: PropTypes.instanceOf(Set),
  contextAlwaysVisible: PropTypes.bool,
  onClickSubset: PropTypes.func,
}

SongDatagridRow.defaultProps = {
  onClickSubset: () => {},
}

const SongDatagridBody = ({
  contextAlwaysVisible,
  showDiscSubtitles,
  onSongClick,
  onSongPlay,
  playSource,
  ...rest
}) => {
  const { ids, data } = rest

  const playSubset = useCallback(
    (discNumber) => {
      playSource(undefined, {
        predicate: (song) => song.discNumber === discNumber,
      })
    },
    [playSource],
  )

  const firstTracksOfDiscs = useMemo(() => {
    if (!ids) {
      return new Set()
    }
    let foundSubtitle = false
    const set = new Set(
      ids
        .filter((i) => data[i])
        .reduce((acc, id) => {
          const last = acc && acc[acc.length - 1]
          foundSubtitle = foundSubtitle || data[id].discSubtitle
          if (
            acc.length === 0 ||
            (last && data[id].discNumber !== data[last].discNumber)
          ) {
            acc.push(id)
          }
          return acc
        }, []),
    )
    if (!showDiscSubtitles || (set.size < 2 && !foundSubtitle)) {
      set.clear()
    }
    return set
  }, [ids, data, showDiscSubtitles])

  return (
    <PureDatagridBody
      {...rest}
      row={
        <SongDatagridRow
          firstTracksOfDiscs={firstTracksOfDiscs}
          contextAlwaysVisible={contextAlwaysVisible}
          onClickSubset={playSubset}
          onSongClick={onSongClick}
          onSongPlay={onSongPlay}
          selectedDragIds={(rest.selectedIds || []).map(
            (id) => data[id]?.mediaFileId || id,
          )}
        />
      }
    />
  )
}

export const SongDatagrid = ({
  contextAlwaysVisible,
  showDiscSubtitles,
  playbackSource,
  smartFromTrack = false,
  ...rest
}) => {
  const classes = useStyles()
  const context = useListContext(rest)
  const {
    resource,
    currentSort,
    filterValues,
    ids = [],
    data = {},
    selectedIds = [],
    onSelect,
  } = context
  const isDesktop = useMediaQuery('(min-width:960px)')
  const [selectionMode, setSelectionMode] = useState(false)
  const selecting =
    rest.hasBulkActions !== false && (selectionMode || selectedIds.length > 0)
  const anchor = useRef(null)
  const playSource = useSourcePlayback(
    playbackSource || {
      resource,
      sort: currentSort,
      filter: filterValues,
      smartFromTrack,
    },
  )
  const select = (id, event) => {
    if (event.checkboxOnly) {
      anchor.current = id
      return
    }
    if (!selecting && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      anchor.current = id
      if (!isDesktop) return playSource(id)
      return
    }
    setSelectionMode(true)
    if (!onSelect) return
    const selectable = ids.filter((id) => !data[id]?.missing)
    onSelect(
      selectSongRows({
        ids: selectable,
        selectedIds,
        id,
        anchor: anchor.current,
        shiftKey: event.shiftKey,
        ctrlKey: event.ctrlKey || (selecting && !event.shiftKey),
        metaKey: event.metaKey,
      }),
    )
    if (!event.shiftKey) anchor.current = id
  }
  const enableSelection =
    rest.hasBulkActions !== false && onSelect
      ? (id) => {
          setSelectionMode(true)
          onSelect([id])
        }
      : null
  return (
    <SongSelectionContext.Provider value={{ enableSelection, playSource }}>
      {enableSelection && (
        <SongSelectionBar
          selecting={selecting}
          selectedIds={selectedIds}
          ids={ids}
          data={data}
          total={context.total}
          onSelect={onSelect}
          onStart={() => setSelectionMode(true)}
          onFinish={() => {
            setSelectionMode(false)
            onSelect([])
            anchor.current = null
          }}
        />
      )}
      <div
        className="music-track-table"
        onKeyDown={(event) => {
          if (event.key === 'Escape' && selecting) {
            event.stopPropagation()
            setSelectionMode(false)
            onSelect([])
          }
        }}
      >
        <Datagrid
          className={classes.headerStyle}
          isRowSelectable={(r) => !r?.missing}
          {...rest}
          hasBulkActions={!!selecting}
          body={
            <SongDatagridBody
              contextAlwaysVisible={contextAlwaysVisible}
              showDiscSubtitles={showDiscSubtitles}
              onSongClick={select}
              onSongPlay={playSource}
              playSource={playSource}
            />
          }
        />
      </div>
    </SongSelectionContext.Provider>
  )
}

SongDatagrid.propTypes = {
  contextAlwaysVisible: PropTypes.bool,
  showDiscSubtitles: PropTypes.bool,
  classes: PropTypes.object,
}
