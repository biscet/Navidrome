import { useEffect } from 'react'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { Router, useLocation } from 'react-router-dom'
import { createMemoryHistory } from 'history'
import RouteTransition from './RouteTransition'

let animate
let media
let motionListeners
let originalAnimate

function Page({ onMount = () => {}, onUnmount = () => {} }) {
  const location = useLocation()
  useEffect(() => {
    onMount()
    return onUnmount
  }, [onMount, onUnmount])
  return (
    <>
      <h1>{location.pathname}</h1>
      <input aria-label="Search music" defaultValue="Miles" />
    </>
  )
}

function Surface({ children = <Page /> }) {
  return (
    <RouteTransition>
      <div id="react-admin-title">Music library</div>
      <div className="studio-content-body">{children}</div>
    </RouteTransition>
  )
}

function renderRoute(initialPath = '/', children = <Page />) {
  const history = createMemoryHistory({ initialEntries: [initialPath] })
  const view = render(
    <Router history={history}>
      <Surface>{children}</Surface>
    </Router>,
  )
  return {
    ...view,
    history,
    setContent: (content) =>
      view.rerender(
        <Router history={history}>
          <Surface>{content}</Surface>
        </Router>,
      ),
  }
}

beforeEach(() => {
  originalAnimate = Object.getOwnPropertyDescriptor(
    Element.prototype,
    'animate',
  )
  animate = vi.fn(() => ({ cancel: vi.fn() }))
  Object.defineProperty(Element.prototype, 'animate', {
    configurable: true,
    writable: true,
    value: animate,
  })
  motionListeners = new Set()
  media = {
    matches: false,
    addEventListener: vi.fn((event, listener) => motionListeners.add(listener)),
    removeEventListener: vi.fn((event, listener) =>
      motionListeners.delete(listener),
    ),
  }
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => media),
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  if (originalAnimate) {
    Object.defineProperty(Element.prototype, 'animate', originalAnimate)
  } else {
    delete Element.prototype.animate
  }
})

it('reveals the complete initial page through one stable wrapper', () => {
  const { container } = renderRoute('/album')
  const wrapper = container.querySelector('.studio-route-transition')
  expect(wrapper).toContainElement(
    screen.getByRole('heading', { name: '/album' }),
  )
  expect(wrapper).toContainElement(screen.getByText('Music library'))
  expect(animate).toHaveBeenCalledTimes(1)
  expect(animate.mock.instances[0]).toBe(wrapper)
  expect(animate).toHaveBeenCalledWith(
    [
      { opacity: 0, transform: 'translateY(8px)' },
      { opacity: 1, transform: 'translateY(0)' },
    ],
    expect.objectContaining({ duration: 320 }),
  )
})

it('animates navbar routes, back, forward and a previously visited page', () => {
  const { history, container } = renderRoute('/')
  const wrapper = container.querySelector('.studio-route-transition')
  const navigate = [
    () => history.push('/album'),
    () => history.push('/artist'),
    () => history.goBack(),
    () => history.goForward(),
    () => history.push('/album'),
  ]
  for (const [index, step] of navigate.entries()) {
    act(step)
    expect(animate).toHaveBeenCalledTimes(index + 2)
    expect(container.querySelector('.studio-route-transition')).toBe(wrapper)
    expect(screen.getByRole('heading')).toHaveTextContent(
      history.location.pathname,
    )
  }
})

it('keeps the initial reveal running through list query normalization', () => {
  const { history } = renderRoute('/album')
  const initialAnimation = animate.mock.results[0].value
  act(() => history.replace('/album?page=1&sort=name&order=ASC&filter=%7B%7D'))
  act(() => history.replace('/album?sort=name&order=ASC&filter=%7B%7D'))
  act(() => history.push('/album?sort=year&order=DESC&filter=%7B%7D'))
  expect(animate).toHaveBeenCalledTimes(1)
  expect(initialAnimation.cancel).not.toHaveBeenCalled()
})

it('reveals real pagination changes and treats an omitted page as page one', () => {
  const { history } = renderRoute('/song')
  act(() => history.replace('/song?page=1'))
  expect(animate).toHaveBeenCalledTimes(1)
  act(() => history.push('/song?page=2'))
  expect(animate).toHaveBeenCalledTimes(2)
  act(() => history.replace('/song?page=2&sort=title&order=ASC'))
  expect(animate).toHaveBeenCalledTimes(2)
  act(() => history.push('/song?page=3'))
  expect(animate).toHaveBeenCalledTimes(3)
  act(() => history.goBack())
  expect(animate).toHaveBeenCalledTimes(4)
  act(() => history.push('/song'))
  expect(animate).toHaveBeenCalledTimes(5)
})

it('reveals query-only back and forward navigation without animating typing', () => {
  const { history } = renderRoute('/search?q=Miles')
  act(() => history.push('/search?q=Coltrane'))
  act(() => history.replace('/search?q=Coltrane%20live'))
  expect(animate).toHaveBeenCalledTimes(1)
  act(() => history.goBack())
  expect(history.location.search).toBe('?q=Miles')
  expect(animate).toHaveBeenCalledTimes(2)
  act(() => history.goForward())
  expect(history.location.search).toBe('?q=Coltrane%20live')
  expect(animate).toHaveBeenCalledTimes(3)
})

