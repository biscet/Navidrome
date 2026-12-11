import { useCallback, useEffect, useRef, useState } from 'react'
import { useDataProvider, useNotify } from 'react-admin'

// Playlist track IDs are positions, so mutations must wait for a fresh row map.
export const usePlaylistReorder = ({
  playlistId,
  readOnly,
  currentSort,
  data,
  loading,
  error,
  refetch,
  onUnselectItems,
}) => {
  const nativeOrder =
    !currentSort || (currentSort.field === 'id' && currentSort.order === 'ASC')
  const provider = useDataProvider()
  const notify = useNotify()
  const [phase, setPhase] = useState('idle')
  const phaseRef = useRef('idle')
  const generation = useRef(0)
  const refreshStarted = useRef(false)
  const refreshData = useRef(data)
  const currentData = useRef(data)
  currentData.current = data

  const transition = useCallback((next) => {
    phaseRef.current = next
    setPhase(next)
  }, [])

  useEffect(() => {
    generation.current += 1
    transition('idle')
    onUnselectItems()
    return () => {
      generation.current += 1
    }
  }, [playlistId, onUnselectItems, transition])

  const refresh = useCallback(() => {
    refreshStarted.current = false
    refreshData.current = currentData.current
    transition('refreshing')
    refetch()
  }, [refetch, transition])

  useEffect(() => {
    if (phase !== 'refreshing') return
    if (loading) {
      refreshStarted.current = true
    } else if (refreshStarted.current || data !== refreshData.current) {
      // A failed refresh must leave positional controls locked until retry succeeds.
      transition(error ? 'refresh-error' : 'idle')
    }
  }, [data, error, loading, phase, transition])

  const reorder = useCallback(
    async (id, newPosition) => {
      if (
        readOnly ||
        !nativeOrder ||
        loading ||
        error ||
        phaseRef.current !== 'idle' ||
        String(id) === String(newPosition)
      )
        return
      const request = ++generation.current
      transition('updating')
      onUnselectItems()
      try {
        await provider.update('playlistTrack', {
          id,
          data: { insert_before: String(newPosition) },
          filter: { playlist_id: playlistId },
        })
        if (request === generation.current) refresh()
      } catch (failure) {
        if (request === generation.current) {
          transition('idle')
          notify('ra.page.error', 'warning')
        }
      }
    },
    [
      error,
      loading,
      notify,
      nativeOrder,
      onUnselectItems,
      playlistId,
      provider,
      readOnly,
      refresh,
      transition,
    ],
  )

  return {
    reorder,
    nativeOrder,
    retryRefresh: refresh,
    refreshFailed: phase === 'refresh-error' || Boolean(error && !loading),
    pending: phase !== 'idle' || Boolean(loading || error),
  }
}
