import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Provider } from 'react-redux'
import { createStore } from 'redux'
import { AlbumRouletteButton, AlbumRouletteProvider } from './AlbumRoulette'
import { PlaybackProvider, usePlayback } from './PlaybackContext'
import { playerReducer } from '../reducers/playerReducer'
import { currentPlaying } from '../actions'
import { beginPlaybackRequest } from '../common/sourcePlayback'
import {
  createAlbumRoll,
  ROLL_DURATION,
  REVEAL_DURATION,
  DIALOG_FADE_DURATION,
} from './albumRoll'

const mocks = vi.hoisted(() => ({ provider: { getList: vi.fn() } }))
vi.mock('react-admin', () => ({ useDataProvider: () => mocks.provider }))

const album = {
  id: 'album-a',
  name: 'Selected album',
  albumArtist: 'Artist',
  songCount: 3,
}
const songs = [1, 2, 3].map((id) => ({
  id: `song-${id}`,
  albumId: album.id,
  album: album.name,
  artist: 'Artist',
  title: `Song ${id}`,
}))
const current = { uuid: 'old', trackId: 'old', song: { albumId: 'old-album' } }
const initial = {
  queue: [current],
  current,
  savedPlayIndex: 0,
  autoPlay: false,
  repeat: 'off',
}