it('preserves the search field, its focus and local state during query changes', () => {
  const onMount = vi.fn()
  const onUnmount = vi.fn()
  const { history } = renderRoute(
    '/search?q=Miles',
    <Page onMount={onMount} onUnmount={onUnmount} />,
  )
  const input = screen.getByRole('textbox', { name: 'Search music' })
  input.focus()
  fireEvent.change(input, { target: { value: 'Miles Davis' } })
  act(() => history.replace('/search?q=Miles%20Davis'))
  act(() => history.push('/search?q=Miles%20Davis&page=2'))
  act(() => history.goBack())
  expect(screen.getByRole('textbox', { name: 'Search music' })).toBe(input)
  expect(input).toHaveFocus()
  expect(input).toHaveValue('Miles Davis')
  expect(onMount).toHaveBeenCalledTimes(1)
  expect(onUnmount).not.toHaveBeenCalled()
})

it.each([
  ['loaded record', <h1 key="record">Kind of Blue</h1>],
  [
    'error screen',
    <p key="error" role="alert">
      Album unavailable
    </p>,
  ],
])(
  'waits for a slow detail route and reveals its %s once',
  async (_, content) => {
    const { setContent } = renderRoute('/album/one/show', null)
    expect(screen.getByText('Music library')).toBeVisible()
    expect(animate).not.toHaveBeenCalled()
    setContent(content)
    await waitFor(() => expect(animate).toHaveBeenCalledTimes(1))
    setContent(
      <>
        {content}
        <p>More details</p>
      </>,
    )
    await act(async () => {})
    expect(animate).toHaveBeenCalledTimes(1)
  },
)

it('cancels each preceding reveal during rapid navigation', () => {
  const { history } = renderRoute('/')
  const homeAnimation = animate.mock.results[0].value
  act(() => history.push('/album'))
  const albumsAnimation = animate.mock.results[1].value
  act(() => history.push('/artist'))
  expect(homeAnimation.cancel).toHaveBeenCalledTimes(1)
  expect(albumsAnimation.cancel).toHaveBeenCalledTimes(1)
  expect(animate.mock.results[2].value.cancel).not.toHaveBeenCalled()
  expect(screen.getByRole('heading', { name: '/artist' })).toBeVisible()
})

it('does not let a pending detail observer replay the next route entrance', async () => {
  const { history, setContent } = renderRoute('/album/one/show', null)
  act(() => history.push('/artist'))
  setContent(<h1>Artists</h1>)
  await waitFor(() => expect(animate).toHaveBeenCalledTimes(1))
  setContent(
    <>
      <h1>Artists</h1>
      <p>Artist information arrived</p>
    </>,
  )
  await act(async () => {})
  expect(animate).toHaveBeenCalledTimes(1)
})

it('disconnects a pending observer when its layout unmounts', async () => {
  const { container, unmount } = renderRoute('/album/one/show', null)
  const previousBody = container.querySelector('.studio-content-body')
  unmount()
  await act(async () => {
    previousBody.appendChild(document.createElement('h1'))
  })
  expect(animate).not.toHaveBeenCalled()
  expect(motionListeners.size).toBe(0)
})

it('cancels its animation and releases the motion listener on unmount', () => {
  const { unmount } = renderRoute('/')
  const animation = animate.mock.results[0].value
  unmount()
  expect(animation.cancel).toHaveBeenCalledTimes(1)
  expect(motionListeners.size).toBe(0)
})

it('honors reduced motion on initial render and subsequent navigation', () => {
  media.matches = true
  const { history } = renderRoute('/')
  act(() => history.push('/album'))
  act(() => history.goBack())
  expect(animate).not.toHaveBeenCalled()
  expect(screen.getByRole('textbox', { name: 'Search music' })).toBeVisible()
})

it('cancels an active reveal when reduced motion is enabled', () => {
  const { history } = renderRoute('/')
  const animation = animate.mock.results[0].value
  act(() => {
    media.matches = true
    for (const listener of motionListeners) listener({ matches: true })
  })
  expect(animation.cancel).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('textbox', { name: 'Search music' })).toBeVisible()
  act(() => history.push('/album'))
  expect(animate).toHaveBeenCalledTimes(1)
})

it('keeps content usable when the Web Animations API is unavailable', () => {
  delete Element.prototype.animate
  const { history } = renderRoute('/')
  act(() => history.push('/album'))
  const input = screen.getByRole('textbox', { name: 'Search music' })
  expect(input).toBeVisible()
  input.focus()
  expect(input).toHaveFocus()
  expect(animate).not.toHaveBeenCalled()
})

it('keeps navigation usable when media queries are unavailable', () => {
  vi.stubGlobal('matchMedia', undefined)
  const { history } = renderRoute('/')
  act(() => history.push('/album'))
  expect(screen.getByRole('heading', { name: '/album' })).toBeVisible()
  expect(animate).not.toHaveBeenCalled()
})
