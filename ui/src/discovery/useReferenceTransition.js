import { useEffect, useLayoutEffect, useRef } from 'react'

// Animate the picker itself so the filters below it move with the card. Search
// entry/exit remains owned by useSearchTransition, avoiding competing heights.
export default function useReferenceTransition({ viewKey, page, searching }) {
  const frame = useRef(null)
  const content = useRef(null)
  const previous = useRef(null)
  const animations = useRef([])

  useLayoutEffect(() => {
    const outer = frame.current
    const inner = content.current
    if (!outer || !inner) return
    const before = previous.current
    const bounds = inner.getBoundingClientRect()
    const from = animations.current.some((item) => item.playState === 'running')
      ? outer.getBoundingClientRect().height
      : before?.height
    animations.current.forEach((item) => item.cancel())
    animations.current = []
    previous.current = {
      viewKey,
      page,
      searching,
      height: bounds.height,
      width: bounds.width,
    }
    if (
      !before ||
      before.viewKey === viewKey ||
      searching ||
      before.searching ||
      !outer.animate ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    )
      return

    const direction = page === before.page ? 0 : page > before.page ? 1 : -1
    const reveal =
      viewKey.startsWith('list:') && before.viewKey.startsWith('list:')
        ? inner.querySelector('.discovery-local-results') || inner
        : inner
    animations.current = [
      outer.animate(
        [{ height: `${from}px` }, { height: `${bounds.height}px` }],
        {
          duration: 380,
          easing: 'cubic-bezier(.22, 1, .36, 1)',
        },
      ),
      reveal.animate(
        [
          {
            opacity: 0,
            transform: `translate(${direction * 14}px, ${direction ? 0 : 8}px)`,
          },
          { opacity: 1, transform: 'translate(0, 0)' },
        ],
        { duration: 320, easing: 'cubic-bezier(.22, 1, .36, 1)' },
      ),
    ]
  }, [viewKey, page, searching])

  useEffect(() => {
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            const bounds = content.current?.getBoundingClientRect()
            if (!bounds || !previous.current) return
            if (bounds.width !== previous.current.width) {
              animations.current.forEach((item) => item.cancel())
              animations.current = []
            }
            previous.current.height = bounds.height
            previous.current.width = bounds.width
          })
    if (content.current) observer?.observe(content.current)
    return () => {
      observer?.disconnect()
      animations.current.forEach((item) => item.cancel())
    }
  }, [])

  return { frame, content }
}
