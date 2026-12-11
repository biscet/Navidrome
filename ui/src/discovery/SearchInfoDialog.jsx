import { useEffect, useState } from 'react'
import Dialog from '@material-ui/core/Dialog'
import Grow from '@material-ui/core/Grow'
import useMediaQuery from '@material-ui/core/useMediaQuery'
import { LuDisc3, LuSearch, LuX } from 'react-icons/lu'
import subsonic from '../subsonic'
import { externalLink } from './api'
import { composeDescription, genres, soundChoices } from './choices'
import { formatFragmentLabel } from './fragmentTime'
import { availableModels, searchDepths } from './searchOptions'
import './SearchInfoDialog.css'

// Include optional models even when they are no longer available to search.
const modelLabels = availableModels({
  worker: { models: { 'music-clap': {}, muq: {} } },
})
const diversityLabels = [
  ['close', 'Ближе к запросу'],
  ['balanced', 'Баланс'],
  ['explore', 'Больше открытий'],
]
const choiceLabel = (choices, value, fallback = 'Не сохранено') =>
  choices.find(([id]) => id === value)?.[1] || fallback

function Cover({ url }) {
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [url])
  return (
    <span className="discovery-info-cover">
      {url && !failed ? (
        <img
          src={url}
          alt=""
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      ) : (
        <LuDisc3 aria-hidden="true" />
      )}
    </span>
  )
}

function Detail({ label, children }) {
  return (
    <div className="discovery-info-detail">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  )
}

function SearchDetails({ discovery }) {
  const input = discovery.input || {}
  const { preferences, options, text, catalogQuery } = input
  const generatedDescription = composeDescription(preferences || {}, '')
  const savedText = typeof text === 'string' ? text.trim() : ''
  const description =
    savedText === generatedDescription
      ? ''
      : generatedDescription &&
          savedText.startsWith(`${generatedDescription}, `)
        ? savedText.slice(generatedDescription.length + 2)
        : savedText
  const foundAt = discovery.foundAt ? new Date(discovery.foundAt) : null
  const validDate = foundAt && !Number.isNaN(foundAt.getTime())
  const filters = [
    { id: 'genre', label: 'Жанр', empty: 'Любой', options: genres },
    ...soundChoices,
  ]
  return (
    <>
      <dl className="discovery-info-details">
        {validDate && (
          <Detail label="Найден">
            <time dateTime={foundAt.toISOString()}>
              {foundAt.toLocaleString('ru-RU', {
                day: 'numeric',
                month: 'long',
                year: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
              })}
            </time>
          </Detail>
        )}
        <Detail label="Сравнение">
          {choiceLabel(modelLabels, input.model)}
        </Detail>
        <Detail label="Глубина поиска">
          {searchDepths.find(({ id }) => id === input.depth)?.label ||
            'Не сохранено'}
        </Detail>
        {options?.diversity && (
          <Detail label="Разнообразие">
            {choiceLabel(diversityLabels, options.diversity)}
          </Detail>
        )}
      </dl>
      {preferences && (
        <dl className="discovery-info-details discovery-info-filters">
          {filters.map(({ id, label, empty, options: choices }) => (
            <Detail key={id} label={label}>
              {Object.hasOwn(preferences, id)
                ? preferences[id]
                  ? choiceLabel(
                      choices,
                      preferences[id],
                      id === 'genre' && typeof preferences[id] === 'string'
                        ? preferences[id]
                        : 'Не сохранено',
                    )
                  : empty
                : 'Не сохранено'}
            </Detail>
          ))}
        </dl>
      )}
      {(typeof options?.excludeKnown === 'boolean' ||
        typeof options?.excludeSeen === 'boolean') && (
        <dl className="discovery-info-details discovery-info-exclusions">
          {typeof options.excludeKnown === 'boolean' && (
            <Detail label="Треки из медиатеки">
              {options.excludeKnown ? 'Скрыты' : 'Включены'}
            </Detail>
          )}
          {typeof options.excludeSeen === 'boolean' && (
            <Detail label="Уже показанные">
              {options.excludeSeen ? 'Скрыты' : 'Включены'}
            </Detail>
          )}
        </dl>
      )}
      {description && (
        <dl className="discovery-info-query">
          <Detail label="Описание">{description}</Detail>
        </dl>
      )}
      {typeof catalogQuery === 'string' &&
        catalogQuery.trim() &&
        catalogQuery.trim() !== preferences?.genre && (
          <dl className="discovery-info-query">
            <Detail label="Поиск в каталоге">{catalogQuery}</Detail>
          </dl>
        )}
    </>
  )
}

export default function SearchInfoDialog({ track, onClose }) {
  const [retainedTrack, setRetainedTrack] = useState(track)
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
  useEffect(() => {
    if (track) setRetainedTrack(track)
  }, [track])
  // Keep the selected song visible until the closing transition finishes.
  const selected = track || retainedTrack
  const discovery = selected?.discovery
  const reference = discovery?.reference
  const byTrack = discovery?.input?.mode === 'track'
  const byText = discovery?.input?.mode === 'text'
  const fragmentLabel = byTrack
    ? formatFragmentLabel(discovery?.input?.fragment)
    : null

  return (
    <Dialog
      open={Boolean(track)}
      onClose={onClose}
      aria-labelledby="discovery-info-title"
      fullWidth
      maxWidth="sm"
      className="discovery-info-dialog"
      PaperProps={{ className: 'discovery-info-paper' }}
      TransitionComponent={Grow}
      transitionDuration={reducedMotion ? 0 : { enter: 220, exit: 160 }}
      TransitionProps={{
        onExited: () => {
          if (!track) setRetainedTrack(null)
        },
      }}
    >
      <header className="discovery-info-header">
        <h2 id="discovery-info-title">О поиске</h2>
        <button
          type="button"
          onClick={onClose}
          className="discovery-info-close"
          aria-label="Закрыть"
          title="Закрыть"
        >
          <LuX aria-hidden="true" />
        </button>
      </header>
      {selected && (
        <div className="discovery-info-body">
          <div className="discovery-info-track">
            <Cover url={externalLink(selected.artwork)} />
            <div>
              <h3>{selected.title}</h3>
              <p>{selected.artist}</p>
              {selected.album && <p>{selected.album}</p>}
            </div>
          </div>
          {discovery ? (
            <>
              {(byTrack || byText) && (
                <div className="discovery-info-origin">
                  {byTrack && reference ? (
                    <Cover url={subsonic.getCoverArtUrl(reference, 100)} />
                  ) : (
                    <span className="discovery-info-origin-icon">
                      <LuSearch aria-hidden="true" />
                    </span>
                  )}
                  <div>
                    <span className="discovery-info-origin-label">
                      {byTrack ? 'По треку' : 'По описанию'}
                    </span>
                    {byTrack && reference ? (
                      <>
                        <strong>{reference.title}</strong>
                        <p>{reference.artist}</p>
                      </>
                    ) : byTrack ? (
                      <p>Исходный трек не сохранился.</p>
                    ) : null}
                    {fragmentLabel && <p>{fragmentLabel}</p>}
                  </div>
                </div>
              )}
              <SearchDetails discovery={discovery} />
            </>
          ) : (
            <p className="discovery-info-empty">
              Параметры этого поиска не сохранились.
            </p>
          )}
        </div>
      )}
    </Dialog>
  )
}
