import { act, cleanup, render } from '@testing-library/react'
import SmartQueue from './SmartQueue'

const mocks = vi.hoisted(() => ({
  playback: {},
  load: vi.fn(),
  dispatch: vi.fn(),
  provider: {},
  libraries: ['library'],
}))
vi.mock('./PlaybackContext', () => ({ usePlayback: () => mocks.playback }))
vi.mock('react-admin', () => ({ useDataProvider: () => mocks.provider }))
vi.mock('react-redux', () => ({
  useDispatch: () => mocks.dispatch,
  useSelector: (selector) =>
    selector({ library: { selectedLibraries: mocks.libraries } }),
}))
vi.mock('./recommendations', () => ({
  loadRecommendations: (...args) => mocks.load(...args),
}))
const libraryCurrent = {
  uuid: 'local',
  trackId: 'local',
  song: { id: 'local' },
}
beforeEach(() => {
  vi.clearAllMocks()
  mocks.playback = {
    current: { uuid: 'audition:spotify:external', name: 'External' },
    libraryCurrent,
    currentIndex: 0,
    externalActive: true,
    smartRetry: 0,
    setSmartStatus: vi.fn(),
    state: {
      smart: true,
      repeat: 'off',
      autoPlay: false,
      queue: [libraryCurrent],
    },
    audio: Object.assign(new EventTarget(), {
      ended: true,
      paused: true,
      playNext: vi.fn(),
    }),
  }
})
afterEach(cleanup)

it('neither recommends nor advances the library during external playback', () => {
  mocks.playback.state.queue.push({
    uuid: 'next',
    song: { smartRecommendation: true },
  })
  render(<SmartQueue />)
  expect(mocks.load).not.toHaveBeenCalled()
  expect(mocks.playback.audio.playNext).not.toHaveBeenCalled()
})

it('uses the library seed after restoration and keeps an ended library track paused', async () => {
  mocks.load.mockResolvedValue([{ id: 'next', title: 'Next' }])
  const view = render(<SmartQueue />)
  mocks.playback.externalActive = false
  await act(async () => {
    view.rerender(<SmartQueue />)
  })
  expect(mocks.load).toHaveBeenCalledWith(
    expect.objectContaining({ seed: libraryCurrent.song }),
  )
  expect(mocks.dispatch).toHaveBeenCalledOnce()
  mocks.playback.state.queue.push({
    uuid: 'next',
    song: { smartRecommendation: true },
  })
  view.rerender(<SmartQueue />)
  expect(mocks.playback.audio.playNext).not.toHaveBeenCalled()
})

it('aborts an in-flight library recommendation when external playback starts', async () => {
  let finish
  mocks.load.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  mocks.playback.externalActive = false
  const view = render(<SmartQueue />)
  const signal = mocks.load.mock.calls[0][0].signal
  mocks.playback.externalActive = true
  view.rerender(<SmartQueue />)
  expect(signal.aborted).toBe(true)
  await act(async () => {
    finish([{ id: 'late', title: 'Late' }])
  })
  expect(mocks.dispatch).not.toHaveBeenCalled()
  expect(mocks.playback.audio.playNext).not.toHaveBeenCalled()
})
