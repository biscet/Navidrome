import { useEffect, useRef, useState } from 'react'
import { Title, useDataProvider } from 'react-admin'
import { useDispatch, useSelector } from 'react-redux'
import {
  LuChevronDown,
  LuChevronLeft,
  LuChevronRight,
  LuLayoutGrid,
  LuList,
  LuSlidersHorizontal,
  LuDisc3,
  LuCheck,
  LuHeart,
  LuLoaderCircle,
  LuPause,
  LuPlay,
  LuSearch,
  LuThumbsDown,
  LuX,
} from 'react-icons/lu'
import { FaSpotify } from 'react-icons/fa'
import { usePlayback } from '../studio/PlaybackContext'
import { setTrack } from '../actions'
import subsonic from '../subsonic'
import { externalLink, subsonicCredentials } from './api'
import useDiscovery, { searchKey, useDiscoveryField } from './useDiscovery'
import { previewSeconds } from './usePreview'
import SpotifyConnection from './SpotifyConnection'
import LikedTracks from './LikedTracks'
import SearchSettings from './SearchSettings'
import SearchMotion from './SearchMotion'
import ReferenceFragmentEditor from './ReferenceFragmentEditor'
import useSearchTransition from './useSearchTransition'
import useReferenceLibrary from './useReferenceLibrary'
import useReferenceTransition from './useReferenceTransition'
import useResultsReveal from './useResultsReveal'
import { genreForTrack } from './trackGenre'
import { formatFragmentLabel } from './fragmentTime'
import { composeDescription, genres, soundChoices } from './choices'
import {
  availableModels,
  searchDepths,
  selectedModelError,
} from './searchOptions'
import './discovery.css'
import './fragmentMode.css'

const emptyLibraries = []
const emptySound = { mood: '', tempo: '', instrument: '', vocals: '' }
const presets = [
  {
    genre: 'techno',
    title: 'Техно',
    mood: 'dark',
    tempo: 'fast',
    instrument: 'synths',
    vocals: 'instrumental',
  },
  {
    genre: 'ambient',
    title: 'Эмбиент',
    mood: 'atmospheric',
    tempo: 'slow',
    instrument: '',
    vocals: 'instrumental',
  },
  {
    genre: 'jazz',
    title: 'Джаз',
    mood: 'warm',
    tempo: 'moderate',
    instrument: 'piano',
    vocals: '',
  },
  {
    genre: 'rock',
    title: 'Рок',
    mood: 'energetic',
    tempo: 'fast',
    instrument: 'guitar',
    vocals: '',
  },
]
const trackNoun = (count) =>
  ({ one: 'трек', few: 'трека', many: 'треков', other: 'трека' })[
    new Intl.PluralRules('ru').select(count)
  ]

function Cover({ url }) {
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [url])
  return (
    <span className="discovery-cover">
      {url && !failed ? (
        <img
          src={url}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      ) : (
        <LuDisc3 aria-hidden="true" />
      )}
    </span>
  )
}

