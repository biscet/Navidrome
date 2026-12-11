import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SeekControl } from './DesktopPlayer'

vi.mock('../audioplayer/PlayerToolbar', () => ({ default: () => null }))
vi.mock('./player.css', () => ({}))

function mount(overrides = {}) {
  let playback = {
    current: { uuid: 'first', trackId: 'first' },
    externalSource: null,
    media: { elapsed: 10, duration: 100, paused: false },
    duration: 100,
    ready: true,
    seek: vi.fn(),
    toggle: vi.fn(),
    ...overrides,
  }
  const view = render(<SeekControl playback={playback} />)
  const update = (next) => {
    playback = { ...playback, ...next }
    view.rerender(<SeekControl playback={playback} />)
  }
  return {
    ...view,
    seek: playback.seek,
    toggle: playback.toggle,
    slider: () =>
      screen.getByRole('slider', { name: 'Позиция воспроизведения' }),
    update,
    progress: (elapsed) => update({ media: { ...playback.media, elapsed } }),
  }
}

const beginDrag = (slider, value = '45') => {
  fireEvent.pointerDown(slider, { pointerId: 1, button: 0 })
  fireEvent.change(slider, { target: { value } })
}
const endDrag = (slider) => fireEvent.pointerUp(slider, { pointerId: 1 })

beforeEach(() => {
  vi.useFakeTimers()
  // jsdom does not expose PointerEvent, so preserve its mouse button and id.
  vi.stubGlobal(
    'PointerEvent',
    class extends MouseEvent {
      constructor(type, options = {}) {
        super(type, options)
        this.pointerId = options.pointerId ?? 1
      }
    },
  )
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('shared seek control', () => {
  it('previews the dragged position and times while incoming playback progresses', () => {
    const view = mount()
    beginDrag(view.slider())
    expect(view.slider()).toHaveValue('45')
    expect(screen.getByText('0:45')).toBeInTheDocument()
    expect(screen.getByText('−0:55')).toBeInTheDocument()
    expect(view.seek).not.toHaveBeenCalled()

    view.progress(11)
    expect(view.slider()).toHaveValue('45')
    expect(screen.getByText('0:45')).toBeInTheDocument()
    expect(view.seek).not.toHaveBeenCalled()
  })

  it('seeks once on release and holds the position until audio acknowledges it', () => {
    const view = mount()
    beginDrag(view.slider(), '30')
    fireEvent.change(view.slider(), { target: { value: '45' } })
    endDrag(view.slider())
    fireEvent.lostPointerCapture(view.slider(), { pointerId: 1 })
    expect(view.seek).toHaveBeenCalledExactlyOnceWith(45)

    view.progress(11)
    expect(view.slider()).toHaveValue('45')
    view.progress(45.6)
    expect(view.slider()).toHaveValue('45.6')
    view.progress(46)
    expect(view.slider()).toHaveValue('46')
  })

  it('seeks immediately for keyboard or assistive input and shows its chosen position', () => {
    const view = mount()
    fireEvent.change(view.slider(), { target: { value: '45' } })
    expect(view.seek).toHaveBeenCalledExactlyOnceWith(45)
    expect(view.slider()).toHaveValue('45')
    view.progress(11)
    expect(view.slider()).toHaveValue('45')
    view.progress(44.2)
    expect(view.slider()).toHaveValue('44.2')
  })

  it('keeps small paused keyboard steps until audio reports the new position', () => {
    const view = mount({
      media: { elapsed: 10, duration: 100, paused: true },
    })
    fireEvent.change(view.slider(), { target: { value: '10.1' } })
    expect(view.slider()).toHaveValue('10.1')
    view.progress(10)
    expect(view.slider()).toHaveValue('10.1')
    fireEvent.change(view.slider(), { target: { value: '10.2' } })
    expect(view.slider()).toHaveValue('10.2')
    view.progress(10)
    expect(view.slider()).toHaveValue('10.2')
    expect(view.seek.mock.calls).toEqual([[10.1], [10.2]])
    expect(view.toggle).not.toHaveBeenCalled()

    view.progress(10.2)
    expect(view.slider()).toHaveValue('10.2')
    view.progress(10.3)
    expect(view.slider()).toHaveValue('10.3')
  })

  it.each(['pointerCancel', 'lostPointerCapture', 'blur'])(
    'discards an unfinished drag on %s without seeking',
    (event) => {
      const view = mount()
      beginDrag(view.slider())
      view.progress(11)
      fireEvent[event](view.slider(), { pointerId: 1 })
      expect(view.slider()).toHaveValue('11')
      expect(view.seek).not.toHaveBeenCalled()
      endDrag(view.slider())
      expect(view.seek).not.toHaveBeenCalled()
    },
  )

  it.each([
    ['track occurrence', { current: { uuid: 'second', trackId: 'first' } }],
    ['playback source', { externalSource: 'spotify' }],
  ])('discards an old drag when the %s changes', (_name, next) => {
    const view = mount()
    beginDrag(view.slider())
    view.update({
      ...next,
      media: { elapsed: 2, duration: 100, paused: false },
    })
    expect(view.slider()).toHaveValue('2')
    endDrag(view.slider())
    expect(view.seek).not.toHaveBeenCalled()
  })

  it('discards an optimistic seek when the track changes', () => {
    const view = mount()
    fireEvent.change(view.slider(), { target: { value: '45' } })
    view.update({
      current: { uuid: 'second', trackId: 'second' },
      media: { elapsed: 2, duration: 100, paused: false },
    })
    expect(view.slider()).toHaveValue('2')
    expect(view.seek).toHaveBeenCalledExactlyOnceWith(45)
  })

  it('returns to actual audio after two seconds even if stale progress keeps arriving', () => {
    const view = mount()
    fireEvent.change(view.slider(), { target: { value: '45' } })
    for (const elapsed of [11, 12, 13]) {
      act(() => {
        vi.advanceTimersByTime(500)
      })
      view.progress(elapsed)
      expect(view.slider()).toHaveValue('45')
    }
    act(() => {
      vi.advanceTimersByTime(499)
    })
    view.progress(14)
    expect(view.slider()).toHaveValue('45')
    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(view.slider()).toHaveValue('14')
  })

  it('keeps a paused track paused while committing and confirming a seek', () => {
    const view = mount({
      media: { elapsed: 10, duration: 100, paused: true },
    })
    beginDrag(view.slider())
    endDrag(view.slider())
    expect(view.seek).toHaveBeenCalledExactlyOnceWith(45)
    expect(view.slider()).toHaveValue('45')
    expect(view.toggle).not.toHaveBeenCalled()
    view.progress(45)
    expect(view.slider()).toHaveValue('45')
    expect(view.toggle).not.toHaveBeenCalled()
  })
})
