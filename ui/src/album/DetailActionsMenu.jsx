import { useState } from 'react'
import {
  IconButton,
  Menu,
  MenuItem,
  ListItemIcon,
  ListItemText,
} from '@material-ui/core'
import MoreHorizIcon from '@material-ui/icons/MoreHoriz'
import { useTranslate } from 'react-admin'

const DetailActionsMenu = ({ id, items, disabled = false }) => {
  const [anchor, setAnchor] = useState(null)
  const translate = useTranslate()
  const menuId = `detail-actions-${id}`

  return (
    <>
      <IconButton
        aria-label={translate('ra.action.more', { _: 'Ещё' })}
        aria-controls={anchor ? menuId : undefined}
        aria-haspopup="menu"
        aria-expanded={Boolean(anchor)}
        disabled={disabled}
        className="music-detail-more"
        onClick={(event) => setAnchor(event.currentTarget)}
      >
        <MoreHorizIcon />
      </IconButton>
      <Menu
        id={menuId}
        anchorEl={anchor}
        open={Boolean(anchor)}
        onClose={() => setAnchor(null)}
        keepMounted
      >
        {items.filter(Boolean).map(({ label, icon, onClick, disabled }) => (
          <MenuItem
            key={label}
            disabled={disabled}
            onClick={() => {
              setAnchor(null)
              onClick()
            }}
          >
            {icon && <ListItemIcon>{icon}</ListItemIcon>}
            <ListItemText primary={label} />
          </MenuItem>
        ))}
      </Menu>
    </>
  )
}

export default DetailActionsMenu
