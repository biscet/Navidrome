import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import ReferenceFragmentEditor from './ReferenceFragmentEditor'
import { discoveryRequest } from './api'

const mocks = vi.hoisted(() => ({ playback: {}, stream: vi.fn() }))
vi.mock('./api', () => ({
  discoveryRequest: vi.fn(),
  subsonicCredentials: () => ({ u: 'listener', t: 'token', s: 'salt' }),
}))
vi.mock('../subsonic', () => ({
  default: { streamUrl: (...args) => mocks.stream(...args) },
}))
vi.mock('../studio/PlaybackContext', () => ({
  usePlayback: () => mocks.playback,
}))

const track = {
  id: 'library/track',
  title: 'Night passage',
  artist: 'Artist',
  duration: 999,
}
const waveform = { duration: 200, peaks: [0, 0.25, 0.75, 1, 0.5, 0] }
const readyChange = vi.fn()
let frames
let mediaPlay
let mediaPause

function Harness({ initial = { startSeconds: 0, endSeconds: 25 }, ...props }) {
  const [value, onChange] = useState(initial)
  return (
    <>
      <ReferenceFragmentEditor
        track={track}
        value={value}
        onChange={onChange}
        onReadyChange={readyChange}
        {...props}
      />
      <output data-testid="selection">{JSON.stringify(value)}</output>
    </>
  )
}
const flush = async () => {
  await act(async () => {})
}
const selection = () => JSON.parse(screen.getByTestId('selection').textContent)
const area = () => {
  const element = screen.getByRole('group', {
    name: 'Звуковая волна и границы фрагмента',
  })
  element.getBoundingClientRect = () => ({
    left: 10,
    width: 400,
    top: 0,
    height: 100,
  })
  element.setPointerCapture = vi.fn()
  element.hasPointerCapture = () => true
  element.releasePointerCapture = vi.fn()
  return element
}
const move = (element, type, clientX, pointerType = 'mouse', pointerId = 1) =>
  fireEvent[type](element, { clientX, pointerType, pointerId, button: 0 })
const fragmentAudio = () =>
  document.querySelector('.discovery-fragment-editor audio')
const listen = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Прослушать фрагмент' }))
  await flush()
  return fragmentAudio()
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  frames = new Map()
  let id = 0
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn((callback) => {
      frames.set(++id, callback)
      return id
    }),
  )
  vi.stubGlobal(
    'cancelAnimationFrame',
    vi.fn((frame) => frames.delete(frame)),
  )
  vi.stubGlobal(
    'PointerEvent',
    class extends MouseEvent {
      constructor(type, options) {
        super(type, options)
        Object.defineProperties(this, {
          pointerId: { value: options.pointerId },
          pointerType: { value: options.pointerType },
        })
      }
    },
  )
  const paused = new WeakMap()
  vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(
    function () {
      return paused.get(this) ?? true
    },
  )
  mediaPause = vi
    .spyOn(HTMLMediaElement.prototype, 'pause')
    .mockImplementation(function () {
      const wasPlaying = !this.paused
      paused.set(this, true)
      if (wasPlaying) this.dispatchEvent(new Event('pause'))
    })
  mediaPlay = vi
    .spyOn(HTMLMediaElement.prototype, 'play')
    .mockImplementation(function () {
      paused.set(this, false)
      this.dispatchEvent(new Event('play'))
      this.dispatchEvent(new Event('playing'))
      return Promise.resolve()
    })
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
  mocks.playback = {
    audio: Object.assign(document.createElement('audio'), { volume: 0.36 }),
    discoveryPreview: { id: null, stop: vi.fn() },
    spotifyPlayback: { id: null, stop: vi.fn() },
  }
  mocks.stream.mockReturnValue(
    '/rest/stream?u=listener&t=token&id=library%2Ftrack',
  )
  discoveryRequest.mockResolvedValue(waveform)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('loads authenticated actual peaks only when opened, preserving waveform and selection on collapse', async () => {
  const view = render(<Harness active={false} />)
  expect(discoveryRequest).not.toHaveBeenCalled()
  expect(readyChange).toHaveBeenLastCalledWith(false)
  view.rerender(<Harness active />)
  await flush()
  expect(discoveryRequest).toHaveBeenCalledWith(
    '/reference/library%2Ftrack/waveform',
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({
        subsonic: { u: 'listener', t: 'token', s: 'salt' },
      }),
    }),
  )
  expect(readyChange).toHaveBeenLastCalledWith(true)
  expect(
    screen.getByRole('slider', { name: 'Конец фрагмента' }),
  ).toHaveAttribute('aria-valuemax', '120')
  const path = view.container.querySelector('svg.discovery-fragment-wave path')
  expect(path.getAttribute('d')).toContain('L600.00,7.00')
  view.rerender(<Harness active={false} />)
  view.rerender(<Harness active />)
  await flush()
  expect(discoveryRequest).toHaveBeenCalledTimes(1)
  expect(selection()).toEqual({ startSeconds: 0, endSeconds: 25 })
})

