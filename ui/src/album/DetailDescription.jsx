import { useState } from 'react'
import { Button, Collapse } from '@material-ui/core'
import { useTranslate } from 'react-admin'
import { SafeHTML } from '../common/SafeHTML'
import Linkify from '../common/Linkify'

const DetailDescription = ({ id, children, html = false }) => {
  const [expanded, setExpanded] = useState(false)
  const translate = useTranslate()
  if (!children) return null

  return (
    <div className="music-detail-description">
      <Collapse id={id} in={expanded} collapsedSize="3em" timeout="auto">
        <div className="music-detail-description-text">
          {html ? (
            <SafeHTML>{children}</SafeHTML>
          ) : typeof children === 'string' ? (
            <Linkify text={children} />
          ) : (
            children
          )}
        </div>
      </Collapse>
      <Button
        size="small"
        color="primary"
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => setExpanded(!expanded)}
      >
        {expanded
          ? translate('ra.action.show_less', { _: 'Свернуть' })
          : translate('ra.action.show_more', { _: 'Подробнее' })}
      </Button>
    </div>
  )
}

export default DetailDescription
