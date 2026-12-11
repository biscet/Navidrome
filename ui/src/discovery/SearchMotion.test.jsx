import { cleanup, render } from '@testing-library/react'
import SearchMotion from './SearchMotion'

let paints
let context
let getContext
let particlePosition
const viewport = { width: 720, height: 300 }

// Inspect what the canvas actually paints, without prescribing exact palette
// values, particle counts, or the geometry's implementation.
const colors = () =>
  paints
    .filter(
      ({ x, y }) =>
        x >= 0 && x <= viewport.width && y >= 0 && y <= viewport.height,
    )
    .map(({ color, x, y }) => {
      const [red, green, blue] = color.match(/[\d.]+/g).map(Number)
      return { red, green, blue, x, y }
    })
const expectProgressAt = (fraction) => {
  // Check the position of the wipe, not the number of colored particles:
  // perspective makes their on-screen density nonuniform. Leave room for a
  // narrow soft boundary while checking both sides of the visible surface.
  const samples = colors()
  const left = samples.filter(({ x }) => x < (fraction - 0.05) * viewport.width)
  const right = samples.filter(
    ({ x }) => x > (fraction + 0.05) * viewport.width,
  )
  expect(left.length).toBeGreaterThan(0)
  expect(right.length).toBeGreaterThan(0)
  expect(left.every(({ red, green, blue }) => green > red && blue > red)).toBe(
    true,
  )
  expect(right.every(({ red, green, blue }) => red > green && red > blue)).toBe(
    true,
  )
}
const processedFraction = () => {
  const samples = colors()
  expect(samples.length).toBeGreaterThan(0)
  return (
    samples.filter(({ red, green, blue }) => green > red && blue > red).length /
    samples.length
  )
}
const expectPink = () => {
  const samples = colors()
  expect(samples.length).toBeGreaterThan(0)
  expect(
    samples.every(({ red, green, blue }) => red > green && red > blue),
  ).toBe(true)
}

beforeEach(() => {
  paints = []
  particlePosition = null
  context = {
    fillStyle: '',
    clearRect: vi.fn(() => {
      paints = []
    }),
    setTransform: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    arc: vi.fn((x, y) => {
      particlePosition = { x, y }
    }),
    fill: vi.fn(() => {
      paints.push({ color: context.fillStyle, ...particlePosition })
    }),
  }
  vi.stubGlobal('CanvasRenderingContext2D', function CanvasContext() {})
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  )
  vi.stubGlobal('requestAnimationFrame', vi.fn())
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  getContext = vi
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue(context)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 720,
    height: 300,
    x: 0,
    y: 0,
    top: 0,
    right: 720,
    bottom: 300,
    left: 0,
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('recolors the processed share on polling updates without restarting the canvas', () => {
  const job = { id: 'search-one', state: 'running', total: 20 }
  const { container, rerender } = render(
    <SearchMotion job={{ ...job, processed: 0 }} />,
  )
  const canvas = container.querySelector('canvas')
  expectPink()

  for (const processed of [5, 10, 15]) {
    rerender(<SearchMotion job={{ ...job, processed }} />)
    expectProgressAt(processed / job.total)
  }
  expect(container.querySelector('canvas')).toBe(canvas)
  expect(getContext).toHaveBeenCalledTimes(1)
  expect(window.requestAnimationFrame).not.toHaveBeenCalled()
})

it.each([
  {},
  { processed: 5, total: 0 },
  { processed: 5, total: -10 },
  { processed: 5, total: Number.NaN },
  { processed: 5, total: Number.POSITIVE_INFINITY },
  { processed: Number.NaN, total: 20 },
  { processed: -5, total: 20 },
])('keeps unknown or invalid progress pink: %j', (counts) => {
  render(<SearchMotion job={{ state: 'running', ...counts }} />)
  expectPink()
})

it('clamps excess progress to a fully recolored wave', () => {
  render(<SearchMotion job={{ state: 'running', processed: 25, total: 20 }} />)
  expect(processedFraction()).toBe(1)
})

it('fully recolors a completed job even without counters', () => {
  const { rerender } = render(
    <SearchMotion job={{ state: 'running', processed: 5, total: 20 }} />,
  )
  expectProgressAt(0.25)
  rerender(<SearchMotion job={{ state: 'done' }} />)
  expect(processedFraction()).toBe(1)
})

it.each(['cancelled', 'error'])(
  'retains the previous progress through %s, then resets for a new queued search',
  (state) => {
    const { rerender } = render(
      <SearchMotion
        job={{ id: 'search-one', state: 'running', processed: 7, total: 10 }}
      />,
    )
    const lastFraction = processedFraction()
    expectProgressAt(0.7)

    rerender(<SearchMotion job={{ state }} />)
    expect(processedFraction()).toBe(lastFraction)

    rerender(<SearchMotion job={{ state: 'queued' }} />)
    expectPink()
    expect(getContext).toHaveBeenCalledTimes(1)
  },
)

// The canvas clips particles outside its rectangle. Both cut edges should stay
// populated so the wave continues out of the block instead of exposing ends.
it('extends the particle field beyond both visible canvas edges', () => {
  render(<SearchMotion job={{ state: 'running', processed: 0, total: 20 }} />)
  expect(paints.some(({ x }) => x < 0)).toBe(true)
  expect(paints.some(({ x }) => x > viewport.width)).toBe(true)
  const visible = colors()
  expect(visible.some(({ x }) => x < viewport.width * 0.05)).toBe(true)
  expect(visible.some(({ x }) => x > viewport.width * 0.95)).toBe(true)
})
