import keyHandlers from './keyHandlers'

const event = () => ({ preventDefault: vi.fn(), metaKey: false })

it('routes external hotkeys to the shared source even with an empty library queue', () => {
  const audio = {
    togglePlay: vi.fn(),
    playNext: vi.fn(),
    playPrev: vi.fn(),
    volume: 0.4,
  }
  const playback = {
    externalActive: true,
    toggle: vi.fn(),
    volume: vi.fn(),
    media: { volume: 0.5 },
  }
  const handlers = keyHandlers(audio, { queue: [], current: {} }, playback)
  const pressed = event()
  handlers.TOGGLE_PLAY(pressed)
  expect(pressed.preventDefault).toHaveBeenCalledOnce()
  expect(playback.toggle).toHaveBeenCalledOnce()
  handlers.VOL_UP()
  handlers.VOL_DOWN()
  expect(playback.volume.mock.calls).toEqual([[0.6], [0.4]])
  const location = window.location.href
  for (const name of ['NEXT_SONG', 'PREV_SONG', 'CURRENT_SONG'])
    handlers[name](event())
  expect(window.location.href).toBe(location)
  expect(audio.togglePlay).not.toHaveBeenCalled()
  expect(audio.playNext).not.toHaveBeenCalled()
  expect(audio.playPrev).not.toHaveBeenCalled()
  expect(audio.volume).toBe(0.4)
})

it.each([0, 1])('clamps external keyboard volume at %s', (volume) => {
  const playback = { externalActive: true, media: { volume }, volume: vi.fn() }
  const handlers = keyHandlers(null, { queue: [], current: {} }, playback)
  handlers.VOL_DOWN()
  handlers.VOL_UP()
  expect(
    playback.volume.mock.calls
      .flat()
      .every((value) => value >= 0 && value <= 1),
  ).toBe(true)
})

it('steps library keyboard volume on the linear scale through the shared transport', () => {
  const audio = { togglePlay: vi.fn(), playNext: vi.fn(), playPrev: vi.fn() }
  const volume = vi.fn()
  const handlers = keyHandlers(audio, { queue: [], current: {} }, {
    externalActive: false,
    media: { volume: 0.6 },
    volume,
  })
  handlers.VOL_UP()
  handlers.VOL_DOWN()
  expect(volume.mock.calls).toEqual([
    [Math.min(1, 0.6 + 0.1)],
    [Math.max(0, 0.6 - 0.1)],
  ])
})

it('retains native library navigation using the resolved library current', () => {
  const audio = {
    togglePlay: vi.fn(),
    playNext: vi.fn(),
    playPrev: vi.fn(),
    volume: 0.4,
  }
  const current = { uuid: 'b', song: { albumId: 'local-album' } }
  const handlers = keyHandlers(
    audio,
    { queue: [{ uuid: 'a' }, current, { uuid: 'c' }], current },
    { externalActive: false },
  )
  handlers.PREV_SONG(event())
  handlers.NEXT_SONG(event())
  handlers.TOGGLE_PLAY(event())
  expect(audio.playPrev).toHaveBeenCalledOnce()
  expect(audio.playNext).toHaveBeenCalledOnce()
  expect(audio.togglePlay).toHaveBeenCalledOnce()
})
