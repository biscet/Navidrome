import { act, cleanup, renderHook } from '@testing-library/react-hooks'
import useReferenceLibrary from './useReferenceLibrary'

const deferred = () => {
  let resolve
  let reject
  const promise = new Promise((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}
const songs = (prefix, count = 8) =>
  Array.from({ length: count }, (_, index) => ({
    id: `${prefix}-${index}`,
    title: `${prefix} ${index}`,
  }))
const resolvePage = (pending, data, total) =>
  act(async () => {
    pending.resolve({ data, total })
    await pending.promise
  })
const advance = (ms) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
const setup = (getList) => {
  const provider = { getList }
  return {
    provider,
    ...renderHook((props) => useReferenceLibrary({ provider, ...props }), {
      initialProps: { libraries: ['one'], selected: null },
    }),
  }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('retains the complete displayed page while page two loads and commits once', async () => {
  const first = deferred()
  const second = deferred()
  const getList = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise)
  const { result } = setup(getList)
  const firstSongs = songs('first')
  const secondSongs = songs('second', 2)
  await resolvePage(first, firstSongs, 10)
  const firstKey = result.current.loadedKey
  act(() => result.current.setPage(2))
  expect(result.current).toMatchObject({
    songs: firstSongs,
    page: 2,
    displayedPage: 1,
    total: 10,
    hasMore: true,
    loading: true,
    stale: true,
    loadedKey: firstKey,
  })
  await resolvePage(second, secondSongs, 10)
  expect(result.current).toMatchObject({
    songs: secondSongs,
    page: 2,
    displayedPage: 2,
    total: 10,
    hasMore: false,
    loading: false,
    stale: false,
  })
  const committed = result.all.filter(
    (value) => value.songs[0]?.id === 'second-0',
  )
  expect(committed).toHaveLength(1)
  expect(committed[0]).toMatchObject({ displayedPage: 2, loading: false })
})

it('restores an exact cached request immediately after selecting and replacing', async () => {
  const first = deferred()
  const getList = vi.fn().mockReturnValue(first.promise)
  const { result, rerender } = setup(getList)
  const firstSongs = songs('first')
  await resolvePage(first, firstSongs, 20)
  rerender({ libraries: ['one'], selected: firstSongs[0] })
  expect(result.current.songs).toEqual(firstSongs)
  rerender({ libraries: ['one'], selected: null })
  expect(result.current).toMatchObject({
    songs: firstSongs,
    loading: false,
    stale: false,
    displayedPage: 1,
  })
  expect(getList).toHaveBeenCalledTimes(1)
})

it.each(['page', 'query'])(
  'retains the currently displayed cached page before an uncached %s request',
  async (change) => {
    const first = deferred()
    const second = deferred()
    const third = deferred()
    const getList = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockReturnValueOnce(third.promise)
    const { result } = setup(getList)
    await resolvePage(first, songs('first'), 24)
    act(() => result.current.setPage(2))
    await resolvePage(second, songs('second'), 24)
    act(() => result.current.setPage(1))
    expect(result.current.songs).toEqual(songs('first'))
    expect(getList).toHaveBeenCalledTimes(2)
    act(() => {
      if (change === 'page') result.current.setPage(3)
      else result.current.setQuery('new query')
    })
    expect(result.current).toMatchObject({
      songs: songs('first'),
      displayedPage: 1,
      page: change === 'page' ? 3 : 1,
      loading: true,
    })
  },
)

it('debounces query changes but requests the next filtered page immediately', async () => {
  const first = deferred()
  const filtered = deferred()
  const second = deferred()
  const getList = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(filtered.promise)
    .mockReturnValueOnce(second.promise)
  const { result } = setup(getList)
  await resolvePage(first, songs('initial'), 24)
  act(() => result.current.setQuery('n'))
  expect(result.current.loading).toBe(true)
  await advance(150)
  act(() => result.current.setQuery('night'))
  await advance(249)
  expect(getList).toHaveBeenCalledTimes(1)
  await advance(1)
  expect(getList).toHaveBeenLastCalledWith('song', {
    pagination: { page: 1, perPage: 8 },
    sort: { field: 'title', order: 'ASC' },
    filter: { title: 'night', library_id: ['one'] },
  })
  await resolvePage(filtered, songs('night'), 20)
  act(() => result.current.setPage((page) => page + 1))
  expect(getList).toHaveBeenCalledTimes(3)
  expect(getList.mock.calls[2][1].pagination.page).toBe(2)
  expect(result.current).toMatchObject({ loading: true, displayedPage: 1 })
})

it('ignores an older page after another query has replaced it', async () => {
  const first = deferred()
  const oldPage = deferred()
  const query = deferred()
  const getList = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(oldPage.promise)
    .mockReturnValueOnce(query.promise)
  const { result } = setup(getList)
  await resolvePage(first, songs('first'), 30)
  act(() => result.current.setPage(2))
  act(() => result.current.setQuery('new'))
  await advance(250)
  await resolvePage(query, songs('new', 1), 1)
  await resolvePage(oldPage, songs('old'), 30)
  expect(result.current).toMatchObject({
    songs: songs('new', 1),
    displayedPage: 1,
    total: 1,
    loading: false,
    stale: false,
  })
  act(() => result.current.setQuery(''))
  expect(result.current.songs).toEqual(songs('first'))
  expect(result.current.loading).toBe(false)
  act(() => result.current.setPage(2))
  expect(getList).toHaveBeenCalledTimes(4)
})

it('resets library paging without exposing the old library and scopes cached pages', async () => {
  const first = deferred()
  const second = deferred()
  const other = deferred()
  const getList = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise)
    .mockReturnValueOnce(other.promise)
  const { result, rerender } = setup(getList)
  await resolvePage(first, songs('one-first'), 16)
  act(() => result.current.setPage(2))
  await resolvePage(second, songs('one-second'), 16)
  const beforeSwitch = result.all.length
  rerender({ libraries: ['two'], selected: null })
  expect(result.current).toMatchObject({
    page: 1,
    displayedPage: 1,
    songs: [],
    total: null,
    loading: true,
    stale: true,
  })
  expect(
    result.all.slice(beforeSwitch).every((value) => value.songs.length === 0),
  ).toBe(true)
  expect(getList.mock.calls[2][1]).toMatchObject({
    pagination: { page: 1 },
    filter: { library_id: ['two'] },
  })
  await resolvePage(other, songs('two-first'), 9)
  rerender({ libraries: ['one'], selected: null })
  expect(result.current).toMatchObject({
    page: 1,
    displayedPage: 1,
    songs: songs('one-first'),
    loading: false,
    stale: false,
  })
  expect(getList).toHaveBeenCalledTimes(3)
})

it('keeps failed replacement rows stale and retries without debounce', async () => {
  const first = deferred()
  const failed = deferred()
  const retried = deferred()
  const getList = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(failed.promise)
    .mockReturnValueOnce(retried.promise)
  const { result } = setup(getList)
  await resolvePage(first, songs('first'), 20)
  act(() => result.current.setPage(2))
  await act(async () => {
    failed.reject(new Error('offline'))
    await failed.promise.catch(() => {})
  })
  expect(result.current).toMatchObject({
    songs: songs('first'),
    displayedPage: 1,
    loading: false,
    stale: true,
    error: 'Не удалось загрузить песни из медиатеки.',
  })
  act(() => result.current.retry())
  expect(getList).toHaveBeenCalledTimes(3)
  expect(result.current).toMatchObject({
    loading: true,
    stale: true,
    error: '',
  })
  await resolvePage(retried, songs('second'), 20)
  expect(result.current).toMatchObject({ displayedPage: 2, stale: false })
})

it('does not cache a pending response after selection cancels the request', async () => {
  const older = deferred()
  const fresh = deferred()
  const getList = vi
    .fn()
    .mockReturnValueOnce(older.promise)
    .mockReturnValueOnce(fresh.promise)
  const { result, rerender } = setup(getList)
  rerender({ libraries: ['one'], selected: { id: 'current' } })
  await resolvePage(older, songs('stale'), 8)
  expect(result.current.songs).toEqual([])
  rerender({ libraries: ['one'], selected: null })
  expect(result.current.loading).toBe(true)
  expect(getList).toHaveBeenCalledTimes(2)
  await resolvePage(fresh, [{ id: 'gone', missing: true }, { id: 'usable' }])
  expect(result.current).toMatchObject({
    songs: [{ id: 'usable' }],
    total: null,
    hasMore: false,
    stale: false,
  })
})
