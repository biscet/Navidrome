import { Card, Typography } from '@material-ui/core'
import { useTranslate } from 'react-admin'
import ArtistExternalLinks from './ArtistExternalLink'
import config from '../config'
import {
  LoveButton,
  RatingField,
  ImageUploadOverlay,
  useImageLoadingState,
} from '../common'
import Lightbox from 'react-image-lightbox'
import ExpandInfoDialog from '../dialogs/ExpandInfoDialog'
import AlbumInfo from '../album/AlbumInfo'
import subsonic from '../subsonic'
import DetailDescription from '../album/DetailDescription'
import '../album/details.css'

const DesktopArtistDetails = ({ artistInfo, record, biography, actions }) => {
  const translate = useTranslate()
  const {
    imageLoading,
    imageError,
    isLightboxOpen,
    handleImageLoad,
    handleImageError,
    handleOpenLightbox,
    handleCloseLightbox,
  } = useImageLoadingState(record.id)
  return (
    <>
      <Card className="music-detail music-detail-artist-page">
        <div className="music-detail-header">
          <div className="music-detail-cover-wrap">
            <button
              type="button"
              className="music-detail-cover-button"
              disabled={imageError}
              aria-label={translate('ra.action.expand', {
                _: 'Открыть изображение',
              })}
              onClick={handleOpenLightbox}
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
            <ImageUploadOverlay
              entityType="artist"
              entityId={record.id}
              hasUploadedImage={!!record.uploadedImage}
            />
          </div>
          <div className="music-detail-body">
            <p className="music-detail-kind">
              {translate('resources.artist.name', { smart_count: 1 })}
            </p>
            <Typography component="h1">{record.name}</Typography>
            <div className="music-detail-meta">
              {record.albumCount || 0}{' '}
              {translate('resources.album.name', {
                smart_count: record.albumCount || 0,
              })}{' '}
              · {record.songCount || 0}{' '}
              {translate('resources.song.name', {
                smart_count: record.songCount || 0,
              })}
            </div>
            <div className="music-detail-actions">
              {actions}
              <LoveButton
                record={record}
                resource="artist"
                color="primary"
                aria-label={translate('resources.artist.fields.starred', {
                  _: 'Любимое',
                })}
              />
            </div>
            {config.enableStarRating && (
              <RatingField record={record} resource="artist" size="small" />
            )}
          </div>
        </div>
        <DetailDescription
          key={record.id}
          id={`artist-biography-${record.id}`}
          html
        >
          {biography}
        </DetailDescription>
        {config.enableExternalServices && (
          <div className="music-detail-external">
            <ArtistExternalLinks artistInfo={artistInfo} record={record} />
          </div>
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
      <ExpandInfoDialog content={<AlbumInfo />} />
    </>
  )
}

export default DesktopArtistDetails
