import { act, renderHook } from '@testing-library/react-hooks'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { usePlaylistReorder } from './usePlaylistReorder'

const { update, notify, provider } = vi.hoisted(() => {
  const update = vi.fn()
  return { update, notify: vi.fn(), provider: { update } }
})

vi.mock('react-admin', () => ({
  useDataProvider: () => provider,
  useNotify: () => notify,
}))

const rows = {
  1: { id: '1', mediaFileId: 'a' },
  2: { id: '2', mediaFileId: 'b' },
}
const movedRows = {
  1: { id: '1', mediaFileId: 'b' },
  2: { id: '2', mediaFileId: 'a' },
}
const setup = (overrides = {}) => {
  const props = {
    playlistId: 'playlist-a',
    readOnly: false,
    data: rows,
    loading: false,
    error: null,
    refetch: vi.fn(),
    onUnselectItems: vi.fn(),
    ...overrides,
  }
  const hook = renderHook((current) => usePlaylistReorder(current), {
    initialProps: props,
  })
  return { ...hook, props }
}

describe('playlist positional reorder protection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    update.mockResolvedValue({ data: { id: '1' } })
  })

  it('clears positional selection before changing any IDs', async () => {
    const { result, props } = setup()
    props.onUnselectItems.mockClear()
    update.mockImplementation(async () => {
      expect(props.onUnselectItems).toHaveBeenCalledOnce()
      return { data: { id: '1' } }
    })
    await act(async () => {
      await result.current.reorder('1', 2)
    })
    expect(update).toHaveBeenCalledWith('playlistTrack', {
      id: '1',
      data: { insert_before: '2' },
      filter: { playlist_id: 'playlist-a' },
    })
  })

  it('rejects a second move until the refreshed rows have arrived', async () => {
    const { result, props, rerender } = setup()
    await act(async () => {
      await result.current.reorder('1', 2)
    })
    expect(props.refetch).toHaveBeenCalledOnce()
    expect(result.current.pending).toBe(true)
    await act(async () => {
      await result.current.reorder('1', 2)
    })
    expect(update).toHaveBeenCalledTimes(1)
    rerender({ ...props, loading: true })
    expect(result.current.pending).toBe(true)
    rerender({ ...props, data: movedRows, loading: false })
    expect(result.current.pending).toBe(false)
    await act(async () => {
      await result.current.reorder('2', 1)
    })
    expect(update).toHaveBeenCalledTimes(2)
  })

  it('blocks duplicate clicks synchronously while the update is pending', async () => {
    let finish
    update.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    const { result } = setup()
    let first
    act(() => {
      first = result.current.reorder('1', 2)
      result.current.reorder('1', 2)
    })
    expect(update).toHaveBeenCalledOnce()
    await act(async () => {
      finish({ data: { id: '1' } })
      await first
    })
  })

  it('keeps stale IDs locked after refresh failure and permits a retry', async () => {
    const { result, props, rerender } = setup()
    await act(async () => {
      await result.current.reorder('1', 2)
    })
    rerender({ ...props, loading: true })
    rerender({ ...props, error: new Error('Offline') })
    expect(result.current.refreshFailed).toBe(true)
    expect(result.current.pending).toBe(true)
    act(() => result.current.retryRefresh())
    expect(props.refetch).toHaveBeenCalledTimes(2)
    rerender({ ...props, loading: true })
    rerender({ ...props, data: movedRows })
    expect(result.current.pending).toBe(false)
  })

  it('does not mutate readonly or smart playlists', async () => {
    const { result } = setup({ readOnly: true })
    await act(async () => {
      await result.current.reorder('1', 2)
    })
    expect(update).not.toHaveBeenCalled()
  })

  it.each([
    { field: 'title', order: 'ASC' },
    { field: 'artist', order: 'DESC' },
    { field: 'id', order: 'DESC' },
  ])(
    'blocks positional reordering under a non-native sort: %j',
    async (currentSort) => {
      const { result, props, rerender } = setup({ currentSort })
      expect(result.current.nativeOrder).toBe(false)
      await act(async () => {
        await result.current.reorder('1', 2)
      })
      expect(update).not.toHaveBeenCalled()
      rerender({ ...props, currentSort: { field: 'id', order: 'ASC' } })
      expect(result.current.nativeOrder).toBe(true)
      await act(async () => {
        await result.current.reorder('1', 2)
      })
      expect(update).toHaveBeenCalledOnce()
    },
  )

  it('does not refresh another playlist after navigation while an update is pending', async () => {
    let finish
    update.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    const { result, props, rerender } = setup()
    let request
    act(() => {
      request = result.current.reorder('1', 2)
    })
    rerender({ ...props, playlistId: 'playlist-b' })
    await act(async () => {
      finish({ data: { id: '1' } })
      await request
    })
    expect(props.refetch).not.toHaveBeenCalled()
    expect(result.current.pending).toBe(false)
    expect(props.onUnselectItems).toHaveBeenCalledTimes(3)
  })

  it('recovers from an update failure without claiming fresh rows were fetched', async () => {
    update.mockRejectedValue(new Error('Forbidden'))
    const { result, props } = setup()
    await act(async () => {
      await result.current.reorder('1', 2)
    })
    expect(props.refetch).not.toHaveBeenCalled()
    expect(result.current.pending).toBe(false)
    expect(notify).toHaveBeenCalledWith('ra.page.error', 'warning')
  })
})
