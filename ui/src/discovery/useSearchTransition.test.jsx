import { act, cleanup, render, screen } from '@testing-library/react'
import useSearchTransition from './useSearchTransition'

function Surface({ busy }) {
  const { section, present } = useSearchTransition(busy)
  return (
    <section ref={section}>
      {present ? (
        <div className="discovery-search-motion" role="progressbar">
          <div className="discovery-selected-heading">Searching</div>
        </div>
      ) : (
        <form className="discovery-tab-panel">Search controls</form>
      )}
    </section>
  )
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false })),
  )
  Element.prototype.animate = vi.fn(() => ({ cancel: vi.fn() }))
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  delete Element.prototype.animate
})

it('retains the running scene through its exit before restoring the form', () => {
  const { rerender } = render(<Surface busy={false} />)
  rerender(<Surface busy />)
  const scene = screen.getByRole('progressbar')
  rerender(<Surface busy={false} />)
  act(() => vi.advanceTimersByTime(319))
  expect(scene).toBeInTheDocument()
  expect(screen.queryByText('Search controls')).not.toBeInTheDocument()
  act(() => vi.advanceTimersByTime(1))
  expect(scene).not.toBeInTheDocument()
  expect(screen.getByText('Search controls')).toBeInTheDocument()
})

it('cancels a stale exit when another search starts and keeps the same scene', () => {
  const { rerender } = render(<Surface busy />)
  const scene = screen.getByRole('progressbar')
  rerender(<Surface busy={false} />)
  act(() => vi.advanceTimersByTime(160))
  rerender(<Surface busy />)
  act(() => vi.advanceTimersByTime(600))
  expect(screen.getByRole('progressbar')).toBe(scene)
})

it('restores the form immediately when reduced motion is requested', () => {
  window.matchMedia.mockReturnValue({ matches: true })
  const { rerender } = render(<Surface busy />)
  rerender(<Surface busy={false} />)
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
  expect(screen.getByText('Search controls')).toBeInTheDocument()
  expect(Element.prototype.animate).not.toHaveBeenCalled()
})
