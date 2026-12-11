import { describe, it, expect, vi, afterEach } from 'vitest'
import MusicPlayerModule from 'navidrome-music-player/es/index.js'

vi.mock('sortablejs', () => ({
  default: class Sortable {
    static mount() {}
  },
  Swap: class Swap {},
}))

const MusicPlayer = MusicPlayerModule.default || MusicPlayerModule
afterEach(() => vi.useRealTimers())

function engine() {
  const props = {
    ...MusicPlayer.defaultProps,
    audioLists: [],
    quietUpdate: true,
    onAudioListsChange: vi.fn(),
  }
  const player = new MusicPlayer(props)
  const first = {
    uuid: 'first-occurrence',
    __PLAYER_KEY__: 'first-key',
    musicSrc: '/same-song.mp3',
    name: 'One',
  }
  const second = {
    uuid: 'second-occurrence',
    __PLAYER_KEY__: 'second-key',
    musicSrc: '/same-song.mp3',
    name: 'Two',
  }
  player.state = {
    ...player.state,
    audioLists: [first, second],
    playId: 'second-key',
    musicSrc: '/same-song.mp3',
    playMode: 'order',
  }
  player.audio = {
    paused: false,
    currentTime: 42,
    duration: 180,
    volume: 1,
    currentSrc: '/same-song.mp3',
    readyState: 4,
    networkState: 1,
    getAttribute: () => '/same-song.mp3',
    load: vi.fn(),
    pause: vi.fn(() => {
      player.audio.paused = true
    }),
    play: vi.fn(() => {
      player.audio.paused = false
      return Promise.resolve()
    }),
  }
  player.setState = (update, callback) => {
    player.state = { ...player.state, ...update }
    callback?.()
  }
  return { player, props, first, second }
}

describe('pinned player UUID patch', () => {
  it('preserves separate engine IDs for repeat occurrences with the same URL', () => {
    const { player, props, first, second } = engine()
    const result = player.getPlayInfoOfNewList({
      ...props,
      audioLists: [second, first],
    })
    expect(result.audioLists.map((track) => track.__PLAYER_KEY__)).toEqual([
      'second-key',
      'first-key',
    ])
  })
  it('reorders an active occurrence and changes repeat without resetting playback', () => {
    const { player, props, first, second } = engine()
    const reset = vi.spyOn(player, 'resetAudioStatus')
    player.changeAudioLists({ ...props, audioLists: [second, first] })
    player.updatePlayMode('orderLoop')
    expect(player.state.audioLists.map((track) => track.uuid)).toEqual([
      'second-occurrence',
      'first-occurrence',
    ])
    expect(player.state.playId).toBe('second-key')
    expect(player.audio).toMatchObject({ currentTime: 42, paused: false })
    expect(player.state.playMode).toBe('orderLoop')
    expect(reset).not.toHaveBeenCalled()
  })
  it('does not confuse removing the current occurrence with retaining another copy', () => {
    const { player, props, first } = engine()
    expect(
      player.checkCurrentPlayingAudioIsInUpdatedAudioLists({
        ...props,
        audioLists: [first],
      }),
    ).toBe(false)
  })
  it('loads a resolved restored occurrence without autoplay and resumes it explicitly', () => {
    vi.useFakeTimers()
    const { player, props, first, second } = engine()
    player.props = { ...props, autoPlay: false }
    player.state.musicSrc = ''
    player.audio.paused = true
    player.audio.currentSrc = ''
    player.audio.getAttribute = () => ''
    vi.spyOn(player, 'initLyricParser').mockImplementation(() => {})
    const restored = {
      ...player.props,
      audioLists: [first, second],
      playIndex: 1,
      autoPlayInitLoadPlayList: false,
    }
    expect(player.checkCurrentPlayingAudioIsInUpdatedAudioLists(restored)).toBe(
      false,
    )
    player.loadNewAudioLists(restored)
    expect(player.state.musicSrc).toBe('/same-song.mp3')
    expect(player.state.userPaused).toBe(true)
    player.onAudioCanPlay()
    expect(player.audio.play).not.toHaveBeenCalled()
    player.playByIndex(1)
    expect(player.audio.load).toHaveBeenCalledOnce()
    expect(player.state.playId).toBe('second-key')
    player.onAudioCanPlay()
    expect(player.audio.play).toHaveBeenCalledOnce()
    expect(player.audio.paused).toBe(false)
    vi.runOnlyPendingTimers()
  })
  it('keeps a paused seek paused through canplay until an explicit resume', () => {
    vi.useFakeTimers()
    const { player, props } = engine()
    player.props = {
      ...props,
      autoPlay: false,
      volumeFade: { fadeIn: 0, fadeOut: 0 },
    }
    player.state = {
      ...player.state,
      playing: true,
      canPlay: true,
      isInitAutoPlay: true,
      soundValue: 1,
    }
    player.onTogglePlay()
    vi.runOnlyPendingTimers()
    expect(player.audio.paused).toBe(true)
    player.audio.currentTime = 17
    player.onAudioCanPlay()
    expect(player.audio.play).not.toHaveBeenCalled()
    expect(player.audio).toMatchObject({ paused: true, currentTime: 17 })
    player.onTogglePlay()
    vi.runOnlyPendingTimers()
    expect(player.audio.play).toHaveBeenCalledOnce()
    expect(player.audio.paused).toBe(false)
  })
})