it('uses decoded duration to clamp old metadata and supplies a valid initial interval', async () => {
  discoveryRequest.mockResolvedValue({ ...waveform, duration: 12.345 })
  render(<Harness initial={{ startSeconds: 0, endSeconds: 25 }} />)
  await flush()
  expect(selection()).toEqual({ startSeconds: 0, endSeconds: 12.34 })
  expect(readyChange).toHaveBeenLastCalledWith(true)
})

it.each(['mouse', 'touch'])(
  'draws forward and backward intervals with %s and constrains each boundary',
  async (pointerType) => {
    render(<Harness />)
    await flush()
    const element = area()
    move(element, 'pointerDown', 170, pointerType)
    move(element, 'pointerMove', 220, pointerType)
    move(element, 'pointerUp', 220, pointerType)
    expect(selection()).toEqual({ startSeconds: 80, endSeconds: 105 })
    move(element, 'pointerDown', 210, pointerType)
    move(element, 'pointerMove', 150, pointerType)
    move(element, 'pointerUp', 150, pointerType)
    expect(selection()).toEqual({ startSeconds: 70, endSeconds: 100 })
    move(
      screen.getByRole('slider', { name: 'Начало фрагмента' }),
      'pointerDown',
      150,
      pointerType,
    )
    move(element, 'pointerMove', 225, pointerType)
    move(element, 'pointerUp', 225, pointerType)
    expect(selection()).toEqual({ startSeconds: 99, endSeconds: 100 })
    move(
      screen.getByRole('slider', { name: 'Конец фрагмента' }),
      'pointerDown',
      210,
      pointerType,
    )
    move(element, 'pointerMove', 800, pointerType)
    move(element, 'pointerUp', 800, pointerType)
    expect(selection()).toEqual({ startSeconds: 99, endSeconds: 200 })
  },
)

it('caps dragged ranges at 120 seconds and ignores other fingers and cancelled gestures', async () => {
  render(<Harness />)
  await flush()
  const element = area()
  move(element, 'pointerDown', 10, 'touch', 8)
  move(element, 'pointerMove', 410, 'touch', 9)
  expect(selection()).toEqual({ startSeconds: 0, endSeconds: 1 })
  move(element, 'pointerMove', 410, 'touch', 8)
  expect(selection()).toEqual({ startSeconds: 0, endSeconds: 120 })
  move(element, 'pointerCancel', 300, 'touch', 8)
  move(element, 'pointerMove', 30, 'touch', 8)
  expect(selection()).toEqual({ startSeconds: 0, endSeconds: 120 })
})

it('accepts exact fractional fields and keyboard bounds while invalid drafts gate search', async () => {
  render(<Harness />)
  await flush()
  const beginning = screen.getByRole('textbox', {
    name: 'Начало, время фрагмента',
  })
  const ending = screen.getByRole('textbox', { name: 'Конец, время фрагмента' })
  fireEvent.change(beginning, { target: { value: '01:20.25' } })
  expect(readyChange).toHaveBeenLastCalledWith(false)
  fireEvent.keyDown(beginning, { key: 'Enter' })
  fireEvent.change(ending, { target: { value: '01:45,75' } })
  fireEvent.blur(ending)
  expect(selection()).toEqual({ startSeconds: 80.25, endSeconds: 105.75 })
  expect(readyChange).toHaveBeenLastCalledWith(true)
  const handle = screen.getByRole('slider', { name: 'Начало фрагмента' })
  fireEvent.keyDown(handle, { key: 'ArrowRight', altKey: true })
  expect(selection().startSeconds).toBe(80.26)
  fireEvent.keyDown(handle, { key: 'End' })
  expect(selection().startSeconds).toBe(104.75)
  fireEvent.change(ending, { target: { value: '01:99' } })
  expect(readyChange).toHaveBeenLastCalledWith(false)
  fireEvent.blur(ending)
  expect(screen.getByRole('alert')).toHaveTextContent('Введите время')
  expect(ending).toHaveValue('01:45.75')
})

it('plays only the interval, moves the cursor, pauses other sources without changing the queue', async () => {
  render(<Harness initial={{ startSeconds: 80, endSeconds: 105 }} />)
  await flush()
  const element = await listen()
  expect(element.currentTime).toBe(80)
  expect(element.volume).toBe(0.36)
  expect(mocks.stream).toHaveBeenCalledWith(track.id)
  expect(mocks.playback.discoveryPreview.stop).toHaveBeenCalledOnce()
  expect(mocks.playback.spotifyPlayback.stop).toHaveBeenCalledOnce()
  expect(mediaPause.mock.contexts).toContain(mocks.playback.audio)
  element.currentTime = 90
  await act(async () => {
    const callbacks = [...frames.values()]
    frames.clear()
    callbacks.forEach((callback) => callback())
  })
  expect(
    screen.getByRole('button', { name: 'Остановить фрагмент' }),
  ).toHaveTextContent('01:30')
  expect(document.querySelector('.discovery-fragment-cursor')).toHaveStyle({
    left: '45%',
  })
  element.currentTime = 105.02
  fireEvent.timeUpdate(element)
  expect(element.paused).toBe(true)
  expect(element.currentTime).toBe(105)
  expect(frames.size).toBe(0)
  expect(
    screen.getByRole('button', { name: 'Прослушать фрагмент' }),
  ).toBeEnabled()
})

