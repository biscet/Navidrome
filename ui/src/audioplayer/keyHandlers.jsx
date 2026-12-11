const keyHandlers = (audioInstance, playerState, playback) => {
  if (playback?.externalActive) {
    const ignore = (event) => {
      if (!event?.metaKey) event?.preventDefault?.()
    }
    return {
      TOGGLE_PLAY: (event) => {
        event.preventDefault()
        playback.toggle()
      },
      VOL_UP: () => playback.volume(Math.min(1, playback.media.volume + 0.1)),
      VOL_DOWN: () => playback.volume(Math.max(0, playback.media.volume - 0.1)),
      PREV_SONG: ignore,
      NEXT_SONG: ignore,
      CURRENT_SONG: ignore,
    }
  }
  const nextSong = () => {
    const idx = playerState.queue.findIndex(
      (item) => item.uuid === playerState.current.uuid,
    )
    return idx !== null ? playerState.queue[idx + 1] : null
  }

  const prevSong = () => {
    const idx = playerState.queue.findIndex(
      (item) => item.uuid === playerState.current.uuid,
    )
    return idx !== null ? playerState.queue[idx - 1] : null
  }

  return {
    TOGGLE_PLAY: (e) => {
      e.preventDefault()
      audioInstance && audioInstance.togglePlay()
    },
    VOL_UP: () =>
      playback.volume(
        Math.min(1, (playback.media?.volume ?? 0.5) + 0.1),
      ),
    VOL_DOWN: () =>
      playback.volume(Math.max(0, (playback.media?.volume ?? 0.5) - 0.1)),
    PREV_SONG: (e) => {
      if (!e.metaKey && prevSong()) audioInstance && audioInstance.playPrev()
    },
    CURRENT_SONG: () => {
      window.location.href = `#/album/${playerState.current?.song.albumId}/show`
    },
    NEXT_SONG: (e) => {
      if (!e.metaKey && nextSong()) audioInstance && audioInstance.playNext()
    },
  }
}

export default keyHandlers