describe('temporary discovery playback', () => {
  it.each([true, false])(
    'keeps late loading and seeking paused after borrowing an already playing engine: %s',
    async (playing) => {
      vi.useFakeTimers()
      const { player, props } = engine()
      player.props = {
        ...props,
        autoPlay: true,
        volumeFade: { fadeIn: 0, fadeOut: 0 },
      }
      player.state = {
        ...player.state,
        playing,
        canPlay: true,
        isInitAutoPlay: true,
        isAudioSeeking: true,
      }
      player.audio.paused = !playing
      const audio = player.getEnhanceAudio()
      audio.pauseForAudition()
      expect(audio.pause).toHaveBeenCalledOnce()
      expect(player.state).toMatchObject({
        userPaused: true,
        playing: false,
        isAudioSeeking: false,
      })
      expect(audio).toMatchObject({ paused: true, currentTime: 42 })
      player.onAudioCanPlay()
      player.onProgressChange(17)
      player.onAudioSeeked(17)
      await vi.advanceTimersByTimeAsync(500)
      player.onAudioCanPlay()
      expect(audio.play).not.toHaveBeenCalled()
      expect(audio).toMatchObject({ paused: true, currentTime: 17 })
      audio.togglePlay()
      await vi.runOnlyPendingTimersAsync()
      expect(audio.play).toHaveBeenCalledOnce()
      expect(audio).toMatchObject({ paused: false, currentTime: 17 })
      expect(player.state.userPaused).toBe(false)
    },
  )

  it.each(['in', 'out'])(
    'cancels an active fade %s and restores the listening volume before lending the player',
    async (direction) => {
      vi.useFakeTimers()
      const { player, props } = engine()
      player.props = {
        ...props,
        autoPlay: true,
        volumeFade: { fadeIn: 200, fadeOut: 200 },
      }
      player.state = {
        ...player.state,
        playing: direction === 'out',
        canPlay: true,
        isInitAutoPlay: true,
        soundValue: 0.5,
      }
      player.audio.paused = direction === 'in'
      player.audio.volume = 0.25
      const audio = player.getEnhanceAudio()
      audio.togglePlay()
      await vi.advanceTimersByTimeAsync(52)
      expect(player.state.currentVolumeFade).toBe(direction)
      expect(vi.getTimerCount()).toBeGreaterThan(0)
      audio.play.mockClear()
      audio.pauseForAudition()
      expect(player.state).toMatchObject({
        userPaused: true,
        playing: false,
        currentVolumeFade: 'none',
        currentVolumeFadeInterval: undefined,
        updateIntervalEndVolume: undefined,
      })
      expect(vi.getTimerCount()).toBe(0)
      expect(audio.volume).toBe(0.25)
      await vi.advanceTimersByTimeAsync(1000)
      player.onAudioCanPlay()
      expect(audio.play).not.toHaveBeenCalled()
      expect(audio).toMatchObject({
        paused: true,
        volume: 0.25,
        currentTime: 42,
      })
    },
  )

  it('does not reset the listener volume when no fade was active', () => {
    const { player } = engine()
    player.audio.volume = 0.36
    player.state.soundValue = 0.8
    player.getEnhanceAudio().pauseForAudition()
    expect(player.audio.volume).toBe(0.36)
  })
})
