import { useEffect } from 'react'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { Provider } from 'react-redux'
import { createStore } from 'redux'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PlaybackProvider, usePlayback } from '../studio/PlaybackContext'
import MobilePlayer from '../studio/MobilePlayer'
import DeviceSelector from './DeviceSelector'
import { devicesReducer } from './reducer'
import { playerReducer } from '../reducers/playerReducer'
import { playbackClient } from './client'

// jsdom does not apply the phone breakpoint.
vi.mock('../studio/player.css', () => ({}))

const song = { uuid: 'local-id', trackId: 'song', name: 'Song' }
const devices = [
  { id: 'phone', name: 'Phone' },
  { id: 'pc', name: 'macOS · Chrome' },
]

class Socket {
  static OPEN = 1
  static instances = []
  readyState = Socket.OPEN
  frames = []
  close = vi.fn()
  constructor() {
    Socket.instances.push(this)
  }
  send(raw) {
    this.frames.push(JSON.parse(raw))
  }
  receive(frame) {
    this.onmessage({ data: JSON.stringify({ v: 1, ...frame }) })
  }
}

function Controls({ audio }) {
  const playback = usePlayback()
  useEffect(
    () => playback.registerAudio(audio),
    [audio, playback.registerAudio],
  )
  return (
    <>
      <DeviceSelector />
      <MobilePlayer
        visible={playback.remoteSelected || !!playback.current?.uuid}
      />
    </>
  )
}
async function mount(audio = null, queue = audio ? [song] : []) {
  const player = { queue, current: queue[0] || {}, repeat: 'off' }
  const store = createStore((root = {}, action) => ({
    player: playerReducer(root.player || player, action),
    playbackBridge: devicesReducer(root.playbackBridge, action),
  }))
  render(
    <Provider store={store}>
      <PlaybackProvider>
        <Controls audio={audio} />
      </PlaybackProvider>
    </Provider>,
  )
  await waitFor(() => expect(Socket.instances).toHaveLength(1))
  const socket = Socket.instances[0]
  act(() => socket.onopen())
  return { socket, store }
}

beforeEach(() => {
  localStorage.setItem('token', 'test-token')
  localStorage.setItem('userId', 'listener')
  localStorage.setItem('is-authenticated', 'true')
  Socket.instances = []
  vi.stubGlobal('WebSocket', Socket)
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      json: async () => ({ ticket: 'ticket' }),
    })),
  )
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('allows an idle phone to select the active browser from a portaled menu and send pause', async () => {
  const { socket } = await mount()
  expect(socket.frames[0].t).toBe('register')
  act(() => {
    socket.receive({ t: 'hello', deviceId: 'phone' })
    socket.receive({
      t: 'devices',
      devices,
      activeDeviceId: 'pc',
      activeDeviceOnline: true,
    })
    socket.receive({
      t: 'snapshot',
      deviceId: 'pc',
      state: {
        status: 'playing',
        track: { trackId: 'song', title: 'Song' },
        queue: [],
        duration: 180,
      },
    })
  })
  fireEvent.click(screen.getByRole('button', { name: 'Устройства' }))
  const pc = screen.getByRole('button', { name: /macOS · Chrome/ })
  fireEvent.mouseDown(pc)
  fireEvent.click(pc)
  fireEvent.click(screen.getByRole('button', { name: 'Пауза' }))
  const command = socket.frames.find((frame) => frame.t === 'cmd')
  expect(command).toMatchObject({ to: 'pc', args: { name: 'pause' } })
  act(() =>
    socket.receive({ t: 'ack', commandId: command.commandId, ok: true }),
  )
})

it('keeps a hidden playing browser connected, applies cmd to its own audio and acknowledges', async () => {
  const audio = Object.assign(new EventTarget(), {
    src: '/song',
    currentTime: 3,
    duration: 180,
    volume: 1,
    paused: false,
    togglePlay: vi.fn(function () {
      this.paused = !this.paused
      this.dispatchEvent(new Event('pause'))
    }),
  })
  const { socket } = await mount(audio)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  fireEvent(document, new Event('visibilitychange'))
  expect(socket.close).not.toHaveBeenCalled()
  await act(async () =>
    socket.receive({
      t: 'cmd',
      from: 'phone',
      to: 'pc',
      commandId: 'pause-1',
      args: { name: 'pause' },
    }),
  )
  expect(audio.paused).toBe(true)
  expect(socket.frames).toContainEqual(
    expect.objectContaining({
      t: 'ack',
      to: 'phone',
      commandId: 'pause-1',
      ok: true,
    }),
  )
  expect(socket.frames).toContainEqual(
    expect.objectContaining({
      t: 'state',
      state: expect.objectContaining({ status: 'paused' }),
    }),
  )
  fireEvent(window, new Event('pagehide'))
  expect(socket.close).toHaveBeenCalledOnce()
  fireEvent(window, new Event('pageshow'))
  await waitFor(() => expect(Socket.instances).toHaveLength(2))
})

it('retains the socket on renewal and resets device and track data on cross-tab switch and logout', async () => {
  const { socket, store } = await mount(null, [song])
  act(() => {
    socket.receive({ t: 'hello', deviceId: 'old-self' })
    socket.receive({ t: 'devices', devices })
  })
  localStorage.setItem('token', 'renewed-token')
  fireEvent(window, new StorageEvent('storage', { key: 'token' }))
  expect(socket.close).not.toHaveBeenCalled()
  expect(store.getState().player.queue).toHaveLength(1)

  localStorage.setItem('userId', 'new-listener')
  localStorage.setItem('token', 'new-listener-token')
  fireEvent(window, new StorageEvent('storage', { key: 'userId' }))
  await waitFor(() => expect(Socket.instances).toHaveLength(2))
  const next = Socket.instances[1]
  expect(socket.close).toHaveBeenCalledOnce()
  expect(store.getState().player.queue).toEqual([])
  expect(store.getState().playbackBridge.devices).toEqual([])
  act(() => next.onopen())
  expect(next.frames.map((frame) => frame.t)).toEqual(['register'])

  localStorage.clear()
  fireEvent(window, new StorageEvent('storage', { key: null }))
  expect(next.close).toHaveBeenCalledOnce()
  expect(store.getState().playbackBridge.connected).toBe(false)
  fireEvent(window, new Event('online'))
  expect(Socket.instances).toHaveLength(2)
})

it('ignores a stale account ticket that completes after a new account connects', async () => {
  let resolveFirst
  const getTicket = vi.spyOn(playbackClient, 'fetchTicket')
  getTicket.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveFirst = resolve
      }),
  )
  const first = playbackClient.connect()
  playbackClient.disconnect()
  await playbackClient.connect()
  resolveFirst('previous-account-ticket')
  await first
  expect(Socket.instances).toHaveLength(1)
  playbackClient.disconnect()
})
