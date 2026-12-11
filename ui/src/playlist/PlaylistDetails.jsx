import { Card, Typography } from '@material-ui/core'
import { useTranslate } from 'react-admin'
import Lightbox from 'react-image-lightbox'
import 'react-image-lightbox/style.css'
import {
  DurationField,
  ImageUploadOverlay,
  isWritable,
  useImageLoadingState,
} from '../common'
import config from '../config'
import subsonic from '../subsonic'
import DetailDescription from '../album/DetailDescription'
import '../album/details.css'

const PlaylistDetails = ({ record = {}, actions }) => {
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
    <Card className="music-detail music-detail-playlist">
      <div className="music-detail-header">
        <div className="music-detail-cover-wrap">
          <button
            type="button"
            className="music-detail-cover-button"
            onClick={handleOpenLightbox}
            disabled={imageError}
            aria-label={translate('ra.action.expand', { _: 'Открыть обложку' })}
          >
            <img
              key={record.id}
              src={subsonic.getCoverArtUrl(record, config.uiCoverArtSize, true)}
              alt={record.name || ''}
              width="400"
              height="400"
              className={`music-detail-cover ${imageLoading ? 'music-detail-cover-loading' : ''}`}
              onLoad={handleImageLoad}
              onError={handleImageError}
            />
          </button>
          {isWritable(record.ownerId) && (
            <ImageUploadOverlay
              entityType="playlist"
              entityId={record.id}
              hasUploadedImage={!!record.uploadedImage}
            />
          )}
        </div>
        <div className="music-detail-body">
          <p className="music-detail-kind">
            {translate('resources.playlist.name', { smart_count: 1 })}
          </p>
          <Typography component="h1">
            {record.name || translate('ra.page.loading')}
          </Typography>
          <div className="music-detail-artist">{record.ownerName}</div>
          <div className="music-detail-meta">
            {record.songCount || 0}{' '}
            {translate('resources.song.name', {
              smart_count: record.songCount || 0,
            })}{' '}
            · <DurationField record={record} source="duration" />
          </div>
          <div className="music-detail-actions">{actions}</div>
        </div>
      </div>
      <DetailDescription
        key={record.id}
        id={`playlist-description-${record.id}`}
      >
        {record.comment}
      </DetailDescription>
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
  )
}

export default PlaylistDetails
