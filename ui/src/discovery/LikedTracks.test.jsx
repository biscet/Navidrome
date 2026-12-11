import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import LikedTracks from './LikedTracks'
import useFeedback from './useFeedback'

vi.mock('../utils/urls', () => ({ baseUrl: (path) => path }))
vi.mock('../subsonic', () => ({ default: { getCoverArtUrl: () => '' } }))

const track = {
  id: 'a'.repeat(32),
  title: 'Canopy',
  artist: 'Emancipator',
  source: 'Deezer',
  url: 'https://www.deezer.com/track/1',
  spotifyUrl: 'https://open.spotify.com/track/6rqhFgbbKwnb9MLmUQDhG6',
  previewUrl: '/api/discovery/preview/' + 'a'.repeat(32),
  previewSeconds: 15,
  feedback: 'like',
  ratedAt: 1788872400000,
  discovery: {
    foundAt: 1788870000000,
    input: {
      mode: 'track',
      model: 'hybrid',
      depth: 'deep',
      preferences: { genre: 'downtempo' },
      options: {
        excludeKnown: true,
        excludeSeen: false,
        diversity: 'balanced',
      },
    },
    reference: {
      id: 'local-1',
      title: '1009',
      artist: 'Bonobo',
      album: 'Black Sands',
    },
  },
}
const response = (value, ok = true) => ({
  ok,
  status: ok ? 200 : 503,
  json: async () => value,
})
let preview, spotify, onSearch
function Page() {
  const feedback = useFeedback()
  return (
    <LikedTracks
      feedback={feedback}
      preview={preview}
      spotify={spotify}
      onSearch={onSearch}
    />
  )
}
beforeEach(() => {
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({
      matches: true,
      addListener: vi.fn(),
      removeListener: vi.fn(),
    })),
  )
  preview = { id: null, play: vi.fn(), stop: vi.fn(), error: '' }
  spotify = {
    id: null,
    play: vi.fn(),
    stop: vi.fn(),
    configured: true,
    error: '',
  }
  onSearch = vi.fn()
  localStorage.setItem('token', 'test-session')
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, options) =>
      url.endsWith('/likes')
        ? response({ tracks: [track] })
        : response({ ok: true, rating: JSON.parse(options.body).rating }),
    ),
  )
})
afterEach(() => {
  vi.unstubAllGlobals()
})

it('loads saved likes with provenance, preview and Spotify actions', async () => {
  render(<Page />)
  const list = await screen.findByRole('list', { name: 'Понравившиеся треки' })
  expect(within(list).getByText('Canopy')).toBeInTheDocument()
  expect(within(list).getByText('1009')).toBeInTheDocument()
  expect(within(list).getByText('Bonobo')).toBeInTheDocument()
  expect(fetch).toHaveBeenCalledWith(
    '/api/discovery/likes',
    expect.objectContaining({
      headers: { 'X-ND-Authorization': 'Bearer test-session' },
    }),
  )
  fireEvent.click(screen.getByRole('button', { name: 'Превью: Canopy' }))
  expect(preview.play).toHaveBeenCalledWith(track)
  fireEvent.click(
    screen.getByRole('button', { name: 'Слушать в Spotify: Canopy' }),
  )
  expect(spotify.play).toHaveBeenCalledWith(track)
  fireEvent.click(screen.getByRole('button', { name: 'О поиске: Canopy' }))
  expect(await screen.findByRole('dialog')).toHaveTextContent('1009')
})

it('legacy likes remain visible with truthful missing search information', async () => {
  fetch.mockResolvedValue(
    response({
      tracks: [
        { ...track, discovery: null, previewUrl: null, spotifyUrl: null },
      ],
    }),
  )
  render(<Page />)
  expect(await screen.findByText('Ранний поиск')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Превью: Canopy' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'О поиске: Canopy' }))
  expect(await screen.findByRole('dialog')).toHaveTextContent(
    'Параметры этого поиска не сохранились.',
  )
})

it('failed unlike keeps the song and shows the server error; successful retry removes it and stops its preview', async () => {
  preview.id = track.id
  let failing = true
  fetch.mockImplementation(async (url, options) => {
    if (url.endsWith('/likes')) return response({ tracks: [track] })
    return failing
      ? response({ error: 'Оценка не сохранена' }, false)
      : response({ ok: true, rating: JSON.parse(options.body).rating })
  })
  render(<Page />)
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Убрать из понравившихся: Canopy',
    }),
  )
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Оценка не сохранена',
  )
  expect(screen.getByText('Canopy')).toBeInTheDocument()
  expect(preview.stop).not.toHaveBeenCalled()
  failing = false
  fireEvent.click(
    screen.getByRole('button', { name: 'Убрать из понравившихся: Canopy' }),
  )
  await screen.findByText('Пока нет понравившихся треков')
  expect(preview.stop).toHaveBeenCalledTimes(1)
  expect(fetch).toHaveBeenLastCalledWith(
    '/api/discovery/feedback',
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ trackId: track.id, rating: null }),
    }),
  )
})

it('load failures offer retry and empty list returns to search', async () => {
  fetch
    .mockResolvedValueOnce(response({ error: 'Нет соединения' }, false))
    .mockResolvedValue(response({ tracks: [] }))
  render(<Page />)
  expect(await screen.findByRole('alert')).toHaveTextContent('Нет соединения')
  fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Найти музыку' }))
  expect(onSearch).toHaveBeenCalledTimes(1)
})

it('remount requests the current list and ignores an aborted previous response', async () => {
  let finishFirst
  fetch
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishFirst = resolve
        }),
    )
    .mockResolvedValue(response({ tracks: [track] }))
  const first = render(<Page />)
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
  const signal = fetch.mock.calls[0][1].signal
  first.unmount()
  expect(signal.aborted).toBe(true)
  render(<Page />)
  await screen.findByText('Canopy')
  await act(async () => finishFirst(response({ tracks: [] })))
  expect(screen.getByText('Canopy')).toBeInTheDocument()
})
