import { act, renderHook } from '@testing-library/react-hooks'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useDetailTracks } from './useDetailTracks'

const { getList, notify, provider } = vi.hoisted(() => {
  const getList = vi.fn()
  return { getList, notify: vi.fn(), provider: { getList } }
})

vi.mock('react-admin', () => ({
  useDataProvider: () => provider,
  useNotify: () => notify,
}))

const source = {
  resource: 'playlistTrack',
  filter: { playlist_id: 'playlist-a' },
  sort: { field: 'id', order: 'ASC' },
}

const deferred = () => {
  let resolve
  const promise = new Promise((r) => {
    resolve = r
  })
  return { promise, resolve }
}

describe('complete collection actions', () => {
  beforeEach(() => vi.clearAllMocks())

  it('loads every page and preserves the supplied order and duplicate media files', async () => {
    const songs = [
      { id: '12', mediaFileId: 'song-a' },
      { id: '3', mediaFileId: 'song-a' },
    ]
    getList.mockResolvedValue({ data: songs })
    const callback = vi.fn()
    const { result } = renderHook(() => useDetailTracks(source))
    await act(async () => {
      await result.current.withTracks(callback)
    })
    expect(getList).toHaveBeenCalledWith('playlistTrack', {
      filter: source.filter,
      sort: source.sort,
      pagination: { page: 1, perPage: 0 },
    })
    expect(callback).toHaveBeenCalledWith({ 12: songs[0], 3: songs[1] }, [
      '12',
      '3',
    ])
    expect(result.current.loading).toBe(false)
  })

  it('keeps the queue untouched after a failed load', async () => {
    getList.mockRejectedValue(new Error('Offline'))
    const callback = vi.fn()
    const { result } = renderHook(() => useDetailTracks(source))
    await act(async () => {
      await result.current.withTracks(callback)
    })
    expect(callback).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledWith('ra.page.error', 'warning')
    expect(result.current.loading).toBe(false)
  })

  it('ignores an older action that finishes after a newer request', async () => {
    const older = deferred()
    const newer = deferred()
    getList
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise)
    const first = vi.fn()
    const second = vi.fn()
    const { result } = renderHook(() => useDetailTracks(source))
    let firstRequest, secondRequest
    act(() => {
      firstRequest = result.current.withTracks(first)
    })
    act(() => {
      secondRequest = result.current.withTracks(second)
    })
    await act(async () => {
      newer.resolve({ data: [{ id: '2' }] })
      await secondRequest
    })
    await act(async () => {
      older.resolve({ data: [{ id: '1' }] })
      await firstRequest
    })
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledOnce()
  })

  it('ignores a response after navigation to another collection', async () => {
    const pending = deferred()
    getList.mockReturnValue(pending.promise)
    const callback = vi.fn()
    const { result, rerender } = renderHook(
      ({ current }) => useDetailTracks(current),
      { initialProps: { current: source } },
    )
    let request
    act(() => {
      request = result.current.withTracks(callback)
    })
    rerender({ current: { ...source, filter: { playlist_id: 'playlist-b' } } })
    await act(async () => {
      pending.resolve({ data: [{ id: '1' }] })
      await request
    })
    expect(callback).not.toHaveBeenCalled()
  })
})
