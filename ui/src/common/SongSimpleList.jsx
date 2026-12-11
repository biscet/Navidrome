import React, { useState } from 'react'
import PropTypes from 'prop-types'
import List from '@material-ui/core/List'
import ListItem from '@material-ui/core/ListItem'
import ListItemIcon from '@material-ui/core/ListItemIcon'
import ListItemSecondaryAction from '@material-ui/core/ListItemSecondaryAction'
import ListItemText from '@material-ui/core/ListItemText'
import { makeStyles } from '@material-ui/core/styles'
import { sanitizeListRestProps, useListContext } from 'react-admin'
import { Checkbox } from '@material-ui/core'
import { DurationField, SongContextMenu, RatingField } from './index'
import config from '../config'
import { useSourcePlayback } from './useSourcePlayback'
import { SongSelectionContext } from './SongSelectionContext'
import { SongSelectionBar } from './SongSelectionBar'
import { SongArtwork } from './SongTitleField'
import './library.css'

const useStyles = makeStyles(
  {
    link: {
      textDecoration: 'none',
      color: 'inherit',
    },
    listItem: {
      padding: '10px',
    },
    title: {
      paddingRight: '10px',
      width: '80%',
    },
    secondary: {
      marginTop: '-3px',
      width: '96%',
      display: 'flex',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
    },
    artist: {
      paddingRight: '30px',
    },
    timeStamp: {
      float: 'right',
      color: '#fff',
      fontWeight: '200',
      opacity: 0.6,
      fontSize: '12px',
      padding: '2px',
    },
    rightIcon: {
      top: '26px',
    },
  },
  { name: 'RaSongSimpleList' },
)

export const SongSimpleList = ({
  basePath,
  className,
  classes: classesOverride,
  data,
  hasBulkActions,
  ids,
  loading,
  onToggleItem,
  selectedIds,
  total,
  playbackSource,
  smartFromTrack = false,
  ...rest
}) => {
  const classes = useStyles({ classes: classesOverride })
  const context = useListContext(rest)
  const [selectionMode, setSelectionMode] = useState(false)
  const selecting = hasBulkActions && (selectionMode || selectedIds.length > 0)
  const playSource = useSourcePlayback(
    playbackSource || {
      resource: context.resource,
      sort: context.currentSort,
      filter: context.filterValues,
      smartFromTrack,
    },
  )
  const enableSelection =
    hasBulkActions && context.onSelect
      ? (id) => {
          setSelectionMode(true)
          context.onSelect([id])
        }
      : null
  return (
    (loading || total > 0) && (
      <SongSelectionContext.Provider value={{ enableSelection, playSource }}>
        {enableSelection && (
          <SongSelectionBar
            selecting={selecting}
            selectedIds={selectedIds}
            ids={ids}
            data={data}
            total={total}
            onSelect={context.onSelect}
            onStart={() => setSelectionMode(true)}
            onFinish={() => {
              setSelectionMode(false)
              context.onSelect([])
            }}
          />
        )}
        <List
          className={`music-track-mobile ${className || ''}`}
          {...sanitizeListRestProps(rest)}
        >
          {ids.map(
            (id) =>
              data[id] && (
                <ListItem
                  key={id}
                  className={classes.listItem}
                  button={true}
                  disabled={data[id].missing}
                  selected={!!selecting && selectedIds.includes(id)}
                  onClick={() =>
                    selecting ? onToggleItem(id) : playSource(id)
                  }
                >
                  {selecting && (
                    <Checkbox
                      checked={selectedIds.includes(id)}
                      tabIndex={-1}
                      inputProps={{ 'aria-label': `Выбрать ${data[id].title}` }}
                    />
                  )}
                  {!selecting && <SongArtwork record={data[id]} />}
                  <ListItemText
                    primary={
                      <div className={classes.title}>{data[id].title}</div>
                    }
                    secondary={
                      <>
                        <span className={classes.secondary}>
                          <span className={classes.artist}>
                            {data[id].artist}
                          </span>
                          <span className={classes.timeStamp}>
                            <DurationField
                              record={data[id]}
                              source={'duration'}
                            />
                          </span>
                        </span>
                        {config.enableStarRating && (
                          <RatingField
                            record={data[id]}
                            source={'rating'}
                            resource={'song'}
                            size={'small'}
                          />
                        )}
                      </>
                    }
                  />
                  <ListItemSecondaryAction
                    className={classes.rightIcon}
                    onClick={(event) => event.stopPropagation()}
                  >
                    <ListItemIcon>
                      <SongContextMenu record={data[id]} visible={true} />
                    </ListItemIcon>
                  </ListItemSecondaryAction>
                </ListItem>
              ),
          )}
        </List>
      </SongSelectionContext.Provider>
    )
  )
}

SongSimpleList.propTypes = {
  basePath: PropTypes.string,
  className: PropTypes.string,
  classes: PropTypes.object,
  data: PropTypes.object,
  hasBulkActions: PropTypes.bool.isRequired,
  ids: PropTypes.array,
  onToggleItem: PropTypes.func,
  selectedIds: PropTypes.arrayOf(PropTypes.any).isRequired,
}

SongSimpleList.defaultProps = {
  hasBulkActions: false,
  selectedIds: [],
}
