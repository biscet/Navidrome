import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import DesktopPlayer, { QueueContents, SmartQueueStatus } from './DesktopPlayer'
import MobilePlayer from './MobilePlayer'
import NowPlaying from './NowPlaying'

const mocks = vi.hoisted(() => ({ playback: {}, cover: vi.fn() }))
// Responsive layout is verified in the browser, not jsdom's desktop styles.
vi.mock('./player.css', () => ({}))
vi.mock('./PlaybackContext', () => ({
  usePlayback: () => mocks.playback,
  formatPlaybackTime: (value) => String(value),
}))
vi.mock('../audioplayer/PlayerToolbar', () => ({
  default: () => <li data-testid="library-toolbar" />,
}))
vi.mock('../subsonic', () => ({
  default: { getCoverArtUrl: (...args) => mocks.cover(...args) },
}))
vi.mock('./NowPlayingArtwork', () => ({
  default: ({ track }) => (
    <div data-testid="artwork" data-cover={track.cover} />
  ),
}))
vi.mock('@material-ui/core', () => ({
  useMediaQuery: () => true,
  Dialog: ({ open, children }) =>
    open ? <div role="dialog">{children}</div> : null,
}))

const libraryCurrent = {
  uuid: 'local',
  trackId: 'local',
  name: 'Library song',
  song: { albumId: 'album' },
}
beforeEach(() => {
  vi.clearAllMocks()
  mocks.playback = {
    current: {
      uuid: 'audition:spotify:external',
      name: 'External song',
      singer: 'External artist',
      cover: 'https://images.example/cover.jpg',
      externalUrl: 'https://open.spotify.com/track/example',
    },
    libraryCurrent,
    currentIndex: 0,
    media: { paused: false, elapsed: 12, duration: 100, volume: 0.5 },
    duration: 100,
    ready: true,
    externalActive: true,
    externalSource: 'spotify',
    repeat: 'off',
    shuffle: false,
    smart: true,
    smartStatus: 'error',
    state: {
      queue: [libraryCurrent, { uuid: 'next', name: 'Next library song' }],
      autoPlay: false,
    },
    queueOpen: false,
    nowPlayingOpen: true,
    nowPlayingPanel: 'cover',
    toggle: vi.fn(),
    next: vi.fn(),
    previous: vi.fn(),
    toggleShuffle: vi.fn(),
    cycleRepeat: vi.fn(),
    toggleSmart: vi.fn(),
    retrySmart: vi.fn(),
    seek: vi.fn(),
    volume: vi.fn(),
    playIndex: vi.fn(),
    removeTrack: vi.fn(),
    moveTrack: vi.fn(),
    openNowPlaying: vi.fn(),
    closeNowPlaying: vi.fn(),
    setNowPlayingPanel: vi.fn(),
    toggleQueue: vi.fn(),
  }
})
afterEach(cleanup)

it('shows external metadata and attribution while preserving only source transport controls', () => {
  render(<DesktopPlayer />)
  expect(screen.getByRole('button', { name: 'External song' })).toBeVisible()
  expect(screen.getByText('External artist')).toBeVisible()
  expect(
    screen.getByRole('link', { name: 'Открыть External song в Spotify' }),
  ).toHaveAttribute('href', mocks.playback.current.externalUrl)
  for (const name of [
    'Предыдущий трек',
    'Следующий трек',
    'Перемешать',
    'Повтор очереди',
  ]) {
    expect(screen.getByRole('button', { name })).toBeDisabled()
  }
  expect(screen.getByRole('switch', { name: 'Умный подбор' })).toBeDisabled()
  expect(screen.queryByTestId('library-toolbar')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Пауза' }))
  fireEvent.change(
    screen.getByRole('slider', { name: 'Позиция воспроизведения' }),
    { target: { value: '24' } },
  )
  fireEvent.change(screen.getByRole('slider', { name: 'Громкость' }), {
    target: { value: '0.7' },
  })
  expect(mocks.playback.toggle).toHaveBeenCalledOnce()
  expect(mocks.playback.seek).toHaveBeenCalledWith(24)
  expect(mocks.playback.volume).toHaveBeenCalledWith(0.7)
})

it('keeps the mobile player visible for external playback with no library queue', () => {
  mocks.playback.state.queue = []
  mocks.playback.externalSource = 'preview'
  mocks.playback.current.externalUrl = 'https://www.deezer.com/track/123'
  render(<MobilePlayer visible={false} />)
  expect(
    screen.getByRole('button', { name: 'Открыть плеер: External song' }),
  ).toBeVisible()
  const source = screen.getByRole('link', {
    name: 'Открыть External song на сайте источника',
  })
  expect(source).toHaveTextContent('30 с')
  expect(source.closest('button')).toBeNull()
  expect(screen.getByRole('button', { name: 'Следующий трек' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Пауза' }))
  expect(mocks.playback.toggle).toHaveBeenCalledOnce()
})

it('uses the external cover in Now Playing without requesting a library cover or showing library actions', () => {
  mocks.playback.state.queue = []
  render(<NowPlaying visible={false} />)
  expect(screen.getByRole('dialog')).toBeVisible()
  expect(screen.getByRole('heading', { name: 'External song' })).toBeVisible()
  expect(screen.getByTestId('artwork')).toHaveAttribute(
    'data-cover',
    mocks.playback.current.cover,
  )
  expect(mocks.cover).not.toHaveBeenCalled()
  expect(screen.queryByTestId('library-toolbar')).not.toBeInTheDocument()
  expect(
    screen.getByRole('link', { name: 'Открыть External song в Spotify' }),
  ).toBeVisible()
})

it('shows the library queue paused and prevents queue edits during external listening', () => {
  render(<QueueContents playback={mocks.playback} />)
  expect(screen.getByText('На паузе')).toBeVisible()
  expect(screen.queryByText('External song')).not.toBeInTheDocument()
  for (const button of screen.getAllByRole('button'))
    expect(button).toBeDisabled()
  fireEvent.click(
    screen.getByRole('button', { name: 'Слушать Next library song' }),
  )
  expect(mocks.playback.playIndex).not.toHaveBeenCalled()
})

it('shows smart selection as suspended and hides its retry while external music plays', () => {
  render(<SmartQueueStatus playback={mocks.playback} />)
  expect(screen.getByRole('status')).toHaveTextContent(
    'Приостановлен: прослушивание',
  )
  expect(
    screen.queryByRole('button', { name: 'Повторить' }),
  ).not.toBeInTheDocument()
})

it('restores library controls and removes external attribution after the overlay ends', () => {
  mocks.playback.externalActive = false
  mocks.playback.current = libraryCurrent
  mocks.playback.nowPlayingOpen = false
  render(<DesktopPlayer />)
  expect(screen.getByRole('button', { name: 'Следующий трек' })).toBeEnabled()
  expect(screen.getByRole('button', { name: 'Повтор очереди' })).toBeEnabled()
  expect(screen.getByRole('switch', { name: 'Умный подбор' })).toBeEnabled()
  expect(
    screen.queryByRole('link', { name: /Spotify/ }),
  ).not.toBeInTheDocument()
  expect(screen.getByTestId('library-toolbar')).toBeInTheDocument()
})