it('stops audio on field or range changes, library play, collapse, disable and unmount', async () => {
  const view = render(<Harness />)
  await flush()
  let element = await listen()
  fireEvent.keyDown(screen.getByRole('slider', { name: 'Конец фрагмента' }), {
    key: 'ArrowRight',
  })
  expect(element.paused).toBe(true)
  element = await listen()
  fireEvent.play(mocks.playback.audio)
  expect(element.paused).toBe(true)
  element = await listen()
  view.rerender(<Harness active={false} />)
  expect(element.paused).toBe(true)
  view.rerender(<Harness />)
  element = await listen()
  view.rerender(<Harness disabled />)
  expect(element.paused).toBe(true)
  view.rerender(<Harness />)
  element = await listen()
  view.unmount()
  expect(element.paused).toBe(true)
  expect(element.hasAttribute('src')).toBe(false)
  expect(frames.size).toBe(0)
  expect(readyChange).toHaveBeenLastCalledWith(false)
})

it('stops when another preview source becomes active and on page hide', async () => {
  const view = render(<Harness />)
  await flush()
  let element = await listen()
  mocks.playback = {
    ...mocks.playback,
    discoveryPreview: {
      ...mocks.playback.discoveryPreview,
      id: 'another-preview',
    },
  }
  view.rerender(<Harness />)
  expect(element.paused).toBe(true)
  mocks.playback.discoveryPreview.id = null
  view.rerender(<Harness />)
  element = await listen()
  fireEvent(window, new Event('pagehide'))
  expect(element.paused).toBe(true)
})

it('cannot restart an abandoned play request after collapse', async () => {
  let resolve
  mediaPlay.mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done
      }),
  )
  const view = render(<Harness />)
  await flush()
  const element = await listen()
  view.rerender(<Harness active={false} />)
  const pausedBefore = mediaPause.mock.calls.length
  await act(async () => {
    resolve()
  })
  expect(mediaPause.mock.calls.length).toBeGreaterThan(pausedBefore)
  expect(element.paused).toBe(true)
  expect(frames.size).toBe(0)
})

it('rejects delayed native playback after the main player claims audio', async () => {
  let resolve
  const nativePlay = mediaPlay.getMockImplementation()
  mediaPlay.mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done
      }),
  )
  render(<Harness />)
  await flush()
  const element = await listen()
  fireEvent.play(mocks.playback.audio)
  await act(async () => {
    await nativePlay.call(element)
  })
  expect(element.paused).toBe(true)
  expect(frames.size).toBe(0)
  await act(async () => {
    resolve()
  })
  expect(element.paused).toBe(true)
  expect(
    screen.getByRole('button', { name: 'Прослушать фрагмент' }),
  ).toBeEnabled()
})

it('does not let an older play promise pause a newer accepted audition', async () => {
  let resolveFirst
  mediaPlay.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveFirst = resolve
      }),
  )
  render(<Harness />)
  await flush()
  await listen()
  fireEvent.click(screen.getByRole('button', { name: 'Остановить фрагмент' }))
  const element = await listen()
  expect(element.paused).toBe(false)
  await act(async () => {
    resolveFirst()
  })
  expect(element.paused).toBe(false)
  expect(
    screen.getByRole('button', { name: 'Остановить фрагмент' }),
  ).toBeEnabled()
})

it('aborts waveform work on track replacement and ignores a late result', async () => {
  const pending = []
  discoveryRequest.mockImplementation(
    (path, options) =>
      new Promise((resolve) => pending.push({ path, options, resolve })),
  )
  const view = render(<Harness />)
  view.rerender(<Harness track={{ ...track, id: 'replacement' }} />)
  expect(pending[0].options.signal.aborted).toBe(true)
  await act(async () => {
    pending[0].resolve({ ...waveform, duration: 50 })
  })
  expect(readyChange).toHaveBeenLastCalledWith(false)
  await act(async () => {
    pending[1].resolve({ ...waveform, duration: 12 })
  })
  expect(selection()).toEqual({ startSeconds: 0, endSeconds: 12 })
  expect(readyChange).toHaveBeenLastCalledWith(true)
})

it('keeps search gated after a failed waveform and recovers through an explicit retry', async () => {
  discoveryRequest.mockRejectedValueOnce(new Error('Трек недоступен.'))
  render(<Harness />)
  await flush()
  expect(screen.getByRole('alert')).toHaveTextContent('Трек недоступен.')
  expect(readyChange).toHaveBeenLastCalledWith(false)
  fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))
  await flush()
  expect(readyChange).toHaveBeenLastCalledWith(true)
  expect(discoveryRequest).toHaveBeenCalledTimes(2)
})
