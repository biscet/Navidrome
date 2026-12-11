import { useLayoutEffect, useRef } from 'react'

// Results must be mounted when ready becomes true. Reserve their layout space
// immediately, then reveal and scroll together after the search surface shrinks.
export default function useResultsReveal({ jobId, ready, resultsRef }) {
  const revealedJobs = useRef(new Set())

  useLayoutEffect(() => {
    const element = resultsRef.current
    if (!ready || !jobId || !element || revealedJobs.current.has(jobId))
      return undefined

    const reveal = () => {
      revealedJobs.current.add(jobId)
      element.scrollIntoView?.({ block: 'start', behavior: 'smooth' })
    }
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      revealedJobs.current.add(jobId)
      element.scrollIntoView?.({ block: 'start', behavior: 'auto' })
      return undefined
    }

    const animation = element.animate?.(
      // Keep the scroll anchor stationary: translating this section would make
      // scrollIntoView target its temporary position and finish under the bar.
      [{ opacity: 0 }, { opacity: 1 }],
      {
        duration: 650,
        delay: 560,
        easing: 'cubic-bezier(.22, 1, .36, 1)',
        fill: 'backwards',
      },
    )
    const previousOpacity = element.style.opacity
    // Keep the same reveal ordering on browsers without Web Animations. Restore
    // the exact inline value on every exit so cancellation never hides results.
    if (!animation) element.style.opacity = '0'
    const timer = window.setTimeout(() => {
      if (!animation) element.style.opacity = previousOpacity
      reveal()
    }, 560)

    return () => {
      window.clearTimeout(timer)
      animation?.cancel()
      if (!animation) element.style.opacity = previousOpacity
    }
  }, [jobId, ready, resultsRef])
}
