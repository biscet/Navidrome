import { useLayoutEffect, useRef, useState } from 'react'

// Keep the running scene alive until its exit finishes. Job polling never
// remounts it, and a new search can interrupt the exit without a blank frame.
export default function useSearchTransition(busy) {
  const section = useRef(null)
  const previousHeight = useRef(null)
  const [present, setPresent] = useState(busy)

  useLayoutEffect(() => {
    const element = section.current
    if (!element || busy === present) return undefined
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    const change = () => {
      previousHeight.current = element.getBoundingClientRect().height
      setPresent(busy)
    }
    if (busy || reduced.matches || !element.animate) {
      change()
      return undefined
    }

    const scene = element.querySelector('.discovery-search-motion')
    const currentStyle = scene && window.getComputedStyle(scene)
    const exit = scene?.animate(
      [
        { opacity: currentStyle.opacity, transform: currentStyle.transform },
        { opacity: 0, transform: 'translateY(12px) scale(.97)' },
      ],
      { duration: 320, easing: 'cubic-bezier(.4, 0, 1, 1)', fill: 'forwards' },
    )
    const timer = window.setTimeout(change, 320)
    return () => {
      window.clearTimeout(timer)
      exit?.cancel()
    }
  }, [busy, present])

  useLayoutEffect(() => {
    const element = section.current
    const from = previousHeight.current
    previousHeight.current = null
    if (
      !element?.animate ||
      from === null ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    )
      return undefined

    const to = element.getBoundingClientRect().height
    const resize = element.animate(
      [{ height: `${from}px` }, { height: `${to}px` }],
      { duration: 560, easing: 'cubic-bezier(.22, 1, .36, 1)' },
    )
    const content = element.querySelector(
      present ? '.discovery-selected-heading' : '.discovery-tab-panel',
    )
    const reveal = content?.animate(
      [
        { opacity: 0, transform: 'translateY(10px)' },
        { opacity: 1, transform: 'translateY(0)' },
      ],
      { duration: 440, easing: 'cubic-bezier(.22, 1, .36, 1)' },
    )
    return () => {
      resize.cancel()
      reveal?.cancel()
    }
  }, [present])

  return { section, present }
}
