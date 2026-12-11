import React from 'react'
import { Button, useTranslate } from 'react-admin'
import ShuffleIcon from '@material-ui/icons/Shuffle'
import PropTypes from 'prop-types'
import { useSourcePlayback } from './useSourcePlayback'

export const ShuffleAllButton = ({ filters }) => {
  const translate = useTranslate()
  const playSource = useSourcePlayback({
    resource: 'song',
    sort: { field: 'title', order: 'ASC' },
    filter: filters,
  })
  const handleOnClick = () => playSource(undefined, { shuffle: true })

  return (
    <Button
      onClick={handleOnClick}
      label={translate('resources.song.actions.shuffleAll')}
    >
      <ShuffleIcon />
    </Button>
  )
}

ShuffleAllButton.propTypes = {
  filters: PropTypes.object,
}
ShuffleAllButton.defaultProps = {
  filters: {},
}