function ReferencePicker({
  selected,
  onSelect,
  current,
  disabled,
  playing,
  onPlay,
  job,
  onCancel,
  children,
  fragment,
}) {
  const provider = useDataProvider()
  const libraries = useSelector(
    (state) => state.library?.selectedLibraries || emptyLibraries,
  )
  const {
    query,
    setQuery,
    setPage,
    songs,
    total,
    hasMore,
    displayedPage,
    loading,
    error,
    stale,
    loadedKey,
    retry,
  } = useReferenceLibrary({ provider, libraries, selected })
  const { frame, content } = useReferenceTransition({
    viewKey: selected
      ? `selected:${selected.id}`
      : `list:${loadedKey || 'pending'}`,
    page: displayedPage,
    searching: disabled,
  })
  const libraryDisabled = disabled || loading || stale

  return (
    <div className="discovery-reference" ref={frame}>
      <div className="discovery-reference-content" ref={content}>
        {!selected && (
          <div className="discovery-field-label">
            <label htmlFor="discovery-track">Трек из вашей медиатеки</label>
            {current?.id && !current.isRadio && (
              <button
                type="button"
                className="discovery-text-button"
                onClick={() => onSelect(current)}
                disabled={disabled}
              >
                Взять текущий трек
              </button>
            )}
          </div>
        )}
        {selected ? (
          <div
            className={`discovery-selected ${disabled ? 'is-searching' : ''}`}
          >
            <div className="discovery-selected-heading">
              <button
                type="button"
                className="discovery-reference-play"
                aria-label={`${playing ? 'Пауза' : 'Слушать'}: ${selected.title}`}
                title={playing ? 'Пауза' : 'Слушать'}
                aria-pressed={playing}
                onClick={onPlay}
                disabled={!!selected.missing}
              >
                <Cover url={subsonic.getCoverArtUrl(selected, 160)} />
                <span className="discovery-reference-transport">
                  {playing ? (
                    <LuPause aria-hidden="true" />
                  ) : (
                    <LuPlay aria-hidden="true" />
                  )}
                </span>
              </button>
              <div className="discovery-song-name">
                <strong>{selected.title}</strong>
                <span>
                  {selected.artist}
                  {selected.album ? ` · ${selected.album}` : ''}
                </span>
                {disabled && (job.input?.fragment || fragment) && (
                  <span>
                    {formatFragmentLabel(job.input?.fragment || fragment)}
                  </span>
                )}
              </div>
              {disabled ? (
                <button
                  type="button"
                  className="discovery-text-button discovery-cancel"
                  onClick={onCancel}
                >
                  Отменить
                </button>
              ) : (
                <button
                  type="button"
                  className="discovery-text-button"
                  aria-label="Выбрать другой трек"
                  onClick={() => onSelect(null)}
                  disabled={disabled}
                >
                  Заменить
                </button>
              )}
            </div>
            {disabled && <SearchMotion job={job} />}
          </div>
        ) : (
          <>
            <div className="discovery-track-input">
              <LuSearch aria-hidden="true" />
              <input
                id="discovery-track"
                placeholder="Название песни"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value)
                }}
                disabled={disabled}
                autoComplete="off"
              />
              {loading && (
                <LuLoaderCircle className="discovery-spin" aria-hidden="true" />
              )}
            </div>
            <div
              className={`discovery-library-body ${loading ? 'is-loading' : ''}`}
              aria-busy={loading}
            >
              {loading && (
                <span className="discovery-motion-accessible" role="status">
                  Ищем в медиатеке…
                </span>
              )}
              {loading && !songs.length && (
                <div className="discovery-local-results" aria-hidden="true">
                  {Array.from({ length: 8 }, (_, index) => (
                    <div className="discovery-library-skeleton" key={index}>
                      <span className="discovery-cover" />
                      <span className="discovery-library-skeleton-name" />
                    </div>
                  ))}
                </div>
              )}
              {error && (
                <div className="discovery-inline-error" role="alert">
                  {error}{' '}
                  <button
                    type="button"
                    className="discovery-text-button"
                    onClick={retry}
                  >
                    Повторить
                  </button>
                </div>
              )}
              {!loading && !error && !songs.length && (
                <p className="discovery-helper">
                  {query.trim()
                    ? 'Ничего не найдено. Попробуйте часть названия песни.'
                    : 'На этой странице нет доступных песен.'}
                </p>
              )}
              {!!songs.length && (
                <ul
                  className="discovery-local-results"
                  aria-label="Песни из медиатеки"
                >
                  {songs.map((song) => (
                    <li key={song.id}>
                      <button
                        type="button"
                        onClick={() => {
                          onSelect(song)
                        }}
                        disabled={libraryDisabled}
                      >
                        <Cover url={subsonic.getCoverArtUrl(song, 100)} />
                        <span className="discovery-song-name">
                          <strong>{song.title}</strong>
                          <span>
                            {song.artist}
                            {song.album ? ` · ${song.album}` : ''}
                          </span>
                        </span>
                        <SelectLabel />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div
              className="discovery-library-pages"
              aria-label="Страницы медиатеки"
            >
              <span>
                {total === null
                  ? `Страница ${displayedPage}`
                  : `Страница ${displayedPage} из ${Math.max(1, Math.ceil(total / 8))}`}
              </span>
              <div>
                <button
                  type="button"
                  className="discovery-page-button"
                  aria-label="Предыдущие песни"
                  onClick={() => setPage((value) => Math.max(1, value - 1))}
                  disabled={libraryDisabled || displayedPage === 1}
                >
                  <LuChevronLeft aria-hidden="true" />
                  Назад
                </button>
                <button
                  type="button"
                  className="discovery-page-button"
                  aria-label="Следующие песни"
                  onClick={() => setPage((value) => value + 1)}
                  disabled={libraryDisabled || !hasMore}
                >
                  Далее
                  <LuChevronRight aria-hidden="true" />
                </button>
              </div>
            </div>
          </>
        )}
        {children}
      </div>
    </div>
  )
}

function SelectLabel() {
  return <span className="discovery-select-label">Выбрать</span>
}

function SelectField({
  id,
  label,
  value,
  onChange,
  options,
  empty = 'Любой',
  disabled,
}) {
  return (
    <label
      className={`discovery-choice ${value ? 'has-value' : ''}`}
      htmlFor={id}
    >
      <span>{label}</span>
      <span className="discovery-select-wrap">
        <select
          id={id}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
        >
          {empty !== null && <option value="">{empty}</option>}
          {options.map(([option, title]) => (
            <option key={option} value={option}>
              {title}
            </option>
          ))}
        </select>
        <LuChevronDown aria-hidden="true" />
      </span>
    </label>
  )
}

function ResultRow({ result, index, preview, spotify, feedback, onFeedback }) {
  const active = preview.id === result.id
  const spotifyActive = spotify.id === result.id
  const url = externalLink(result.url)
  const licenseUrl = externalLink(result.licenseUrl)
  const spotifyUrl = externalLink(result.spotifyUrl)
  const audioMatch =
    result.matchType === 'audio' && Number.isFinite(result.score)
  const similarity = audioMatch ? result.score.toFixed(3) : null
  const seconds = previewSeconds(result)
  const spotifyUnavailable = !spotifyUrl
    ? 'Для этого трека нет ссылки Spotify.'
    : spotify.configured === false
      ? 'Воспроизведение Spotify ещё не настроено.'
      : ''
  return (
    <li
      className={`discovery-result ${active || spotifyActive ? 'is-previewing' : ''}`}
      style={{ '--result-order': Math.min(index, 9) }}
    >
      <span className="discovery-rank" aria-hidden="true">
        {index + 1}
      </span>
      <Cover url={externalLink(result.artwork)} />
      <div className="discovery-song-name discovery-result-name">
        <strong>{result.title || 'Без названия'}</strong>
        <span>{result.artist || 'Неизвестный исполнитель'}</span>
        <span className="discovery-attribution">
          {url ? (
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Открыть ${result.title || 'трек'} на ${result.source || 'сайте источника'}`}
            >
              {result.source || 'Музыкальный каталог'}
            </a>
          ) : (
            result.source || 'Музыкальный каталог'
          )}
          {(licenseUrl || result.license) && (
            <>
              <span aria-hidden="true"> · </span>
              {licenseUrl ? (
                <a href={licenseUrl} target="_blank" rel="noopener noreferrer">
                  {result.license || 'Лицензия'}
                </a>
              ) : (
                result.license
              )}
            </>
          )}
          {spotifyUrl && (
            <>
              <span aria-hidden="true"> · </span>
              <a
                href={spotifyUrl}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Открыть ${result.title || 'трек'} в Spotify`}
              >
                <FaSpotify aria-hidden="true" /> Spotify
              </a>
            </>
          )}
        </span>
        <span
          className="discovery-attribution"
          title={
            audioMatch && result.scoreType === 'hybrid'
              ? 'Сводный порядок по звучанию и характеру музыки.'
              : audioMatch
                ? 'Косинусная близость аудиоэмбеддингов; это не процент совпадения.'
                : 'Связь по данным музыкального каталога. Аудио не сравнивалось.'
          }
        >
          {audioMatch && result.scoreType === 'hybrid' ? (
            'По звучанию и характеру'
          ) : audioMatch ? (
            <>
              По звучанию · <span>{similarity}</span>
            </>
          ) : (
            'По каталогу'
          )}
        </span>
      </div>
      <button
        type="button"
        className="discovery-preview-button"
        disabled={!result.previewUrl}
        aria-label={`${active ? 'Остановить' : 'Превью'}: ${result.title || 'Без названия'}`}
        aria-pressed={active}
        title={
          result.previewUrl ? `Превью · ${seconds} с` : 'Превью недоступно'
        }
        onClick={() => (active ? preview.stop() : preview.play(result))}
      >
        {active && preview.loading ? (
          <LuLoaderCircle className="discovery-spin" aria-hidden="true" />
        ) : active ? (
          <LuPause aria-hidden="true" />
        ) : (
          <LuPlay aria-hidden="true" />
        )}
        <span>
          {active && !preview.loading
            ? `${Math.min(seconds, Math.floor(preview.elapsed))} / ${seconds} с`
            : `${seconds} с`}
        </span>
      </button>
      <button
        type="button"
        className="discovery-spotify-play"
        disabled={!!spotifyUnavailable}
        title={
          spotifyUnavailable ||
          (spotifyActive ? 'Пауза · Spotify' : 'Слушать в Spotify')
        }
        aria-label={`${spotifyActive ? 'Приостановить Spotify' : 'Слушать в Spotify'}: ${result.title || 'Без названия'}`}
        aria-pressed={spotifyActive}
        onClick={() => (spotifyActive ? spotify.stop() : spotify.play(result))}
      >
        {spotifyActive && spotify.loading ? (
          <LuLoaderCircle className="discovery-spin" aria-hidden="true" />
        ) : spotifyActive ? (
          <LuPause aria-hidden="true" />
        ) : (
          <LuPlay aria-hidden="true" />
        )}
      </button>
      <div
        className="discovery-feedback"
        role="group"
        aria-label={`Оценить ${result.title || 'трек'}`}
      >
        {[
          ['like', 'Нравится', LuHeart],
          ['dislike', 'Не подходит', LuThumbsDown],
          ['known', 'Уже знаю', LuCheck],
        ].map(([rating, label, Icon]) => (
          <button
            key={rating}
            type="button"
            title={label}
            aria-label={`${label}: ${result.title || 'Без названия'}`}
            aria-pressed={feedback.rating === rating}
            disabled={feedback.pending}
            onClick={() =>
              onFeedback(result.id, feedback.rating === rating ? null : rating)
            }
          >
            <Icon aria-hidden="true" />
          </button>
        ))}
      </div>
      {feedback.error && (
        <p className="discovery-feedback-error" role="alert">
          {feedback.error}
        </p>
      )}
    </li>
  )
}

export default function Discover() {
  const {
    current: displayedCurrent,
    libraryCurrent,
    media,
    toggle,
    state,
    playIndex,
    discoveryPreview: preview,
    spotifyPlayback: spotify,
  } = usePlayback()
  const dispatch = useDispatch()
  const discovery = useDiscovery()
  const { feedback } = discovery
  const [tab, setTab] = useDiscoveryField('tab')
  const libraries = useSelector(
    (store) => store.library?.selectedLibraries || emptyLibraries,
  )
  const current = libraryCurrent || displayedCurrent
  const stopPreview = preview.stop
  const stopSpotify = spotify.stop
  const [mode, setMode] = useDiscoveryField('mode')
  const [text, setText] = useDiscoveryField('text')
  const [model, setModel] = useDiscoveryField('model')
  const [textModel, setTextModel] = useDiscoveryField('textModel')
  const [depth, setDepth] = useDiscoveryField('depth')
  const [options, setOptions] = useDiscoveryField('options')
  const [reference, setReference] = useDiscoveryField('reference')
  const [fragmentEnabled, setFragmentEnabled] =
    useDiscoveryField('fragmentEnabled')
  const [fragment, setFragment] = useDiscoveryField('fragment')
  const [fragmentReady, setFragmentReady] = useState(false)
  const [catalogQuery, setCatalogQuery] = useDiscoveryField('catalogQuery')
  const [sound, setSound] = useDiscoveryField('sound')
  const [view, setView] = useDiscoveryField('view')
  const { status, statusError, job, busy } = discovery
  const { section: searchSection, present: searching } =
    useSearchTransition(busy)
  const serviceReady = status?.worker?.ready === true
  const referenceCurrent = current?.song?.id
    ? current.song
    : current?.trackId
      ? {
          ...current,
          id: current.trackId,
          title: current.name || current.title,
        }
      : null
  const selectedModel = mode === 'text' ? textModel : model
  const models = availableModels(status, mode)
  const modelError =
    selectedModelError(status, selectedModel, mode) ||
    (status && !models.some(([id]) => id === selectedModel)
      ? 'Выбранная модель недоступна. Выберите другой способ сравнения.'
      : '')
  const ready = serviceReady && !modelError
  const description = composeDescription(
    { genre: catalogQuery, ...sound },
    text,
  )
  const byFragment = mode === 'track' && fragmentEnabled
  const searchGenre = byFragment ? '' : catalogQuery.trim()
  const input = {
    mode,
    model: selectedModel,
    depth,
    libraryIds: libraries.map(String),
    preferences: {
      genre: searchGenre,
      ...(mode === 'text'
        ? sound
        : {
            ...emptySound,
            vocals: sound.vocals === 'instrumental' ? 'instrumental' : '',
          }),
    },
    options,
    ...(mode === 'text'
      ? { text: description }
      : {
          referenceId: reference?.id,
          ...(byFragment && fragment ? { fragment: { ...fragment } } : {}),
        }),
    ...(searchGenre ? { catalogQuery: searchGenre } : {}),
  }
  const inputKey = searchKey(input)
  const inputChanged = !!job.input && searchKey(job.input) !== inputKey
  const allResults =
    !inputChanged && Array.isArray(job.results) ? job.results : []
  const resultFeedback = (result) => ({
    rating: result.feedback || null,
    ...feedback.entries[result.id],
  })
  const dismissed = allResults.filter((result) =>
    ['dislike', 'known'].includes(resultFeedback(result).rating),
  )
  const results = allResults.filter((result) => !dismissed.includes(result))
  const previousInputKey = useRef(inputKey)
  useEffect(() => {
    if (previousInputKey.current === inputKey) return
    previousInputKey.current = inputKey
    stopPreview()
    stopSpotify()
  }, [inputKey, stopPreview, stopSpotify])
  const dismissedPreview = dismissed.some((result) => result.id === preview.id)
  const dismissedSpotify = dismissed.some((result) => result.id === spotify.id)
  useEffect(() => {
    if (dismissedPreview) stopPreview()
  }, [dismissedPreview, stopPreview])
  useEffect(() => {
    if (dismissedSpotify) stopSpotify()
  }, [dismissedSpotify, stopSpotify])
  const resultsRef = useRef(null)
  useResultsReveal({
    jobId: job.id,
    ready:
      tab === 'search' &&
      !searching &&
      job.state === 'done' &&
      !inputChanged &&
      results.length > 0,
    resultsRef,
  })
  const descriptionTooLong = description.length > 500
  const canSearch =
    ready &&
    !busy &&
    !searching &&
    (!byFragment || (fragmentReady && !!fragment)) &&
    (mode === 'text' ? !!description && !descriptionTooLong : !!reference?.id)
  const referenceGenre = genreForTrack(reference)
  const genreOptions =
    referenceGenre.value &&
    !genres.some(([value]) => value === referenceGenre.value)
      ? [...genres, [referenceGenre.value, referenceGenre.label]]
      : genres
  const selectReference = (song) => {
    setReference(song)
    setCatalogQuery(genreForTrack(song).value)
    setFragment(null)
    setFragmentReady(false)
  }
  const genreSelect = (
    <SelectField
      id="discovery-genre"
      label={byFragment ? 'Направление' : 'Жанр'}
      value={byFragment ? '' : catalogQuery}
      onChange={setCatalogQuery}
      options={genreOptions}
      empty={byFragment ? 'По фрагменту' : 'Любой'}
      disabled={busy || byFragment}
    />
  )

  const hasFilters = !!(
    catalogQuery ||
    text ||
    Object.values(sound).some(Boolean)
  )
  const resetFilters = () => {
    discovery.reset()
    setCatalogQuery('')
    setSound(emptySound)
    setText('')
  }
  const search = (request) => {
    preview.stop()
    spotify.stop()
    discovery.start(request)
  }
  const submitSearch = () =>
    search({
      ...input,
      ...(mode === 'track' ? { subsonic: subsonicCredentials() } : {}),
    })
  const cancelSearch = () => {
    preview.stop()
    spotify.stop()
    discovery.cancel()
  }
  const referenceTrackId = reference?.mediaFileId || reference?.id
  const currentTrackId =
    current?.trackId || current?.song?.mediaFileId || current?.song?.id
  const referenceIsCurrent =
    !!referenceTrackId && String(referenceTrackId) === String(currentTrackId)
  const referencePlaying =
    referenceIsCurrent && !preview.id && !spotify.id && !media.paused
  const toggleReference = () => {
    if (!reference || reference.missing) return
    preview.stop()
    spotify.stop()
    if (referenceIsCurrent) {
      toggle()
      return
    }
    const index = state.queue.findIndex(
      (track) => String(track.trackId) === String(referenceTrackId),
    )
    if (index >= 0) playIndex(index)
    else dispatch(setTrack(reference))
  }

  return (
    <main className="discovery-page">
      <Title title="Открывать" />
      <header className="studio-page-heading discovery-heading">
        <h1>Открывать</h1>
      </header>
      <div
        className="discovery-workspace-tabs"
        role="tablist"
        aria-label="Открывать"
      >
        {[
          ['search', 'Поиск'],
          ['liked', 'Понравилось'],
        ].map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="tab"
            id={`discovery-workspace-${value}`}
            aria-controls={`discovery-workspace-panel-${value}`}
            aria-selected={tab === value}
            tabIndex={tab === value ? 0 : -1}
            onClick={() => setTab(value)}
            onKeyDown={(event) => {
              if (
                !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)
              )
                return
              event.preventDefault()
              const next =
                event.key === 'Home'
                  ? 'search'
                  : event.key === 'End'
                    ? 'liked'
                    : tab === 'search'
                      ? 'liked'
                      : 'search'
              setTab(next)
              document.getElementById(`discovery-workspace-${next}`)?.focus()
            }}
          >
            {value === 'liked' ? (
              <LuHeart className="discovery-tab-heart" aria-hidden="true" />
            ) : busy ? (
              <LuLoaderCircle className="discovery-spin" aria-hidden="true" />
            ) : (
              <LuSearch aria-hidden="true" />
            )}
            {label}
          </button>
        ))}
      </div>
      <div
        id="discovery-workspace-panel-liked"
        role="tabpanel"
        aria-labelledby="discovery-workspace-liked"
        hidden={tab !== 'liked'}
        className="discovery-workspace-panel"
      >
        {tab === 'liked' && (
          <LikedTracks
            feedback={feedback}
            preview={preview}
            spotify={spotify}
            onSearch={() => setTab('search')}
          />
        )}
      </div>
      <div
        id="discovery-workspace-panel-search"
        role="tabpanel"
        aria-labelledby="discovery-workspace-search"
        hidden={tab !== 'search'}
        className="discovery-workspace-panel"
      >
        <section
          ref={searchSection}
          className={`discovery-search-section ${searching ? 'is-searching' : ''}`}
          aria-label="Поиск новой музыки"
        >
          <div
            hidden={searching}
            className="discovery-mode-tabs"
            role="tablist"
            aria-label="Способ поиска"
          >
            {[
              ['text', 'По описанию'],
              ['track', 'По треку'],
            ].map(([value, label]) => (
              <button
                type="button"
                key={value}
                role="tab"
                id={`discovery-tab-${value}`}
                aria-selected={mode === value}
                aria-controls="discovery-search-panel"
                tabIndex={mode === value ? 0 : -1}
                onKeyDown={(event) => {
                  if (
                    !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(
                      event.key,
                    )
                  )
                    return
                  event.preventDefault()
                  const next =
                    event.key === 'Home'
                      ? 'text'
                      : event.key === 'End'
                        ? 'track'
                        : mode === 'text'
                          ? 'track'
                          : 'text'
                  setMode(next)
                  document.getElementById(`discovery-tab-${next}`)?.focus()
                }}
                disabled={busy}
                onClick={() => setMode(value)}
              >
                {value === 'text' ? (
                  <LuSlidersHorizontal aria-hidden="true" />
                ) : (
                  <LuDisc3 aria-hidden="true" />
                )}
                {label}
              </button>
            ))}
          </div>
          <form
            key={mode}
            id="discovery-search-panel"
            className={`discovery-tab-panel discovery-tab-panel-${mode}`}
            role="tabpanel"
            aria-labelledby={`discovery-tab-${mode}`}
            onSubmit={(event) => {
              event.preventDefault()
              if (!canSearch) return
              submitSearch()
            }}
          >
            {mode === 'text' && searching && (
              <div className="discovery-selected is-searching">
                <div className="discovery-selected-heading">
                  <strong>Поиск музыки</strong>
                  <button
                    type="button"
                    className="discovery-text-button discovery-cancel"
                    onClick={cancelSearch}
                  >
                    Отменить
                  </button>
                </div>
                <SearchMotion job={job} />
              </div>
            )}
            {mode === 'text' ? (
              <div className="discovery-description" hidden={searching}>
                {!searching && (
                  <section
                    className="discovery-presets"
                    aria-label="Быстрый выбор звучания"
                  >
                    {presets.map(({ genre, title, ...settings }) => (
                      <button
                        type="button"
                        key={genre}
                        className={`discovery-preset discovery-preset-${genre}`}
                        aria-label={title}
                        aria-pressed={
                          catalogQuery === genre &&
                          !text &&
                          Object.entries(settings).every(
                            ([key, value]) => sound[key] === value,
                          )
                        }
                        onClick={() => {
                          setCatalogQuery(genre)
                          setSound(settings)
                          setText('')
                        }}
                      >
                        <span>{title}</span>
                      </button>
                    ))}
                  </section>
                )}
                <div className="discovery-choice-grid">
                  {genreSelect}
                  {soundChoices.map((choice) => (
                    <SelectField
                      key={choice.id}
                      id={`discovery-${choice.id}`}
                      label={choice.label}
                      empty={choice.empty}
                      options={choice.options}
                      value={sound[choice.id]}
                      disabled={busy}
                      onChange={(value) =>
                        setSound((previous) => ({
                          ...previous,
                          [choice.id]: value,
                        }))
                      }
                    />
                  ))}
                </div>
                <div className="discovery-own-description">
                  <label
                    className="discovery-optional-label"
                    htmlFor="discovery-description"
                  >
                    Описание звучания
                  </label>
                  <div className="discovery-prompt">
                    <textarea
                      id="discovery-description"
                      placeholder="Своё описание…"
                      rows={2}
                      value={text}
                      onChange={(event) => setText(event.target.value)}
                      maxLength={500}
                      disabled={busy}
                    />
                  </div>
                </div>
                {descriptionTooLong && (
                  <p className="discovery-inline-error" role="alert">
                    Сократите своё описание на {description.length - 500}{' '}
                    символов: вместе с выбранными параметрами допустимо 500.
                  </p>
                )}
              </div>
            ) : (
              <ReferencePicker
                selected={reference}
                onSelect={selectReference}
                current={referenceCurrent}
                disabled={searching}
                playing={referencePlaying}
                onPlay={toggleReference}
                job={job}
                onCancel={cancelSearch}
                fragment={byFragment ? fragment : null}
              >
                {reference && (
                  <div className="discovery-fragment-mode" hidden={searching}>
                    <div className="discovery-fragment-mode-heading">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={fragmentEnabled}
                        aria-expanded={fragmentEnabled}
                        aria-controls="discovery-fragment-panel"
                        className="discovery-fragment-toggle"
                        disabled={busy || searching || !!reference.missing}
                        onClick={() => setFragmentEnabled(!fragmentEnabled)}
                      >
                        <span
                          className="discovery-fragment-switch"
                          aria-hidden="true"
                        />
                        По фрагменту
                      </button>
                      <span className="discovery-fragment-mode-hint">
                        Направление и звучание — по выбранному отрывку
                      </span>
                    </div>
                    <div
                      id="discovery-fragment-panel"
                      className={`discovery-fragment-collapse ${fragmentEnabled ? 'is-open' : ''}`}
                      aria-hidden={!fragmentEnabled}
                      {...(!fragmentEnabled ? { inert: '' } : {})}
                    >
                      <div className="discovery-fragment-collapse-inner">
                        <ReferenceFragmentEditor
                          key={reference.id}
                          track={reference}
                          value={fragment}
                          onChange={setFragment}
                          onReadyChange={setFragmentReady}
                          disabled={busy || searching}
                          active={
                            fragmentEnabled && !searching && tab === 'search'
                          }
                        />
                      </div>
                    </div>
                  </div>
                )}
              </ReferencePicker>
            )}
            {(mode === 'track' || models.length > 1) && (
              <div className="discovery-search-options" hidden={searching}>
                {mode === 'track' && genreSelect}
                <div className="discovery-model">
                  <span className="discovery-option-label">Сравнивать</span>
                  <div
                    className="discovery-model-switch"
                    role="group"
                    aria-label="Способ сравнения"
                  >
                    {models.map(([value, label, explanation]) => (
                      <button
                        type="button"
                        key={value}
                        aria-pressed={selectedModel === value}
                        title={explanation}
                        disabled={busy}
                        onClick={() =>
                          mode === 'text'
                            ? setTextModel(value)
                            : setModel(value)
                        }
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
            {mode === 'track' && (
              <div className="discovery-track-filter" hidden={searching}>
                <button
                  type="button"
                  role="switch"
                  aria-checked={sound.vocals === 'instrumental'}
                  aria-describedby={
                    sound.vocals === 'instrumental'
                      ? 'discovery-instrumental-hint'
                      : undefined
                  }
                  className="discovery-fragment-toggle"
                  disabled={busy}
                  onClick={() =>
                    setSound((previous) => ({
                      ...previous,
                      vocals:
                        previous.vocals === 'instrumental'
                          ? ''
                          : 'instrumental',
                    }))
                  }
                >
                  <span
                    className="discovery-fragment-switch"
                    aria-hidden="true"
                  />
                  Без слов
                </button>
              </div>
            )}
            {sound.vocals === 'instrumental' && (
              <p
                id="discovery-instrumental-hint"
                className="discovery-helper"
                hidden={searching}
              >
                Проверка по превью: в полной записи может быть вокал.
              </p>
            )}
            <div className="discovery-submit-row" hidden={searching}>
              <button
                type="submit"
                className="studio-button discovery-submit"
                disabled={!canSearch}
              >
                <LuSearch aria-hidden="true" />
                Найти музыку
              </button>
              {hasFilters && (
                <button
                  type="button"
                  className="discovery-text-button discovery-reset"
                  disabled={busy}
                  onClick={resetFilters}
                >
                  <LuX aria-hidden="true" /> Сбросить
                </button>
              )}
              <div className="discovery-controls" hidden={searching}>
                <div
                  className="discovery-model-switch discovery-depth-switch"
                  role="group"
                  aria-label="Глубина поиска"
                >
                  {searchDepths.map(
                    ({
                      id,
                      label,
                      description: explanation,
                      results: limit,
                    }) => (
                      <button
                        type="button"
                        key={id}
                        aria-pressed={depth === id}
                        title={`${explanation} До ${limit} находок.`}
                        disabled={busy}
                        onClick={() => setDepth(id)}
                      >
                        {label}
                      </button>
                    ),
                  )}
                </div>
                <SearchSettings
                  options={options}
                  onChange={setOptions}
                  disabled={busy}
                />
              </div>
            </div>
          </form>
        </section>
        {(statusError || (status && !ready)) && (
          <div className="discovery-error" role="alert">
            <strong>Поиск пока недоступен</strong>
            <p>
              {statusError ||
                modelError ||
                status?.worker?.error ||
                'Сервис моделей ещё не готов. Повторите проверку чуть позже.'}
            </p>
            <button
              type="button"
              className="discovery-text-button"
              onClick={discovery.refreshStatus}
            >
              Повторить проверку
            </button>
          </div>
        )}
        {!searching && !inputChanged && job.state === 'error' && (
          <div className="discovery-error" role="alert">
            <strong>Не удалось найти музыку</strong>
            <p>{job.error || 'Повторите запрос чуть позже.'}</p>
            <button
              type="button"
              className="discovery-text-button"
              onClick={submitSearch}
              disabled={!canSearch}
            >
              Повторить поиск
            </button>
          </div>
        )}
        {!searching && job.state === 'cancelled' && (
          <p className="discovery-helper" role="status">
            Поиск отменён.
          </p>
        )}
        {(spotify.error || preview.error) && (
          <p className="discovery-inline-error" role="alert">
            {spotify.error || preview.error}
          </p>
        )}
        {!searching && !!dismissed.length && (
          <div className="discovery-dismissed" aria-label="Скрытые находки">
            {dismissed.map((result) => {
              const entry = resultFeedback(result)
              return (
                <div key={result.id} className="discovery-feedback-notice">
                  <span role="status">
                    {result.title}:{' '}
                    {entry.rating === 'known' ? 'уже знаете' : 'не подходит'}
                  </span>
                  <button
                    type="button"
                    className="discovery-text-button"
                    disabled={entry.pending}
                    aria-label={`Отменить оценку: ${result.title}`}
                    onClick={() => feedback.submit(result.id, null, job.id)}
                  >
                    Отменить
                  </button>
                  {entry.error && <span role="alert">{entry.error}</span>}
                </div>
              )
            })}
          </div>
        )}
        {!searching && !!results.length && (
          <section
            ref={resultsRef}
            className="discovery-results"
            aria-label="Найденные треки"
          >
            <div className="discovery-results-heading">
              <div>
                <h2>
                  {results.every((result) => result.matchType === 'audio')
                    ? 'Близко по звучанию'
                    : 'Найденная музыка'}
                </h2>
                <p>
                  {results.length} {trackNoun(results.length)}
                  {Number.isFinite(job.stats?.analyzedCount) &&
                    ` · сравнено ${job.stats.analyzedCount}`}
                  {!!job.stats?.failedCount &&
                    ` · ${job.stats.failedCount} не удалось сравнить`}
                </p>
              </div>
              <div className="discovery-result-actions">
                <SpotifyConnection spotify={spotify} />
                <div
                  className="discovery-view-switch"
                  role="group"
                  aria-label="Вид результатов"
                >
                  <button
                    type="button"
                    aria-label="Обложки"
                    title="Обложки"
                    aria-pressed={view === 'grid'}
                    onClick={() => setView('grid')}
                  >
                    <LuLayoutGrid aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label="Список"
                    title="Список"
                    aria-pressed={view === 'list'}
                    onClick={() => setView('list')}
                  >
                    <LuList aria-hidden="true" />
                  </button>
                </div>
              </div>
            </div>
            <ol className={`discovery-result-${view}`}>
              {results.map((result, index) => (
                <ResultRow
                  key={result.id}
                  result={result}
                  index={index}
                  preview={preview}
                  spotify={spotify}
                  feedback={resultFeedback(result)}
                  onFeedback={(trackId, rating) =>
                    feedback.submit(trackId, rating, job.id)
                  }
                />
              ))}
            </ol>
          </section>
        )}
        {!searching &&
          !inputChanged &&
          job.state === 'done' &&
          !allResults.length && (
            <section className="discovery-empty" role="status">
              <LuDisc3 aria-hidden="true" />
              <h2>В этой выборке ничего не нашлось</h2>
              <p>Попробуйте другой жанр каталога или более широкое описание.</p>
            </section>
          )}
      </div>
    </main>
  )
}
