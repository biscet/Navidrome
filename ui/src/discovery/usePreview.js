import { useCallback, useEffect, useRef, useState } from 'react'
import { previewBlob } from './api'

const idle = { id: null, loading: false, elapsed: 0, error: '' }

export const previewSeconds = (result) =>
  Number.isFinite(result.previewSeconds) && result.previewSeconds > 0
    ? Math.min(30, result.previewSeconds)
    : 30

export default function usePreview(mainAudio) {
  const player = useRef(null)
  const active = useRef(null)
  const [state, setState] = useState(idle)

  const stop = useCallback(() => {
    const current = active.current
    active.current = null
    if (current) {
      current.controller.abort()
      clearTimeout(current.timer)
      current.dispose?.()
      if (current.url) URL.revokeObjectURL(current.url)
    }
    if (player.current) {
      player.current.pause()
      player.current.removeAttribute('src')
      player.current.load()
    }
    setState(idle)
  }, [])

  useEffect(() => {
    player.current = new Audio()
    player.current.preload = 'none'
    return () => {
      stop()
      player.current = null
    }
  }, [stop])

  useEffect(() => {
    mainAudio?.addEventListener('play', stop)
    return () => mainAudio?.removeEventListener('play', stop)
  }, [mainAudio, stop])

  const play = useCallback(
    async (result) => {
      const same = active.current?.id === result.id
      stop()
      if (same) return
      const current = { id: result.id, controller: new AbortController() }
      const seconds = previewSeconds(result)
      active.current = current
      setState({ ...idle, id: result.id, loading: true })
      try {
        const blob = await previewBlob(
          result.previewUrl,
          current.controller.signal,
        )
        if (active.current !== current || !player.current) return
        const audio = player.current
        current.url = URL.createObjectURL(blob)
        const fail = () => {
          stop()
          setState({
            ...idle,
            error:
              'Не удалось воспроизвести превью. Откройте трек на сайте источника.',
          })
        }
        const progress = () => {
          if (audio.currentTime >= seconds) stop()
          else
            setState({
              id: result.id,
              loading: false,
              elapsed: audio.currentTime || 0,
              error: '',
            })
        }
        audio.addEventListener('timeupdate', progress)
        audio.addEventListener('ended', stop)
        audio.addEventListener('error', fail)
        current.dispose = () => {
          audio.removeEventListener('timeupdate', progress)
          audio.removeEventListener('ended', stop)
          audio.removeEventListener('error', fail)
        }
        audio.src = current.url
        mainAudio?.pause()
        await audio.play()
        if (active.current !== current) return
        setState({ ...idle, id: result.id })
        current.timer = setTimeout(stop, seconds * 1000)
      } catch (error) {
        if (active.current !== current) return
        stop()
        setState({
          ...idle,
          error:
            error.name === 'NotAllowedError'
              ? 'Браузер заблокировал воспроизведение. Нажмите превью ещё раз или откройте источник.'
              : error.message,
        })
      }
    },
    [mainAudio, stop],
  )

  return { ...state, play, stop }
}
