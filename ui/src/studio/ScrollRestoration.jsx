import { useEffect } from 'react'
import { useHistory } from 'react-router-dom'

const positions = new Map()
const locationKey = (location) =>
  location.key || location.pathname + location.search + (location.hash || '')

// The shell scrolls independently of its persistent transport and navigation.
export default function ScrollRestoration() {
  const history = useHistory()
  useEffect(() => {
    const container = document.getElementById('main-content')
    if (!container) return
    let key = locationKey(history.location)
    let pending = null
    let frame
    const restore = () => {
      if (pending === null) return
      container.scrollTop = pending
      if (container.scrollHeight - container.clientHeight >= pending)
        pending = null
    }
    const observer = new ResizeObserver(restore)
    const content = container.querySelector('.studio-content-body')
    if (content) observer.observe(content)
    const stopRestoring = () => {
      pending = null
    }
    container.addEventListener('wheel', stopRestoring, { passive: true })
    container.addEventListener('touchstart', stopRestoring, { passive: true })
    container.addEventListener('keydown', stopRestoring)
    const unlisten = history.listen((location, action) => {
      positions.set(key, container.scrollTop)
      key = locationKey(location)
      pending = action === 'POP' ? positions.get(key) || 0 : 0
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(restore)
    })
    return () => {
      positions.set(key, container.scrollTop)
      cancelAnimationFrame(frame)
      observer.disconnect()
      unlisten()
      container.removeEventListener('wheel', stopRestoring)
      container.removeEventListener('touchstart', stopRestoring)
      container.removeEventListener('keydown', stopRestoring)
    }
  }, [history])
  return null
}
