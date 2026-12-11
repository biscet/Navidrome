import { useRef } from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import useResultsReveal from './useResultsReveal'

function Surface({ jobId = 'job-one', ready = false }) {
  const resultsRef = useRef(null)
  useResultsReveal({ jobId, ready, resultsRef })
  return (
    <section ref={resultsRef} aria-label="Search results">
      Found tracks
    </section>
  )
}

const advance = (ms) => {
  act(() => {
    vi.advanceTimersByTime(ms)
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false })),
  )
  Element.prototype.animate = vi.fn(() => ({ cancel: vi.fn() }))
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  delete Element.prototype.animate
  delete Element.prototype.scrollIntoView
})

it('holds new results before paint, then reveals and scrolls smoothly once per job', () => {
  const { rerender } = render(<Surface />)
  advance(1000)
  expect(Element.prototype.animate).not.toHaveBeenCalled()
  expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled()

  rerender(<Surface ready />)
  expect(Element.prototype.animate).toHaveBeenCalledWith(
    [{ opacity: 0 }, { opacity: 1 }],
    expect.objectContaining({ duration: 650, delay: 560, fill: 'backwards' }),
  )
  advance(559)
  expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled()
  advance(1)
  expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({
    block: 'start',
    behavior: 'smooth',
  })

  rerender(<Surface ready />)
  rerender(<Surface ready={false} />)
  rerender(<Surface ready />)
  advance(2000)
  expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1)
  expect(Element.prototype.animate).toHaveBeenCalledTimes(1)
})

it('cancels a stale reveal when a new job replaces it', () => {
  const { rerender } = render(<Surface ready />)
  const previousAnimation = Element.prototype.animate.mock.results[0].value
  advance(300)
  rerender(<Surface jobId="job-two" ready />)
  expect(previousAnimation.cancel).toHaveBeenCalledTimes(1)
  advance(260)
  expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled()
  advance(300)
  expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1)
  expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({
    block: 'start',
    behavior: 'smooth',
  })
})

it('allows an interrupted job to reveal later without leaving an invisible section', () => {
  const { rerender } = render(<Surface ready />)
  const animation = Element.prototype.animate.mock.results[0].value
  advance(300)
  rerender(<Surface ready={false} />)
  advance(1000)
  expect(animation.cancel).toHaveBeenCalledTimes(1)
  expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled()
  expect(
    screen.getByRole('region', { name: 'Search results' }).style.opacity,
  ).toBe('')

  rerender(<Surface ready />)
  advance(560)
  expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1)
})

it('cancels the pending scroll and reveal on unmount', () => {
  const { unmount } = render(<Surface ready />)
  const animation = Element.prototype.animate.mock.results[0].value
  unmount()
  advance(2000)
  expect(animation.cancel).toHaveBeenCalledTimes(1)
  expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled()
})

it('uses immediate auto scrolling with no animation for reduced motion', () => {
  window.matchMedia.mockReturnValue({ matches: true })
  const { rerender } = render(<Surface ready />)
  expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({
    block: 'start',
    behavior: 'auto',
  })
  expect(Element.prototype.animate).not.toHaveBeenCalled()
  rerender(<Surface ready />)
  advance(1000)
  expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1)
})

it('restores fallback visibility after cancellation and then reveals normally', () => {
  delete Element.prototype.animate
  const { rerender } = render(<Surface ready />)
  const section = screen.getByRole('region', { name: 'Search results' })
  expect(section.style.opacity).toBe('0')
  advance(300)
  rerender(<Surface ready={false} />)
  expect(section.style.opacity).toBe('')
  advance(1000)
  expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled()

  rerender(<Surface ready />)
  expect(section.style.opacity).toBe('0')
  advance(560)
  expect(section.style.opacity).toBe('')
  expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({
    block: 'start',
    behavior: 'smooth',
  })
})
