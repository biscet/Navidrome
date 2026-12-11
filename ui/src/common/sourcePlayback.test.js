import { loadPlaybackSource, sourceQueue } from './sourcePlayback'

describe('complete playback source', () => {
  it('loads all rows with the captured filters, sorting and library selection', async () => {
    const source = {
      resource: 'playlistTrack',
      sort: { field: 'album', order: 'DESC' },
      filter: { playlist_id: 'playlist-1', title: 'night' },
    }
    const provider = {
      getList: vi.fn().mockResolvedValue({
        data: [
          { id: 8, title: 'Available' },
          { id: 9, title: 'Missing', missing: true },
        ],
      }),
    }
    expect(await loadPlaybackSource(provider, source, ['library-1'])).toEqual([
      { id: 8, title: 'Available' },
    ])
    expect(provider.getList).toHaveBeenCalledWith('playlistTrack', {
      pagination: { page: 1, perPage: 0 },
      sort: { field: 'album', order: 'DESC' },
      filter: {
        playlist_id: 'playlist-1',
        title: 'night',
        library_id: ['library-1'],
      },
    })
    expect(source.filter.library_id).toBeUndefined()
  })

  it('keeps numeric playlist row order and repeated media files independently addressable', () => {
    const songs = [
      { id: 20, mediaFileId: 'same' },
      { id: 3, mediaFileId: 'other' },
      { id: 15, mediaFileId: 'same' },
    ]
    const { data, selectedKey } = sourceQueue(songs, 15)
    expect(Object.values(data)).toEqual(songs)
    expect(data[selectedKey]).toEqual(songs[2])
    expect(sourceQueue(songs, '20').selectedKey).toBe('source:0')
    expect(sourceQueue(songs, 404).selectedKey).toBeNull()
  })
})