function PlayerProbe() {
  const {
    nowPlayingOpen,
    nowPlayingPanel,
    nowPlayingFullscreenOwned,
    setNowPlayingPanel,
  } = usePlayback()
  return (
    <>
      <button onClick={() => setNowPlayingPanel('queue')}>Queue tab</button>
      <output data-testid="player-panel">
        {nowPlayingOpen ? nowPlayingPanel : 'closed'}:
        {String(nowPlayingFullscreenOwned)}
      </output>
    </>
  )
}
function mount() {
  const store = createStore(
    (
      root = { player: initial, library: { selectedLibraries: ['library-a'] } },
      action,
    ) => ({
      ...root,
      player: playerReducer(root.player, action),
      library:
        action.type === 'TEST_LIBRARY'
          ? { selectedLibraries: ['library-b'] }
          : root.library,
    }),
  )
  render(
    <Provider store={store}>
      <PlaybackProvider>
        <AlbumRouletteProvider>
          <AlbumRouletteButton />
        </AlbumRouletteProvider>
        <PlayerProbe />
      </PlaybackProvider>
    </Provider>,
  )
  return store
}
const tick = async (ms = 0) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
const clickStart = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Случайный альбом' }))
  await tick()
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  mocks.provider.getList.mockImplementation((resource) =>
    Promise.resolve({ data: resource === 'album' ? [album] : songs }),
  )
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('random album selection', () => {
  it('samples albums uniformly, not weighted by song count, and lands on that album', () => {
    const albums = [album, { ...album, id: 'b', songCount: 500 }]
    expect(createAlbumRoll(albums, () => 0).album.id).toBe('album-a')
    const result = createAlbumRoll(albums, () => 0.999)
    expect(result.album.id).toBe('b')
    expect(result.reel[result.winnerIndex]).toBe(result.album)
    expect(
      createAlbumRoll([
        { id: 'empty', songCount: 0 },
        { ...album, missing: true },
      ]),
    ).toBeNull()
  })
  it('spins before replacing the queue, shuffles the complete album, and opens Cover only after engine acknowledgement', async () => {
    const store = mount()
    fireEvent.click(screen.getByRole('button', { name: 'Queue tab' }))
    await clickStart()
    expect(
      screen.getByRole('dialog', { name: 'Случайный альбом' }),
    ).toBeVisible()
    expect(mocks.provider.getList).toHaveBeenCalledWith('album', {
      pagination: { page: 1, perPage: 0 },
      sort: { field: 'name', order: 'ASC' },
      filter: { library_id: ['library-a'] },
    })
    expect(mocks.provider.getList).toHaveBeenCalledWith('song', {
      pagination: { page: 1, perPage: 0 },
      sort: { field: 'album', order: 'ASC' },
      filter: { album_id: album.id, library_id: ['library-a'] },
    })
    await tick(ROLL_DURATION - 1)
    expect(store.getState().player.queue).toEqual([current])
    await tick(1)
    expect(screen.getByRole('heading', { name: album.name })).toBeVisible()
    await tick(REVEAL_DURATION)
    const state = store.getState().player
    expect(state).toMatchObject({ shuffle: true, autoPlay: true })
    expect(state.queue.map((track) => track.trackId).sort()).toEqual(
      songs.map((song) => song.id),
    )
    expect(screen.getByTestId('player-panel')).toHaveTextContent('closed')
    act(() => {
      store.dispatch(currentPlaying(state.queue[0]))
    })
    // The outgoing reel remains intact while the cover player fades in.
    expect(
      screen.getByRole('heading', { name: album.name }),
    ).toBeInTheDocument()
    expect(screen.queryByText('Загрузка альбомов…')).not.toBeInTheDocument()
    await tick(DIALOG_FADE_DURATION + 1)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByTestId('player-panel')).toHaveTextContent('cover:false')
  })
  it.each(['close', 'library', 'new-playback'])(
    'ignores a late album response after %s',
    async (reason) => {
      let resolve
      mocks.provider.getList.mockReturnValue(
        new Promise((done) => {
          resolve = done
        }),
      )
      const store = mount()
      await clickStart()
      if (reason === 'close')
        fireEvent.click(
          screen.getByRole('button', { name: 'Закрыть выбор альбома' }),
        )
      if (reason === 'library')
        act(() => {
          store.dispatch({ type: 'TEST_LIBRARY' })
        })
      if (reason === 'new-playback') beginPlaybackRequest()
      await act(async () => resolve({ data: [album] }))
      await tick(ROLL_DURATION + REVEAL_DURATION)
      expect(store.getState().player.queue).toEqual([current])
      expect(mocks.provider.getList).toHaveBeenCalledTimes(1)
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    },
  )
  it('can cancel while the reel spins without changing the playing queue', async () => {
    const store = mount()
    await clickStart()
    await tick(1000)
    fireEvent.click(
      screen.getByRole('button', { name: 'Закрыть выбор альбома' }),
    )
    await tick(ROLL_DURATION + REVEAL_DURATION)
    expect(store.getState().player.queue).toEqual([current])
    expect(screen.getByTestId('player-panel')).toHaveTextContent('closed')
  })
  it('keeps the queue on a load failure and permits retry', async () => {
    mocks.provider.getList.mockRejectedValueOnce(new Error('offline'))
    const store = mount()
    await clickStart()
    expect(screen.getByText('Не удалось загрузить альбом')).toBeVisible()
    expect(store.getState().player.queue).toEqual([current])
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    await tick(ROLL_DURATION + REVEAL_DURATION + 1)
    expect(store.getState().player.queue).toHaveLength(3)
  })
  it('does not play an empty album or missing tracks', async () => {
    mocks.provider.getList.mockImplementation((resource) =>
      Promise.resolve({
        data:
          resource === 'album'
            ? [album]
            : songs.map((song) => ({ ...song, missing: true })),
      }),
    )
    const store = mount()
    await clickStart()
    await tick(ROLL_DURATION)
    expect(screen.getByText('В альбоме нет доступных песен')).toBeVisible()
    expect(store.getState().player.queue).toEqual([current])
  })
  it('requests fullscreen from the initial click and passes ownership to the cover player', async () => {
    const request = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(document.documentElement, 'requestFullscreen', {
      configurable: true,
      value: request,
    })
    const store = mount()
    fireEvent.click(screen.getByRole('button', { name: 'Случайный альбом' }))
    expect(request).toHaveBeenCalledOnce()
    await tick(ROLL_DURATION + REVEAL_DURATION + 1)
    act(() => {
      store.dispatch(currentPlaying(store.getState().player.queue[0]))
    })
    expect(screen.getByTestId('player-panel')).toHaveTextContent('cover:true')
    delete document.documentElement.requestFullscreen
  })
})
