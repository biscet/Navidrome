import { act, renderHook } from '@testing-library/react-hooks'
import { useSourcePlayback } from './useSourcePlayback'

const mocks = vi.hoisted(() => ({
  provider: { getList: vi.fn() },
  dispatch: vi.fn(),
  notify: vi.fn(),
  state: { library: { selectedLibraries: ['one'] }, player: { smart: false } },
}))
vi.mock('react-redux', () => ({
  useDispatch: () => mocks.dispatch,
  useSelector: (selector) => selector(mocks.state),
}))
vi.mock('react-admin', () => ({
  useDataProvider: () => mocks.provider,
  useNotify: () => mocks.notify,
}))
vi.mock('../actions', () => ({
  playTracks: (data, ids, id) => ({ type: 'PLAY', data, id }),
  shuffleTracks: (data) => ({ type: 'SHUFFLE', data }),
}))

const source = {
  resource: 'song',
  filter: { title: 'night' },
  sort: { field: 'title', order: 'ASC' },
}
const deferred = () => {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('useSourcePlayback', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.state.library.selectedLibraries = ['one']
    mocks.state.player.smart = false
  })

  it('starts a track beyond the current page from the complete ordered result', async () => {
    const songs = Array.from({ length: 40 }, (_, index) => ({
      id: String(index),
      title: `Song ${index}`,
    }))
    mocks.provider.getList.mockResolvedValue({ data: songs })
    const { result } = renderHook(() => useSourcePlayback(source))
    await act(async () => {
      expect(await result.current('24')).toBe(true)
    })
    const action = mocks.dispatch.mock.calls[0][0]
    expect(Object.values(action.data)).toEqual(songs)
    expect(action.id).toBe('source:24')
  })

  it('leaves the existing queue alone when loading fails or the selected file disappeared', async () => {
    mocks.provider.getList
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ data: [{ id: 'other', title: 'Other' }] })
    const { result } = renderHook(() => useSourcePlayback(source))
    await act(async () => {
      expect(await result.current('track')).toBe(false)
    })
    await act(async () => {
      expect(await result.current('track')).toBe(false)
    })
    expect(mocks.dispatch).not.toHaveBeenCalled()
    expect(mocks.notify).toHaveBeenCalledTimes(2)
  })

  it.each([true, false])(
    'starts the selected Tracks row with smart mode %s',
    async (smart) => {
      mocks.state.player.smart = smart
      const songs = Array.from({ length: 100 }, (_, id) => ({
        id,
        title: `Song ${id}`,
      }))
      mocks.provider.getList.mockResolvedValue({ data: songs })
      const { result } = renderHook(() =>
        useSourcePlayback({ ...source, smartFromTrack: true }),
      )
      await act(async () => {
        expect(await result.current('24')).toBe(true)
      })
      const action = mocks.dispatch.mock.calls[0][0]
      expect(Object.values(action.data)).toEqual(smart ? [songs[24]] : songs)
      expect(action.id).toBe(smart ? 'source:0' : 'source:24')
      expect(mocks.provider.getList).toHaveBeenCalledWith('song', {
        pagination: { page: 1, perPage: 0 },
        sort: source.sort,
        filter: { ...source.filter, library_id: ['one'] },
      })
    },
  )

  it('keeps complete album and playlist sources when smart mode is enabled', async () => {
    mocks.state.player.smart = true
    const songs = [{ id: 'first' }, { id: 'selected' }, { id: 'last' }]
    mocks.provider.getList.mockResolvedValue({ data: songs })
    for (const resource of ['song', 'playlistTrack']) {
      const { result, unmount } = renderHook(() =>
        useSourcePlayback({ resource, filter: { album_id: 'album' } }),
      )
      await act(async () => result.current('selected'))
      expect(Object.values(mocks.dispatch.mock.lastCall[0].data)).toEqual(songs)
      unmount()
    }
  })

  it('keeps explicit shuffle-all playback intact with smart mode enabled', async () => {
    mocks.state.player.smart = true
    const songs = [{ id: 'first' }, { id: 'last' }]
    mocks.provider.getList.mockResolvedValue({ data: songs })
    const { result } = renderHook(() =>
      useSourcePlayback({ ...source, smartFromTrack: true }),
    )
    await act(async () => result.current(undefined, { shuffle: true }))
    expect(mocks.dispatch).toHaveBeenCalledWith({
      type: 'SHUFFLE',
      data: {
        'source:0': songs[0],
        'source:1': songs[1],
      },
    })
  })

  it.each([true, false])(
    'uses the latest smart mode if changed to %s while the source loads',
    async (enabled) => {
      mocks.state.player.smart = !enabled
      const pending = deferred()
      mocks.provider.getList.mockReturnValue(pending.promise)
      const songs = [{ id: 'first' }, { id: 'selected' }, { id: 'last' }]
      const { result, rerender } = renderHook(() =>
        useSourcePlayback({ ...source, smartFromTrack: true }),
      )
      const play = result.current('selected')
      mocks.state.player.smart = enabled
      rerender()
      await act(async () => {
        pending.resolve({ data: songs })
        expect(await play).toBe(true)
      })
      expect(Object.values(mocks.dispatch.mock.lastCall[0].data)).toEqual(
        enabled ? [songs[1]] : songs,
      )
    },
  )

  it('does not replace the queue with a missing smart seed', async () => {
    mocks.state.player.smart = true
    mocks.provider.getList.mockResolvedValue({
      data: [{ id: 'missing', missing: true }, { id: 'other' }],
    })
    const { result } = renderHook(() =>
      useSourcePlayback({ ...source, smartFromTrack: true }),
    )
    await act(async () => expect(await result.current('missing')).toBe(false))
    expect(mocks.dispatch).not.toHaveBeenCalled()
  })

  it('ignores a slower request from an earlier source', async () => {
    const older = deferred()
    const newer = deferred()
    mocks.provider.getList
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise)
    const first = renderHook(() => useSourcePlayback(source))
    const second = renderHook(() =>
      useSourcePlayback({ ...source, filter: { album_id: 'new' } }),
    )
    const firstPlay = first.result.current('old')
    const secondPlay = second.result.current('new')
    await act(async () => {
      newer.resolve({ data: [{ id: 'new' }] })
      await secondPlay
      older.resolve({ data: [{ id: 'old' }] })
      expect(await firstPlay).toBe(false)
    })
    expect(mocks.dispatch).toHaveBeenCalledTimes(1)
    expect(Object.values(mocks.dispatch.mock.calls[0][0].data)[0].id).toBe(
      'new',
    )
  })

  it('invalidates an in-flight source after filters or libraries change', async () => {
    const pending = deferred()
    mocks.provider.getList.mockReturnValue(pending.promise)
    const { result, rerender } = renderHook(
      ({ source }) => useSourcePlayback(source),
      { initialProps: { source } },
    )
    const play = result.current('old')
    mocks.state.library.selectedLibraries = ['two']
    rerender({ source: { ...source, filter: { title: 'day' } } })
    await act(async () => {
      pending.resolve({ data: [{ id: 'old' }] })
      expect(await play).toBe(false)
    })
    expect(mocks.dispatch).not.toHaveBeenCalled()
  })
})
