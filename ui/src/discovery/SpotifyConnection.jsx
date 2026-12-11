import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { FaSpotify } from 'react-icons/fa'
import { LuChevronDown } from 'react-icons/lu'

export default function SpotifyConnection({ spotify }) {
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState(null)
  const trigger = useRef(null)
  const menu = useRef(null)
  const visible = open && spotify.connected

  useLayoutEffect(() => {
    if (!visible) return
    const place = () => {
      const anchor = trigger.current.getBoundingClientRect()
      const bounds = menu.current.getBoundingClientRect()
      setPosition({
        left: Math.max(
          12,
          Math.min(anchor.right - bounds.width, innerWidth - bounds.width - 12),
        ),
        top:
          anchor.bottom + bounds.height + 8 <= innerHeight - 12
            ? anchor.bottom + 8
            : Math.max(12, anchor.top - bounds.height - 8),
      })
    }
    place()
    menu.current.querySelector('button')?.focus({ preventScroll: true })
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [visible])

  useEffect(() => {
    if (!spotify.connected) setOpen(false)
  }, [spotify.connected])

  useEffect(() => {
    if (!visible) return
    const outside = (event) => {
      if (
        !menu.current?.contains(event.target) &&
        !trigger.current?.contains(event.target)
      )
        setOpen(false)
    }
    const keyboard = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setOpen(false)
        trigger.current?.focus()
      } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault()
        menu.current?.querySelector('button')?.focus()
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', keyboard)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', keyboard)
    }
  }, [visible])

  if (!spotify.configured) return null
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="discovery-spotify-connection"
        aria-label={
          spotify.connected ? 'Подключение Spotify' : 'Войти в Spotify'
        }
        aria-haspopup={spotify.connected ? 'menu' : undefined}
        aria-expanded={spotify.connected ? visible : undefined}
        aria-controls={visible ? 'discovery-spotify-menu' : undefined}
        onClick={() =>
          spotify.connected ? setOpen((previous) => !previous) : spotify.login()
        }
        onKeyDown={(event) => {
          if (spotify.connected && event.key === 'ArrowDown') {
            event.preventDefault()
            setOpen(true)
          }
        }}
      >
        <FaSpotify aria-hidden="true" />
        <span>{spotify.connected ? 'Spotify' : 'Войти в Spotify'}</span>
        {spotify.connected && <LuChevronDown aria-hidden="true" />}
      </button>
      {visible &&
        createPortal(
          <div
            ref={menu}
            id="discovery-spotify-menu"
            className="discovery-settings-popover discovery-spotify-menu"
            role="menu"
            aria-label="Подключение Spotify"
            style={position || undefined}
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false)
                trigger.current?.focus()
                spotify.disconnect()
              }}
            >
              Выйти из Spotify
            </button>
          </div>,
          document.body,
        )}
    </>
  )
}
