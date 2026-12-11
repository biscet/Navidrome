// One request generation for the whole application: a slower earlier Play
// request must never replace a newer queue, even if it came from another view.
let generation = 0

export const beginPlaybackRequest = () => ++generation
export const isCurrentPlaybackRequest = (request) => request === generation
export const cancelPlaybackRequest = (request) => {
  if (request === generation) generation += 1
}

export const loadPlaybackSource = async (provider, source, libraries = []) => {
  const filter = { ...source.filter }
  if (libraries.length) filter.library_id = [...libraries]
  const response = await provider.getList(source.resource || 'song', {
    pagination: { page: 1, perPage: 0 },
    sort: { ...(source.sort || { field: 'title', order: 'ASC' }) },
    filter,
  })
  return response.data.filter((song) => !song.missing)
}

export const sourceQueue = (songs, selectedId) => {
  // Playlist row ids can be numeric, out of order, and refer to the same song.
  // Non-numeric keys retain server ordering; records retain the original ids.
  const data = Object.fromEntries(
    songs.map((song, index) => [`source:${index}`, song]),
  )
  const index = songs.findIndex(
    (song) => String(song.id) === String(selectedId),
  )
  return {
    data,
    selectedKey:
      selectedId == null ? undefined : index < 0 ? null : `source:${index}`,
  }
}
