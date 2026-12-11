import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react'
import { Dialog, useMediaQuery } from '@material-ui/core'
import { useDataProvider } from 'react-admin'
import { useDispatch, useSelector } from 'react-redux'
import { LuDice5, LuDisc3, LuX } from 'react-icons/lu'
import { shuffleTracks } from '../actions'
import {
  beginPlaybackRequest,
  cancelPlaybackRequest,
  isCurrentPlaybackRequest,
  loadPlaybackSource,
  sourceQueue,
} from '../common/sourcePlayback'
import subsonic from '../subsonic'
import { usePlayback } from './PlaybackContext'
import {
  createAlbumRoll,
  ROLL_DURATION,
  REVEAL_DURATION,
  DIALOG_FADE_DURATION,
  waitForRoll,
} from './albumRoll'
import './albumRoulette.css'

const RouletteContext = createContext(null)
const noLibraries = []
const idle = { phase: 'idle' }

function AlbumCover({ album }) {
  const [failed, setFailed] = useState(false)
  return failed ? (
    <LuDisc3 aria-hidden="true" />
  ) : (
    <img
      src={subsonic.getCoverArtUrl(
        { ...album, albumArtist: album.albumArtist || true },
        300,
      )}
      alt=""
      draggable={false}
      onError={() => setFailed(true)}
    />
  )
}

export function AlbumRouletteButton({ compact = false }) {
  const roulette = useContext(RouletteContext)
  return (
    <button
      className={
        compact
          ? 'studio-icon-button music-roulette-mobile-button'
          : 'studio-nav-link music-roulette-button'
      }
      onClick={roulette.start}
      disabled={roulette.busy}
      aria-label="Случайный альбом"
      title="Случайный альбом"
    >
      <LuDice5 aria-hidden="true" />
      {!compact && <span>Случайный альбом</span>}
    </button>
  )
}

