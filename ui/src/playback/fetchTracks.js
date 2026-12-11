// Resolves a list of stable track ids into full song objects so an inbound
// playTrack/playTracks command can drive the local player. Uses the native
// API through the shared data provider, which already applies auth, the base
// path and per-user library access restrictions.
import dataProvider from '../dataProvider'

// fetchTracks returns a { [id]: song } map for the given ids. Missing or
// inaccessible ids are simply omitted, matching filterSongs() behaviour.
export const fetchTracks = async (ids) => {
  const list = Array.isArray(ids) ? ids : [ids].filter(Boolean)
  if (!list.length) return {}
  try {
    const { data } = await dataProvider.getMany('song', { ids: [...new Set(list)] })
    if (Array.isArray(data)) {
      return Object.fromEntries(data.map((song) => [song.id, song]))
    }
    return data && typeof data === 'object' ? data : {}
  } catch {
    return {}
  }
}
