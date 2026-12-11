import { useEffect, useState } from 'react'
import { Card, Typography, useMediaQuery, withWidth } from '@material-ui/core'
import {
  RecordContextProvider,
  Link,
  useRecordContext,
  useTranslate,
} from 'react-admin'
import Lightbox from 'react-image-lightbox'
import config from '../config'
import 'react-image-lightbox/style.css'
import subsonic from '../subsonic'
import {
  ArtistLinkField,
  DurationField,
  formatRange,
  LoveButton,
  RatingField,
  SizeField,
  useImageLoadingState,
  useAlbumsPerPage,
} from '../common'
import { formatFullDate, intersperse } from '../utils'
import AlbumExternalLinks from './AlbumExternalLinks'
import DetailDescription from './DetailDescription'
import './details.css'

const isKnownGenre = (name) =>
  Boolean(name?.trim()) &&
  !/^(?:\[)?unknown(?: genre)?(?:\])?$/i.test(name.trim())

const GenreLinks = withWidth()(({ genres, width }) => {
  const [perPage] = useAlbumsPerPage(width)
  return (
    <>
      {intersperse(
        genres.map((genre) => (
          <Link
            key={genre.id}
            to={`/album?${new URLSearchParams({ filter: JSON.stringify({ genre_id: [genre.id] }), order: 'ASC', sort: 'name', perPage: String(perPage) })}`}
          >
            {genre.name}
          </Link>
        )),
        ', ',
      )}
    </>
  )
})

export const Details = (props) => {
  const isXsmall = useMediaQuery((theme) => theme.breakpoints.down('xs'))
  const translate = useTranslate()
  const record = useRecordContext(props)

  // Create an array of detail elements
  let details = []
  const addDetail = (obj) => {
    const id = details.length
    details.push(<span key={`detail-${record.id}-${id}`}>{obj}</span>)
  }

  // Calculate date related fields
  const yearRange = formatRange(record, 'year')
  const date = record.date ? formatFullDate(record.date) : yearRange

  const originalDate = record.originalDate
    ? formatFullDate(record.originalDate)
    : formatRange(record, 'originalYear')
  const releaseDate = record?.releaseDate && formatFullDate(record.releaseDate)

  const dateToUse = originalDate || date
  const isOriginalDate = originalDate && dateToUse !== date
  const showDate = dateToUse && dateToUse !== releaseDate

  // Get label for the main date display
  const getDateLabel = () => {
    if (isXsmall) return '♫'
    if (isOriginalDate) return translate('resources.album.fields.originalDate')
    return null
  }

  // Get label for release date display
  const getReleaseDateLabel = () => {
    if (!isXsmall) return translate('resources.album.fields.releaseDate')
    if (showDate) return '○'
    return null
  }

  // Display dates with appropriate labels
  if (showDate) {
    addDetail(<>{[getDateLabel(), dateToUse].filter(Boolean).join('  ')}</>)
  }

  if (releaseDate) {
    addDetail(
      <>{[getReleaseDateLabel(), releaseDate].filter(Boolean).join('  ')}</>,
    )
  }
  addDetail(
    <>
      {record.songCount +
        ' ' +
        translate('resources.song.name', {
          smart_count: record.songCount,
        })}
    </>,
  )
  !isXsmall && addDetail(<DurationField source={'duration'} />)
  !isXsmall && addDetail(<SizeField source="size" />)

  // Return the details rendered with separators
  return <>{intersperse(details, ' · ')}</>
}

const AlbumDetails = (props) => {
  const record = useRecordContext(props)
  const translate = useTranslate()
  const [albumInfo, setAlbumInfo] = useState()
  const {
    imageLoading,
    imageError,
    isLightboxOpen,
    handleImageLoad,
    handleImageError,
    handleOpenLightbox,
    handleCloseLightbox,
  } = useImageLoadingState(record.id)

  useEffect(() => {
    let active = true
    setAlbumInfo(undefined)
    subsonic
      .getAlbumInfo(record.id)
      .then((resp) => resp.json['subsonic-response'])
      .then((data) => {
        if (active && data.status === 'ok') setAlbumInfo(data.albumInfo)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [record.id])

  const genre = record.genre?.trim()
  const visibleGenre = isKnownGenre(genre) ? genre : ''
  const genres = (record.genres || []).filter(
    (genre) => genre.id && isKnownGenre(genre.name),
  )
  const genreDisplay = genres.length ? (
    <GenreLinks key="genres" genres={genres} />
  ) : (
    visibleGenre
  )
  const year =
    formatRange(record, 'originalYear') ||
    formatRange(record, 'year') ||
    record.year
  return (
    <RecordContextProvider value={record}>
      <Card className="music-detail music-detail-album">
        <div className="music-detail-header">
          <div className="music-detail-cover-wrap">
            <button
              type="button"
              className="music-detail-cover-button"
              onClick={handleOpenLightbox}
              disabled={imageError}
              aria-label={translate('ra.action.expand', {
                _: 'Открыть обложку',
              })}
            >
              <img
                key={record.id}
                src={subsonic.getCoverArtUrl(record, config.uiCoverArtSize)}
                alt={record.name}
                width="400"
                height="400"
                className={`music-detail-cover ${imageLoading ? 'music-detail-cover-loading' : ''}`}
                onLoad={handleImageLoad}
                onError={handleImageError}
              />
            </button>
          </div>
          <div className="music-detail-body">
            <p className="music-detail-kind">
              {translate('resources.album.name', { smart_count: 1 })}
            </p>
            <Typography component="h1">{record.name}</Typography>
            <div className="music-detail-artist">
              <ArtistLinkField record={record} />
            </div>
            <div className="music-detail-meta">
              {intersperse(
                [
                  genreDisplay,
                  year,
                  [].concat(record.tags?.albumversion || []).join(', '),
                ].filter(Boolean),
                ' · ',
              )}
            </div>
            <div className="music-detail-meta">
              {record.songCount}{' '}
              {translate('resources.song.name', {
                smart_count: record.songCount,
              })}{' '}
              · <DurationField record={record} source="duration" />
            </div>
            <div className="music-detail-actions">
              {props.actions}
              <LoveButton
                record={record}
                resource="album"
                color="primary"
                aria-label={translate('resources.album.fields.starred', {
                  _: 'Любимое',
                })}
              />
            </div>
            {config.enableStarRating && (
              <RatingField record={record} resource="album" size="small" />
            )}
          </div>
        </div>
        <DetailDescription
          key={`notes-${record.id}`}
          id={`album-notes-${record.id}`}
          html
        >
          {albumInfo?.notes || record.notes}
        </DetailDescription>
        <DetailDescription
          key={`comment-${record.id}`}
          id={`album-comment-${record.id}`}
        >
          {record.comment}
        </DetailDescription>
        {config.enableExternalServices && (
          <AlbumExternalLinks className="music-detail-external" />
        )}
        {isLightboxOpen && !imageError && (
          <Lightbox
            imagePadding={50}
            animationDuration={200}
            imageTitle={record.name}
            mainSrc={subsonic.getCoverArtUrl(record)}
            onCloseRequest={handleCloseLightbox}
          />
        )}
      </Card>
    </RecordContextProvider>
  )
}

export default AlbumDetails
