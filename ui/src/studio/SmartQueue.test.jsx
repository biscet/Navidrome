import { act, render, waitFor } from '@testing-library/react'
import { renderHook } from '@testing-library/react-hooks'
import { useEffect } from 'react'
import { Provider } from 'react-redux'
import { createStore } from 'redux'
import SmartQueue from './SmartQueue'
import { PlaybackProvider, usePlayback } from './PlaybackContext'
import { playerReducer } from '../reducers/playerReducer'
import {
  setSmart,
  playTracks,
  appendSmartTracks,
  currentPlaying,
} from '../actions'
import { useSourcePlayback } from '../common/useSourcePlayback'
const load = vi.hoisted(() => vi.fn())
const provider = { getList: vi.fn() }
vi.mock('react-admin', () => ({
  useDataProvider: () => provider,
  useNotify: () => vi.fn(),
}))
vi.mock('./recommendations', () => ({
  loadRecommendations: (...args) => load(...args),
}))
const current = { uuid: 'first', trackId: 'first', song: { id: 'first' } }
const manual = { uuid: 'manual', trackId: 'manual', song: { id: 'manual' } }
const initial = {
  smart: false,
  queue: [current, manual],
  current,
  repeat: 'off',
  autoPlay: false,
  savedPlayIndex: 0,
}
function AudioBridge({ instance }) {
  const { registerAudio } = usePlayback()
  useEffect(() => {
    if (instance) registerAudio(instance)
  }, [instance, registerAudio])
  return <SmartQueue />
}
function mount(player = initial, instance) {
  const store = createStore((root = { player }, action) => ({
    player: playerReducer(root.player, action),
  }))
  render(
    <Provider store={store}>
      <PlaybackProvider>
        <AudioBridge instance={instance} />
      </PlaybackProvider>
    </Provider>,
  )
  return store
}
beforeEach(() => load.mockReset())
describe('smart continuation lifecycle', () => {
  it('immediately recommends from a selected Tracks row, then reseeds on another row', async () => {
    const songs = Array.from({ length: 100 }, (_, index) => ({
      id: String(index),
      title: `Song ${index}`,
      album: 'Album',
    }))
    provider.getList.mockResolvedValue({ data: songs })
    load.mockResolvedValue([{ id: 'next', title: 'Next', album: 'Album' }])
    const store = mount({ ...initial, smart: true, queue: [], current: {} })
    const { result } = renderHook(
      () => useSourcePlayback({ resource: 'song', smartFromTrack: true }),
      {
        wrapper: ({ children }) => (
          <Provider store={store}>{children}</Provider>
        ),
      },
    )
    for (const selected of [24, 60]) {
      await act(async () => result.current(String(selected)))
      const seed = store.getState().player.queue[0]
      expect(
        store.getState().player.queue.map((track) => track.trackId),
      ).toEqual([String(selected)])
      act(() => {
        store.dispatch(currentPlaying(seed))
      })
      await waitFor(() => expect(store.getState().player.queue).toHaveLength(2))
      expect(load.mock.lastCall[0]).toMatchObject({
        seed: songs[selected],
        excludedIds: [String(selected)],
      })
      expect(store.getState().player.queue[1].song.smartRecommendation).toBe(
        true,
      )
      expect(store.getState().player.current.uuid).toBe(seed.uuid)
    }
    expect(load).toHaveBeenCalledTimes(2)
  })
  it('is off by default; enabling appends once, preserves manual queue and does not autoplay', async () => {
    load.mockResolvedValue([{ id: 'next', title: 'Next', album: 'Album' }])
    const store = mount()
    expect(load).not.toHaveBeenCalled()
    act(() => {
      store.dispatch(setSmart(true))
    })
    await waitFor(() => expect(store.getState().player.queue).toHaveLength(3))
    expect(load).toHaveBeenCalledOnce()
    expect(store.getState().player).toMatchObject({ current, autoPlay: false })
    act(() => {
      store.dispatch(setSmart(false))
    })
    expect(store.getState().player.queue).toEqual([current, manual])
  })
  it('discards a response after switching off', async () => {
    let finish
    load.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    const store = mount({ ...initial, smart: true })
    act(() => {
      store.dispatch(setSmart(false))
    })
    await act(async () => finish([{ id: 'late', title: 'Late' }]))
    expect(store.getState().player.queue).toEqual([current, manual])
  })
  it.each([true, false])(
    'continues a late recommendation only if audio ended: %s',
    async (ended) => {
      let finish
      load.mockReturnValue(
        new Promise((resolve) => {
          finish = resolve
        }),
      )
      const instance = Object.assign(new EventTarget(), {
        ended,
        paused: true,
        currentTime: ended ? 100 : 20,
        duration: 100,
        volume: 1,
        playNext: vi.fn(),
      })
      const store = mount(
        { ...initial, queue: [current], smart: true },
        instance,
      )
      await act(async () => finish([{ id: 'next', title: 'Next' }]))
      await waitFor(() => expect(store.getState().player.queue).toHaveLength(2))
      expect(instance.playNext).toHaveBeenCalledTimes(ended ? 1 : 0)
    },
  )
  it('discards a response after a new album replaces the queue', async () => {
    let finish
    load.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    const store = mount({ ...initial, smart: true })
    act(() => {
      store.dispatch(playTracks({ other: { id: 'other', title: 'Other' } }))
    })
    await act(async () => finish([{ id: 'late', title: 'Late' }]))
    expect(store.getState().player.queue.map((t) => t.trackId)).toEqual([
      'other',
    ])
  })
  it('does not request songs while repeat, radio, or a long manual queue is active', () => {
    const store = mount({ ...initial, smart: true, repeat: 'all' })
    expect(load).not.toHaveBeenCalled()
    expect(store.getState().player.queue).toEqual(initial.queue)
  })
  it('the reducer rejects stale appends even if a request finishes during cancellation', () => {
    const result = playerReducer(
      { ...initial, smart: true },
      appendSmartTracks([{ id: 'late', title: 'Late' }], 'old', 'manual'),
    )
    expect(result.queue).toEqual(initial.queue)
  })
})
