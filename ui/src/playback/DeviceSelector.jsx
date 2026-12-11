// "Devices" button + panel for the cross-browser device bridge. Shows the
// connected browsers of the current user, marks this device, indicates which
// device is "now playing", lets you select a remote device to drive, and
// offers "Play here" (takeover).
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { LuMonitorSmartphone, LuX, LuPlay } from 'react-icons/lu'
import { usePlayback } from '../studio/PlaybackContext'
import './deviceSelector.css'

export default function DeviceSelector() {
  const playback = usePlayback()
  const { bridge, remoteSelected } = playback
  const [open, setOpen] = useState(false)
  const [confirmTakeover, setConfirmTakeover] = useState(null)
  const [takeoverBusy, setTakeoverBusy] = useState(false)
  const [takeoverError, setTakeoverError] = useState('')
  const [panelStyle, setPanelStyle] = useState(null)
  const rootRef = useRef(null)
  const panelRef = useRef(null)

  const devices = bridge?.devices || []
  const selfId = bridge?.selfId
  const activeId = bridge?.activeDeviceId
  const activeOnline = !!bridge?.activeOnline

  // Desktop: anchor the panel directly under the device button so it stays
  // inside the app area (the fixed bottom-sheet CSS below only serves
  // viewports under 960px). Recompute on resize, including when the window
  // crosses the 960px breakpoint.
  useLayoutEffect(() => {
    if (!open) {
      setPanelStyle(null)
      return
    }
    const update = () => {
      if (
        !window.matchMedia('(min-width: 960px)').matches ||
        !rootRef.current
      ) {
        setPanelStyle(null)
        return
      }
      const rect = rootRef.current.getBoundingClientRect()
      const top = rect.bottom + 8
      setPanelStyle({
        top,
        right: Math.max(8, window.innerWidth - rect.right),
        maxHeight: Math.max(160, window.innerHeight - top - 16),
      })
    }
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [open])

  // Close on outside click / Escape.
  useEffect(() => {
    if (!open) return
    const onClick = (event) => {
      if (
        !rootRef.current?.contains(event.target) &&
        !panelRef.current?.contains(event.target)
      ) {
        setOpen(false)
        setConfirmTakeover(null)
      }
    }
    const onKey = (event) => {
      if (event.key === 'Escape') {
        setOpen(false)
        setConfirmTakeover(null)
      }
    }
    document.addEventListener('mousedown', onClick)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onClick)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const activeName =
    devices.find((d) => d.id === activeId)?.name || 'этом браузере'

  const select = (deviceId) => {
    playback.selectRemote(deviceId)
    setOpen(false)
    setConfirmTakeover(null)
  }

  const doTakeover = async (deviceId) => {
    setTakeoverBusy(true)
    setTakeoverError('')
    const ok = await playback.takeover(deviceId)
    setTakeoverBusy(false)
    if (!ok) {
      setTakeoverError(
        'Не удалось перенести очередь. Проверьте, что браузер не блокирует воспроизведение, и попробуйте снова.',
      )
      return
    }
    setOpen(false)
    setConfirmTakeover(null)
  }

  const panel = open ? (
    <div ref={panelRef} className="music-player-devices-panel" style={panelStyle} role="menu">
      <header>
        <h2>Устройства</h2>
        {remoteSelected ? (
          <button
            className="music-player-devices-local"
            onClick={() => playback.selectLocal()}
          >
            Слушать здесь
          </button>
        ) : (
          <button
            className="music-player-button"
            aria-label="Закрыть список устройств"
            onClick={() => setOpen(false)}
          >
            <LuX />
          </button>
        )}
      </header>

      {devices.length === 0 && (
        <p className="music-player-devices-empty">Нет подключённых устройств</p>
      )}

      <ul>
        {devices.map((device) => {
          const isSelf = device.id === selfId
          const isActive = device.id === activeId
          const paused = bridge.states[device.id]?.status === 'paused'
          const isSelected =
            remoteSelected && device.id === bridge.remoteDeviceId
          return (
            <li
              key={device.id}
              className={`music-player-device ${isSelected ? 'is-selected' : ''}`}
            >
              <button
                className="music-player-device-main"
                onClick={() =>
                  isSelf ? playback.selectLocal() : select(device.id)
                }
              >
                <span className="music-player-device-name">
                  {device.name}
                  {isSelf && <em> · это устройство</em>}
                </span>
                {isActive && (
                  <span className="music-player-device-active">{paused ? 'На паузе' : '♫ играет'}</span>
                )}
                {isSelected && (
                  <span className="music-player-device-selected">
                    управляется
                  </span>
                )}
              </button>

              {isActive && !isSelf && !!bridge.states[device.id]?.queue?.length && (
                <button
                  className="music-player-device-takeover"
                  disabled={takeoverBusy}
                  onClick={() => setConfirmTakeover(device.id)}
                  title="Перенести воспроизведение в этот браузер"
                >
                  <LuPlay aria-hidden="true" /> Здесь
                </button>
              )}
            </li>
          )
        })}
      </ul>

      {takeoverError && (
        <p className="music-player-devices-error" role="alert">
          {takeoverError}
        </p>
      )}

      {confirmTakeover && (
        <div className="music-player-devices-confirm">
          <span>Остановить на текущем устройстве и продолжить здесь?</span>
          <div className="music-player-devices-confirm-actions">
            <button
              className="music-player-devices-local"
              disabled={takeoverBusy}
              onClick={() => doTakeover(confirmTakeover)}
            >
              {takeoverBusy ? 'Перенос…' : 'Перенести'}
            </button>
            <button
              className="music-player-devices-local"
              disabled={takeoverBusy}
              onClick={() => setConfirmTakeover(null)}
            >
              Отмена
            </button>
          </div>
        </div>
      )}
    </div>
  ) : null

  return (
    <>
      <div className="music-player-devices" ref={rootRef}>
        <button
          className="music-player-button music-player-devices-button"
          aria-label="Устройства"
          aria-haspopup="menu"
          aria-expanded={open}
          title={`Сейчас играет на: ${activeOnline ? activeName : '—'}`}
          onClick={() => setOpen((o) => !o)}
        >
          <LuMonitorSmartphone />
          {devices.length > 1 && (
            <span className="music-player-devices-count">{devices.length}</span>
          )}
        </button>
      </div>
      {createPortal(panel, document.body)}
    </>
  )
}
