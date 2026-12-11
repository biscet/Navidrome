import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { LuSlidersHorizontal } from 'react-icons/lu'

export default function SearchSettings({ options, onChange, disabled }) {
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState(null)
  const trigger = useRef(null)
  const popover = useRef(null)
  const visible = open && !disabled

  useLayoutEffect(() => {
    if (!visible) return
    const place = () => {
      const anchor = trigger.current.getBoundingClientRect()
      const menu = popover.current.getBoundingClientRect()
      setPosition({
        left: Math.max(
          12,
          Math.min(anchor.right - menu.width, innerWidth - menu.width - 12),
        ),
        top:
          anchor.bottom + menu.height + 8 <= innerHeight - 12
            ? anchor.bottom + 8
            : Math.max(12, anchor.top - menu.height - 8),
      })
    }
    place()
    popover.current.querySelector('input')?.focus({ preventScroll: true })
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [visible])

  useEffect(() => {
    if (disabled) setOpen(false)
  }, [disabled])

  useEffect(() => {
    if (!visible) return
    const outside = (event) => {
      if (
        !popover.current?.contains(event.target) &&
        !trigger.current?.contains(event.target)
      )
        setOpen(false)
    }
    const escape = (event) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setOpen(false)
      trigger.current?.focus()
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [visible])

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="discovery-settings-button"
        aria-label="Параметры поиска"
        title="Параметры поиска"
        aria-haspopup="dialog"
        aria-expanded={visible}
        aria-controls={visible ? 'discovery-settings-menu' : undefined}
        disabled={disabled}
        onClick={() => setOpen((previous) => !previous)}
      >
        <LuSlidersHorizontal aria-hidden="true" />
      </button>
      {visible &&
        createPortal(
          <div
            ref={popover}
            id="discovery-settings-menu"
            className="discovery-settings-popover"
            role="dialog"
            aria-label="Параметры поиска"
            style={position || undefined}
          >
            {[
              ['excludeKnown', 'Скрывать треки из медиатеки'],
              ['excludeSeen', 'Скрывать уже показанные'],
            ].map(([name, label]) => (
              <label className="discovery-settings-item" key={name}>
                <input
                  type="checkbox"
                  checked={options[name]}
                  onChange={(event) =>
                    onChange({ ...options, [name]: event.target.checked })
                  }
                />
                <span>{label}</span>
              </label>
            ))}
            <fieldset>
              <legend>Разнообразие</legend>
              {[
                ['close', 'Ближе к запросу'],
                ['balanced', 'Баланс'],
                ['explore', 'Больше открытий'],
              ].map(([value, label]) => (
                <label className="discovery-settings-item" key={value}>
                  <input
                    type="radio"
                    name="discovery-diversity"
                    value={value}
                    checked={options.diversity === value}
                    onChange={() => onChange({ ...options, diversity: value })}
                  />
                  <span>{label}</span>
                </label>
              ))}
            </fieldset>
          </div>,
          document.body,
        )}
    </>
  )
}
