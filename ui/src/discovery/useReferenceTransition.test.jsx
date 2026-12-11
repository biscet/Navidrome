import { cleanup, render } from '@testing-library/react'
import useReferenceTransition from './useReferenceTransition'

let effects
function Picker({ selected = false, page = 1, searching = false }) {
  const { frame, content } = useReferenceTransition({
    viewKey: selected ? 'selected:track' : `list:${page}`,
    page,
    searching,
  })
  return (
    <div ref={frame}>
      <div ref={content}>
        {selected ? (
          <div className="selected-card" />
        ) : (
          <ul className="discovery-local-results" />
        )}
      </div>
    </div>
  )
}

beforeEach(() => {
  effects = []
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false })),
  )
  Element.prototype.animate = vi.fn(function (frames) {
    const effect = {
      target: this,
      frames,
      playState: 'running',
      cancel: vi.fn(),
    }
    effects.push(effect)
    return effect
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    function () {
      return {
        width: 720,
        height: this.querySelector('.selected-card') ? 110 : 420,
      }
    },
  )
})

afterEach(() => {
  cleanup()
  delete Element.prototype.animate
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('moves the filters with the changing picker height and yields to search transitions', () => {
  const { rerender } = render(<Picker />)
  expect(effects).toHaveLength(0)
  rerender(<Picker selected />)
  expect(effects[0].frames).toEqual([{ height: '420px' }, { height: '110px' }])
  rerender(<Picker selected searching />)
  expect(effects).toHaveLength(2)
  expect(effects.every((effect) => effect.cancel.mock.calls.length === 1)).toBe(
    true,
  )
})

it('animates only the incoming rows when paging, leaving the input and pager stable', () => {
  const { rerender } = render(<Picker />)
  rerender(<Picker page={2} />)
  expect(effects[1].target).toHaveClass('discovery-local-results')
  expect(effects[1].frames[0].transform).toBe('translate(14px, 0px)')
})

it('switches immediately for reduced motion', () => {
  window.matchMedia.mockReturnValue({ matches: true })
  const { rerender } = render(<Picker />)
  rerender(<Picker selected />)
  expect(effects).toHaveLength(0)
})
