import { useLayoutEffect, useRef } from 'react'
import { useHistory, useLocation } from 'react-router-dom'

const pageNumber = ({ search }) =>
  Math.max(1, Number(new URLSearchParams(search).get('page')) || 1)

const enterPage = (element) => {
  if (!element?.animate || !window.matchMedia) return () => {}
  const media = window.matchMedia('(prefers-reduced-motion: reduce)')
  if (media.matches) return () => {}

  const content = element.querySelector('.studio-content-body')
  let animation
  let observer
  const reveal = () => {
    // Detail routes render an empty fragment until their record arrives. Start
    // when there is something to show, including an eventual error screen.
    if (content && !content.hasChildNodes()) return
    observer?.disconnect()
    animation = element.animate(
      [
        { opacity: 0, transform: 'translateY(8px)' },
        { opacity: 1, transform: 'translateY(0)' },
      ],
      { duration: 320, easing: 'cubic-bezier(.22, 1, .36, 1)' },
    )
    animation.id = 'studio-page-enter'
  }
  const cancel = () => {
    observer?.disconnect()
    animation?.cancel()
  }
  const onMotionChange = () => {
    if (media.matches) cancel()
  }
  media.addEventListener('change', onMotionChange)
  if (content && !content.hasChildNodes()) {
    observer = new MutationObserver(reveal)
    observer.observe(content, { childList: true })
  } else {
    reveal()
  }
  return () => {
    cancel()
    media.removeEventListener('change', onMotionChange)
  }
}

export default function RouteTransition({ children }) {
  const location = useLocation()
  const history = useHistory()
  const element = useRef(null)
  const previous = useRef(null)
  const cleanup = useRef(() => {})

  useLayoutEffect(() => {
    const from = previous.current
    previous.current = location
    const changed =
      !from ||
      from.pathname !== location.pathname ||
      pageNumber(from) !== pageNumber(location) ||
      (history.action === 'POP' && from.search !== location.search)
    // React-admin normalizes list queries with REPLACE; search also replaces
    // q on every keystroke. Neither should cancel/restart an ongoing entrance.
    if (!changed) return
    cleanup.current()
    cleanup.current = enterPage(element.current)
  }, [history, location])

  useLayoutEffect(() => () => cleanup.current(), [])

  // Keep this node and the body mounted: form focus, scroll observation and
  // route-local state must survive query updates without a keyed router tree.
  return (
    <div className="studio-route-transition" ref={element}>
      {children}
    </div>
  )
}
