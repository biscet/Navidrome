import { useCallback, useEffect, useRef, useState } from 'react'
import { useDataProvider, useNotify } from 'react-admin'

// Additional collection actions use the same complete, ordered source as playback.
export const useDetailTracks = (source) => {
  const dataProvider = useDataProvider()
  const notify = useNotify()
  const generation = useRef(0)
  const [loading, setLoading] = useState(false)
  const sourceKey = JSON.stringify(source)

  useEffect(() => {
    generation.current += 1
    setLoading(false)
    return () => {
      generation.current += 1
    }
  }, [sourceKey])

  const withTracks = useCallback(
    async (action) => {
      const request = ++generation.current
      setLoading(true)
      try {
        const query = JSON.parse(sourceKey)
        const { data: songs } = await dataProvider.getList(query.resource, {
          filter: query.filter,
          sort: query.sort,
          pagination: { page: 1, perPage: 0 },
        })
        if (request !== generation.current) return
        const ids = songs.map((song) => song.id)
        const data = Object.fromEntries(songs.map((song) => [song.id, song]))
        action(data, ids)
      } catch (error) {
        if (request === generation.current) notify('ra.page.error', 'warning')
      } finally {
        if (request === generation.current) setLoading(false)
      }
    },
    [dataProvider, notify, sourceKey],
  )

  return { withTracks, loading }
}
