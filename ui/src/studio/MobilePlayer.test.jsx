import { useEffect } from 'react'
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { Provider } from 'react-redux'
import { createStore } from 'redux'
import MobilePlayer from './MobilePlayer'
import NowPlaying from './NowPlaying'
import { PlaybackProvider, usePlayback } from './PlaybackContext'
import { playerReducer } from '../reducers/playerReducer'

vi.mock('../audioplayer/PlayerToolbar', () => ({ default: () => null }))
// Layout is verified in a browser; jsdom does not evaluate width media queries.
vi.mock('./player.css', () => ({}))
const current = {
  uuid: 'a',
  trackId: 'a',
  name: 'First track',
  singer: 'Artist',
  duration: 100,
  song: {},
}
const state = {
  current,
  repeat: 'off',
  shuffle: false,
  mode: 'order',
  queue: [
    current,
    { ...current, uuid: 'b', trackId: 'b', name: 'Second track' },
  ],
  savedPlayIndex: 0,
}
function audio() {
  return Object.assign(new EventTarget(), {
    paused: false,
    currentTime: 10,
    duration: 100,
    src: '/rest/stream?test=current-track',
    volume: 1,
    togglePlay: vi.fn(),
    playNext: vi.fn(),
    playPrev: vi.fn(),
    playByIndex: vi.fn(),
  })
}
function Bridge({ instance }) {
  const { registerAudio } = usePlayback()
  useEffect(() => registerAudio(instance), [instance, registerAudio])
  return (
    <>
      <MobilePlayer visible />
      <NowPlaying visible />
    </>
  )
}
function mount(instance, player = state) {
  const store = createStore((root = { player }, action) => ({
    player: playerReducer(root.player, action),
  }))
  return {
    ...render(
      <Provider store={store}>
        <PlaybackProvider>
          <Bridge instance={instance} />
        </PlaybackProvider>
      </Provider>,
    ),
    store,
  }
}
afterEach(cleanup)

describe('shared mobile listening experience', () => {
  it('shows the restored queue track before playback resumes', () => {
    mount(audio(), { ...state, current: {}, savedPlayIndex: 1 })
    expect(
      screen.getByRole('button', { name: 'Открыть плеер: Second track' }),
    ).toBeInTheDocument()
  })
  it('starts compact and follows actual audio pause events', () => {
    const instance = audio()
    mount(instance)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Пауза' }))
    expect(instance.togglePlay).toHaveBeenCalledOnce()
    act(() => {
      instance.paused = true
      instance.dispatchEvent(new Event('pause'))
    })
    expect(
      screen.getByRole('button', { name: 'Продолжить воспроизведение' }),
    ).toBeInTheDocument()
  })
  it('selects queue tracks through the same audio engine', () => {
    const instance = audio()
    mount(instance)
    fireEvent.click(
      screen.getByRole('button', { name: 'Открыть плеер: First track' }),
    )
    expect(screen.getByRole('dialog')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Очередь · 2' }))
    fireEvent.click(
      screen.getByRole('button', { name: 'Слушать Second track' }),
    )
    expect(instance.playByIndex).toHaveBeenCalledWith(1)
  })
  it('seeks and changes repeat without disabling shuffle', () => {
    const instance = audio()
    const { store } = mount(instance, { ...state, shuffle: true })
    fireEvent.click(
      screen.getByRole('button', { name: 'Открыть плеер: First track' }),
    )
    fireEvent.change(
      screen.getByRole('slider', { name: 'Позиция воспроизведения' }),
      { target: { value: '45' } },
    )
    expect(instance.currentTime).toBe(45)
    fireEvent.click(screen.getByRole('button', { name: 'Повтор очереди' }))
    expect(store.getState().player).toMatchObject({
      repeat: 'all',
      mode: 'orderLoop',
      shuffle: true,
    })
  })
  it('removes only a future queue occurrence without touching current audio', () => {
    const instance = audio()
    const { store } = mount(instance)
    fireEvent.click(
      screen.getByRole('button', { name: 'Открыть плеер: First track' }),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Очередь · 2' }))
    expect(
      screen.queryByRole('button', { name: 'Убрать из очереди: First track' }),
    ).not.toBeInTheDocument()
    fireEvent.click(
      screen.getByRole('button', { name: 'Убрать из очереди: Second track' }),
    )
    expect(store.getState().player.queue.map((track) => track.uuid)).toEqual([
      'a',
    ])
    expect(instance.currentTime).toBe(10)
    expect(instance.playByIndex).not.toHaveBeenCalled()
  })
  it('hides seeking and disables shuffle for radio', () => {
    mount(audio(), { ...state, current: { ...current, isRadio: true } })
    fireEvent.click(
      screen.getByRole('button', { name: 'Открыть плеер: First track' }),
    )
    expect(
      screen.queryByRole('slider', { name: 'Позиция воспроизведения' }),
    ).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Перемешать' })).toBeDisabled()
  })
  it('cleans up the shared media listeners when unmounted', () => {
    const instance = audio()
    const remove = vi.spyOn(instance, 'removeEventListener')
    mount(instance).unmount()
    expect(remove).toHaveBeenCalledWith('timeupdate', expect.any(Function))
  })
  it('shows a media error and recovers when the next source loads and plays', () => {
    const instance = audio()
    instance.src = '/rest/stream?test=unavailable-track'
    mount(instance)
    act(() => {
      instance.paused = true
      instance.dispatchEvent(new Event('error'))
    })
    expect(screen.getByText('Не удалось воспроизвести')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Следующий трек' }))
    expect(instance.playNext).toHaveBeenCalledOnce()
    act(() => {
      instance.dispatchEvent(new Event('loadstart'))
      instance.dispatchEvent(new Event('waiting'))
    })
    expect(
      screen.queryByText('Не удалось воспроизвести'),
    ).not.toBeInTheDocument()
    expect(screen.queryByText('Загрузка…')).not.toBeInTheDocument()
    expect(screen.getByText('Artist')).toBeInTheDocument()
    act(() => {
      instance.paused = false
      instance.dispatchEvent(new Event('playing'))
    })
    expect(screen.queryByText('Загрузка…')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Пауза' })).toBeInTheDocument()
    expect(screen.getByText('Artist')).toBeInTheDocument()
  })
  it('ignores an empty-source error while restoring a paused queue', () => {
    const instance = audio()
    instance.paused = true
    instance.currentSrc = ''
    instance.src = window.location.href
    instance.getAttribute = vi.fn(() => '')
    mount(instance, {
      ...state,
      current: {},
      savedPlayIndex: 1,
      autoPlay: false,
    })
    act(() => {
      instance.dispatchEvent(new Event('error'))
    })
    expect(
      screen.queryByText('Не удалось воспроизвести'),
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Открыть плеер: Second track' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Продолжить воспроизведение' }),
    ).toBeInTheDocument()
    expect(screen.getByText('Artist')).toBeInTheDocument()
    fireEvent.click(
      screen.getByRole('button', { name: 'Продолжить воспроизведение' }),
    )
    expect(instance.playByIndex).toHaveBeenCalledWith(1)
    expect(instance.togglePlay).not.toHaveBeenCalled()
  })
})
