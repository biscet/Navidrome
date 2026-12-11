import { useCallback, useEffect, useRef } from 'react'
import { useDataProvider, useNotify } from 'react-admin'
import { useDispatch, useSelector } from 'react-redux'
import { playTracks, shuffleTracks } from '../actions'
import {
  beginPlaybackRequest,
  cancelPlaybackRequest,
  isCurrentPlaybackRequest,
  loadPlaybackSource,
  sourceQueue,
} from './sourcePlayback'

const noLibraries = []

/** Plays an ordered source, or seeds smart continuation from a Tracks row. */
export const useSourcePlayback = (source) => {
  const provider = useDataProvider()
  const notify = useNotify()
  const dispatch = useDispatch()
  const libraries = useSelector(
    (state) => state.library?.selectedLibraries || noLibraries,
  )
  const smart = useSelector((state) => !!state.player?.smart)
  const smartRef = useRef(smart)
  smartRef.current = smart
  const requestRef = useRef(null)
  const sourceKey = JSON.stringify({ source, libraries })

  useEffect(() => () => cancelPlaybackRequest(requestRef.current), [sourceKey])

  return useCallback(
    async (selectedId, options = {}) => {
      const snapshot = JSON.parse(sourceKey)
      const request = beginPlaybackRequest()
      requestRef.current = request
      try {
        let songs = await loadPlaybackSource(
          provider,
          {
            ...snapshot.source,
            filter: { ...snapshot.source?.filter, ...options.filter },
          },
          snapshot.libraries,
        )
        if (!isCurrentPlaybackRequest(request)) return false
        if (options.predicate) songs = songs.filter(options.predicate)
        // The Tracks tab starts a new smart queue from the chosen song. A
        // library-sized manual queue would postpone recommendations to its end.
        if (
          snapshot.source.smartFromTrack &&
          smartRef.current &&
          selectedId != null &&
          !options.shuffle
        ) {
          songs = songs.filter((song) => String(song.id) === String(selectedId))
        }
        const { data, selectedKey } = sourceQueue(songs, selectedId)
        if (!songs.length || selectedKey === null) {
          notify('Файл этого трека недоступен', 'warning')
          return false
        }
        dispatch(
          options.shuffle
            ? shuffleTracks(data)
            : playTracks(data, null, selectedKey),
        )
        return true
      } catch (error) {
        if (isCurrentPlaybackRequest(request)) {
          notify(
            'Не удалось загрузить песни. Проверьте соединение и повторите.',
            'warning',
          )
        }
        return false
      }
    },
    [dispatch, notify, provider, sourceKey],
  )
}
