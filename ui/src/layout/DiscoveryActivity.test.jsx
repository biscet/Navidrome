import { act, cleanup, render, screen, within } from '@testing-library/react'
import { createMemoryHistory } from 'history'
import { Router } from 'react-router-dom'
import DiscoveryActivity from './DiscoveryActivity'
import Layout from './Layout'
import Menu from './Menu'

const mocks = vi.hoisted(() => ({ discovery: null }))
vi.mock('../discovery/useDiscovery', () => ({
  default: () => mocks.discovery,
  DiscoveryProvider: ({ children }) => children,
}))
vi.mock('react-redux', () => ({
  useSelector: (select) => select({ player: { queue: [] } }),
}))
vi.mock('react-admin', () => ({
  getResources: () => [],
  useTranslate: () => (key) => key,
  Layout: ({ children }) => children,
}))
vi.mock('../config', () => ({ default: { enableFavourites: true } }))
vi.mock('./PlaylistsSubMenu', () => ({ default: () => null }))
vi.mock('../common/LibrarySelector', () => ({ default: () => null }))
vi.mock('../studio/Search', () => ({ SearchField: () => null }))
vi.mock('../studio/AlbumRoulette', () => ({
  AlbumRouletteButton: () => null,
  AlbumRouletteProvider: ({ children }) => children,
}))
vi.mock('./AppBar', () => ({ default: () => null }))
vi.mock('./Notification', () => ({ default: () => null }))
vi.mock('../themes/useCurrentTheme', () => ({ default: () => ({}) }))
vi.mock('../common', () => ({ useSearchRefocus: () => {} }))
vi.mock('../studio/DesktopPlayer', () => ({ PlaybackQueue: () => null }))
vi.mock('../studio/PlaybackContext', () => ({
  usePlayback: () => ({ queueOpen: false }),
}))
vi.mock('../studio/ScrollRestoration', () => ({ default: () => null }))

function mountNavigation() {
  const history = createMemoryHistory({ initialEntries: ['/album'] })
  const view = () => (
    <Router history={history}>
      <Menu />
      <Layout />
    </Router>
  )
  const rendered = render(view())
  return { history, refresh: () => rendered.rerender(view()) }
}

function discoveryLinks() {
  return screen.getAllByRole('link', { name: /Открывать/ })
}

beforeEach(() => {
  mocks.discovery = { job: { state: 'idle' } }
})
afterEach(cleanup)

describe('discovery activity in navigation', () => {
  it('renders nothing outside a discovery provider', () => {
    mocks.discovery = null
    const { container } = render(<DiscoveryActivity />)
    expect(container).toBeEmptyDOMElement()
  })

  it.each(['queued', 'running'])(
    'shows an accessible ring in both discovery links while %s',
    (state) => {
      mocks.discovery = { job: { state } }
      mountNavigation()
      expect(discoveryLinks()).toHaveLength(2)
      for (const link of discoveryLinks()) {
        expect(link).toHaveAttribute('href', '/discover')
        expect(link).toHaveClass('music-discovery-nav-link')
        expect(
          within(link).getByRole('status', {
            name: 'Исследование выполняется',
          }),
        ).toHaveClass('is-running')
      }
      expect(screen.getAllByRole('status')).toHaveLength(2)
    },
  )

  it('replaces both rings with completion dots and keeps them across navigation', () => {
    mocks.discovery = { job: { state: 'running' } }
    const { history, refresh } = mountNavigation()
    mocks.discovery = { job: { state: 'done' } }
    refresh()
    for (const link of discoveryLinks()) {
      const activity = within(link).getByRole('status', {
        name: 'Исследование завершено',
      })
      expect(activity).toHaveClass('is-done')
      expect(activity).toHaveAttribute('title', 'Исследование завершено')
      expect(activity).not.toHaveClass('is-running')
    }
    act(() => history.push('/discover'))
    act(() => history.push('/listen'))
    expect(
      screen.getAllByRole('status', { name: 'Исследование завершено' }),
    ).toHaveLength(2)
  })

  it.each(['idle', 'cancelled', 'error'])(
    'clears both indicators when the job is %s',
    (state) => {
      mocks.discovery = { job: { state: 'done' } }
      const { refresh } = mountNavigation()
      mocks.discovery = { job: { state } }
      refresh()
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
      expect(discoveryLinks()).toHaveLength(2)
    },
  )
})