export function AlbumRouletteProvider({ children }) {
  const provider = useDataProvider()
  const dispatch = useDispatch()
  const { state: player, openNowPlaying } = usePlayback()
  const libraries = useSelector(
    (root) => root.library?.selectedLibraries || noLibraries,
  )
  const libraryKey = JSON.stringify(libraries)
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
  const [roll, setRoll] = useState(idle)
  const active = useRef(null)
  const winnerArt = useRef(null)
  const exitFullscreenAfterFade = useRef(false)

  const cancel = useCallback((update = true) => {
    const run = active.current
    active.current = null
    if (run) {
      run.controller.abort()
      cancelPlaybackRequest(run.request)
      if (run.fullscreenOwned && document.fullscreenElement) {
        if (update) exitFullscreenAfterFade.current = true
        else document.exitFullscreen?.().catch(() => {})
      }
    }
    if (update)
      setRoll((previous) => ({
        ...previous,
        phase: 'closing',
        leavingSettled: ['reveal', 'starting'].includes(previous.phase),
      }))
  }, [])

  useEffect(
    () => () => {
      cancel(false)
      if (exitFullscreenAfterFade.current && document.fullscreenElement)
        document.exitFullscreen?.().catch(() => {})
    },
    [cancel],
  )
  useEffect(() => {
    if (active.current && active.current.libraryKey !== libraryKey) cancel()
  }, [libraryKey, cancel])

  const start = useCallback(async () => {
    if (active.current) return
    const run = {
      request: beginPlaybackRequest(),
      controller: new AbortController(),
      libraryKey,
      fullscreenOwned: false,
    }
    active.current = run
    exitFullscreenAfterFade.current = false
    const isCurrent = () => {
      if (active.current !== run) return false
      if (!isCurrentPlaybackRequest(run.request)) {
        cancel()
        return false
      }
      return true
    }
    setRoll({ phase: 'loading', request: run.request })
    // Request during the button gesture; a delayed request after the spin
    // loses browser user activation. The full-window dialog also works when
    // the browser does not provide the Fullscreen API.
    if (
      !document.fullscreenElement &&
      document.documentElement.requestFullscreen
    ) {
      document.documentElement
        .requestFullscreen()
        .then(() => {
          if (active.current) active.current.fullscreenOwned = true
          else document.exitFullscreen?.().catch(() => {})
        })
        .catch(() => {})
    }
    try {
      const response = await provider.getList('album', {
        pagination: { page: 1, perPage: 0 },
        sort: { field: 'name', order: 'ASC' },
        filter: libraries.length ? { library_id: [...libraries] } : {},
      })
      if (!isCurrent()) return
      const result = createAlbumRoll(response.data)
      if (!result) throw new Error('В медиатеке нет доступных альбомов')
      const duration = reducedMotion ? 1 : ROLL_DURATION
      setRoll({ ...result, request: run.request, phase: 'spinning', duration })
      const [songs] = await Promise.all([
        loadPlaybackSource(
          provider,
          {
            resource: 'song',
            filter: { album_id: result.album.id },
            sort: { field: 'album', order: 'ASC' },
          },
          libraries,
        ),
        waitForRoll(duration, run.controller.signal),
      ])
      if (!isCurrent()) return
      if (!songs.length) throw new Error('В альбоме нет доступных песен')
      setRoll((previous) => ({ ...previous, phase: 'reveal' }))
      await waitForRoll(
        reducedMotion ? 250 : REVEAL_DURATION,
        run.controller.signal,
      )
      if (!isCurrent()) return
      setRoll((previous) => ({ ...previous, phase: 'starting' }))
      dispatch(shuffleTracks(sourceQueue(songs).data))
    } catch (error) {
      if (!isCurrent() || run.controller.signal.aborted) return
      cancelPlaybackRequest(run.request)
      run.controller.abort()
      setRoll((previous) => ({
        ...previous,
        phase: 'error',
        error: [
          'В медиатеке нет доступных альбомов',
          'В альбоме нет доступных песен',
        ].includes(error.message)
          ? error.message
          : 'Не удалось загрузить альбом',
      }))
    }
  }, [provider, libraries, libraryKey, reducedMotion, dispatch, cancel])

  useEffect(() => {
    if (roll.phase !== 'starting') return
    const run = active.current
    if (!run || !isCurrentPlaybackRequest(run.request)) {
      cancel()
      return
    }
    // Wait for an occurrence in the new queue to be acknowledged by the
    // audio engine so the cover screen never flashes the previous album.
    const current = player.queue.find(
      (track) => track.uuid === player.current?.uuid,
    )
    if (!current || String(current.song?.albumId) !== String(roll.album.id))
      return
    active.current = null
    const rect = winnerArt.current?.getBoundingClientRect()
    const src = winnerArt.current?.querySelector('img')?.src
    openNowPlaying({
      panel: 'cover',
      fullscreenOwned: run.fullscreenOwned,
      artworkOrigin:
        rect && src
          ? {
              x: rect.x,
              y: rect.y,
              width: rect.width,
              height: rect.height,
              src,
              albumId: roll.album.id,
            }
          : null,
    })
    // Keep the winning reel mounted throughout its fade. Clearing it here
    // would flash the loading placeholder behind the incoming player.
    setRoll((previous) => ({ ...previous, phase: 'handoff' }))
  }, [roll, player, openNowPlaying, cancel])

  useEffect(() => {
    if (roll.phase !== 'starting') return
    const timer = setTimeout(() => {
      setRoll((previous) =>
        previous.phase === 'starting'
          ? {
              ...previous,
              phase: 'error',
              error: 'Не удалось начать воспроизведение',
            }
          : previous,
      )
    }, 15000)
    return () => clearTimeout(timer)
  }, [roll.phase])

  const settled =
    ['reveal', 'starting', 'handoff'].includes(roll.phase) ||
    roll.leavingSettled
  const exiting = ['handoff', 'closing'].includes(roll.phase)
  const afterExit = () => {
    if (exitFullscreenAfterFade.current) {
      exitFullscreenAfterFade.current = false
      if (document.fullscreenElement)
        document.exitFullscreen?.().catch(() => {})
    }
    setRoll((previous) =>
      ['handoff', 'closing'].includes(previous.phase) ? idle : previous,
    )
  }
  const retry = () => {
    cancel()
    start()
  }
  return (
    <RouletteContext.Provider value={{ start, busy: roll.phase !== 'idle' }}>
      {children}
      <Dialog
        fullScreen
        open={roll.phase !== 'idle' && !exiting}
        onClose={() => cancel()}
        disableRestoreFocus={roll.phase === 'handoff'}
        transitionDuration={reducedMotion ? 0 : DIALOG_FADE_DURATION}
        TransitionProps={{ onExited: afterExit }}
        PaperProps={{ className: 'music-album-roulette' }}
        aria-labelledby="album-roulette-title"
        onKeyDown={(event) => {
          if (event.key !== 'Escape') event.stopPropagation()
        }}
      >
        <header className="music-roulette-header">
          <span />
          <h1 id="album-roulette-title">
            <LuDice5 />
            Случайный альбом
          </h1>
          <button
            className="music-player-button"
            onClick={() => cancel()}
            aria-label="Закрыть выбор альбома"
          >
            <LuX />
          </button>
        </header>
        <div className={`music-roulette-stage ${settled ? 'is-settled' : ''}`}>
          {roll.reel ? (
            <div className="music-roulette-window">
              <div className="music-roulette-pointer" aria-hidden="true" />
              <div
                key={roll.request}
                className="music-roulette-reel"
                aria-hidden="true"
                style={{
                  '--roulette-winner': roll.winnerIndex,
                  '--roulette-duration': `${roll.duration}ms`,
                }}
              >
                {roll.reel.map((album, index) => (
                  <div
                    key={index}
                    className={`music-roulette-card ${index === roll.winnerIndex ? 'is-winner' : ''}`}
                  >
                    <div
                      className="music-roulette-art"
                      ref={index === roll.winnerIndex ? winnerArt : undefined}
                    >
                      <AlbumCover album={album} />
                    </div>
                    <strong>{album.name}</strong>
                    <span>{album.albumArtist || album.artist}</span>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="music-roulette-loading" aria-hidden="true">
              <LuDisc3 />
            </div>
          )}
          <div
            className="music-roulette-result"
            aria-live="polite"
            role="status"
          >
            {settled ? (
              <>
                <h2>{roll.album.name}</h2>
                <p>{roll.album.albumArtist || roll.album.artist}</p>
              </>
            ) : roll.phase === 'error' ? (
              <>
                <p>{roll.error}</p>
                <button onClick={retry}>Повторить</button>
              </>
            ) : (
              <p>
                {roll.phase === 'loading'
                  ? 'Загрузка альбомов…'
                  : 'Выбираем альбом…'}
              </p>
            )}
          </div>
        </div>
      </Dialog>
    </RouletteContext.Provider>
  )
}
