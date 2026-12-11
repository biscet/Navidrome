import React, { useState } from 'react'
import PropTypes from 'prop-types'
import PlayArrowIcon from '@material-ui/icons/PlayArrow'
import { IconButton } from '@material-ui/core'
import { useSourcePlayback } from './useSourcePlayback'

export const PlayButton = ({ record, size, className }) => {
  const [loading, setLoading] = useState(false)
  const playSource = useSourcePlayback({
    resource: 'song',
    sort: { field: 'album', order: 'ASC' },
    filter: { album_id: record.id, disc_number: record.discNumber },
  })
  const playAlbum = async () => {
    setLoading(true)
    try {
      await playSource()
    } finally {
      setLoading(false)
    }
  }

  return (
    <IconButton
      onClick={(e) => {
        e.stopPropagation()
        e.preventDefault()
        playAlbum()
      }}
      aria-label={`Слушать ${record.name}`}
      disabled={loading || record.missing}
      className={className}
      size={size}
    >
      <PlayArrowIcon fontSize={size} />
    </IconButton>
  )
}

PlayButton.propTypes = {
  record: PropTypes.object.isRequired,
  size: PropTypes.string,
  className: PropTypes.string,
}

PlayButton.defaultProps = {
  size: 'small',
}
