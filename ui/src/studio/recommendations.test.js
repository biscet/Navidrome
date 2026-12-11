import { rankRecommendations, loadRecommendations } from './recommendations'
const seed = {
  id: 'seed',
  artist: 'Artist A',
  genre: 'Electronic',
  bpm: 120,
  year: 2020,
}
const songs = [
  seed,
  { id: 'same', artist: 'Artist A', genre: 'Electronic', album: 'One' },
  { id: 'related', artist: 'Artist B', genre: 'Electronic', bpm: 121 },
  { id: 'different', artist: 'Other', genre: 'Metal', year: 2020, rating: 5 },
  { id: 'external', artist: 'Artist C', genre: '' },
  { id: 'missing', artist: 'Artist A', missing: true },
]
describe('recommendation engine', () => {
  it('combines server similarity and local tags without recommending missing, queued or unrelated songs', () => {
    const result = rankRecommendations({
      songs,
      seed,
      excludedIds: ['same'],
      similarIds: ['external'],
    })
    expect(result.map((s) => s.id)).toEqual(['external', 'related'])
  })
  it('avoids filling a mix with one artist or duplicate recording', () => {
    const result = rankRecommendations({
      songs: [
        ...songs,
        songs[1],
        { id: 'same2', artist: 'Artist A', genre: 'Electronic', album: 'One' },
      ],
      seed,
    })
    expect(result.map((s) => s.id)).toEqual(['related', 'same'])
  })
  it('does not turn album-heavy server matches into an album queue', () => {
    const start = { ...seed, albumId: 'seed-album' }
    const album = Array.from({ length: 15 }, (_, index) => ({
      ...start,
      id: `album-${index}`,
    }))
    const artist = Array.from({ length: 12 }, (_, index) => ({
      ...seed,
      id: `artist-${index}`,
      albumId: `other-album-${index}`,
    }))
    const related = Array.from({ length: 12 }, (_, index) => ({
      id: `related-${index}`,
      artistId: `related-artist-${index}`,
      albumId: `related-album-${index}`,
      genre: seed.genre,
    }))
    const result = rankRecommendations({
      songs: [start, ...album, ...artist, ...related],
      seed: start,
      similarIds: [...album, ...artist].map((song) => song.id),
    })
    expect(result).toHaveLength(10)
    expect(result.every((song) => song.albumId !== start.albumId)).toBe(true)
    expect(
      result.filter((song) => song.artist === seed.artist).length,
    ).toBeLessThanOrEqual(2)
    expect(new Set(result.map((song) => song.albumId)).size).toBe(10)
    expect(result[0].artistId).toMatch(/^related-artist-/)
    const sequence = [start, ...result].map(
      (song) => song.artistId || song.artist,
    )
    expect(
      sequence.every(
        (artist, index) => !index || artist !== sequence[index - 1],
      ),
    ).toBe(true)
  })
  it('limits every candidate album, including compilations with different track artists', () => {
    const collection = Array.from({ length: 12 }, (_, index) => ({
      id: String(index),
      artistId: `artist-${index}`,
      genre: seed.genre,
      albumId: 'compilation',
    }))
    const result = rankRecommendations({ songs: collection, seed })
    expect(result).toHaveLength(1)
  })
  it('returns fewer related songs instead of filling with the seed album or unrelated music', () => {
    const start = { ...seed, album: 'Original' }
    const result = rankRecommendations({
      seed: start,
      songs: [
        start,
        { ...start, id: 'same-album' },
        {
          id: 'related',
          artist: 'Artist B',
          genre: seed.genre,
          album: 'Different',
        },
        {
          id: 'unrelated',
          artist: 'Artist C',
          genre: 'Metal',
          year: seed.year,
          rating: 5,
        },
      ],
    })
    expect(result.map((song) => song.id)).toEqual(['related'])
  })
  it('does not group songs with missing artist and album metadata into one album', () => {
    const collection = Array.from({ length: 12 }, (_, index) => ({
      id: String(index),
      genre: seed.genre,
    }))
    expect(rankRecommendations({ songs: collection, seed })).toHaveLength(10)
  })
  it('distinguishes albums with the same title by different artists when ids are absent', () => {
    const collection = Array.from({ length: 12 }, (_, index) => ({
      id: String(index),
      artist: `Artist ${index}`,
      album: 'Greatest Hits',
      genre: seed.genre,
    }))
    expect(rankRecommendations({ songs: collection, seed })).toHaveLength(10)
  })
  it('validates external recommendations against the selected library and uses local records', async () => {
    const provider = { getList: vi.fn().mockResolvedValue({ data: songs }) }
    const subsonic = {
      getSimilarSongs2: vi.fn().mockResolvedValue({
        json: {
          'subsonic-response': {
            status: 'ok',
            similarSongs2: {
              song: [{ id: 'outside-library' }, { id: 'external' }],
            },
          },
        },
      }),
    }
    const result = await loadRecommendations({
      provider,
      subsonic,
      seed,
      libraries: ['one'],
      excludedIds: ['same'],
    })
    expect(result.map((s) => s.id)).toEqual(['external', 'related'])
    expect(provider.getList).toHaveBeenCalledWith(
      'song',
      expect.objectContaining({ filter: { library_id: ['one'] } }),
    )
  })
  it('works from library tags when the external service fails, but does not hide a library failure', async () => {
    const provider = { getList: vi.fn().mockResolvedValue({ data: songs }) }
    const subsonic = {
      getSimilarSongs2: vi.fn().mockRejectedValue(new Error('offline')),
    }
    expect(
      (await loadRecommendations({ provider, subsonic, seed })).map(
        (s) => s.id,
      ),
    ).toEqual(['related', 'same'])
    provider.getList.mockRejectedValue(new Error('unauthorized'))
    await expect(
      loadRecommendations({ provider, subsonic, seed }),
    ).rejects.toThrow('unauthorized')
  })
  it('does not contact external services when disabled', async () => {
    const subsonic = { getSimilarSongs2: vi.fn() }
    await loadRecommendations({
      provider: { getList: async () => ({ data: songs }) },
      subsonic,
      seed,
      externalEnabled: false,
    })
    expect(subsonic.getSimilarSongs2).not.toHaveBeenCalled()
  })

  it('continues an untagged Good Tiger track using its rock playlist without replaying its album', async () => {
    const start = {
      id: 'tiger',
      title: "'67 Pontiac Firebird",
      artist: 'Good Tiger',
      albumId: 'moonlight',
    }
    const albumMate = { ...start, id: 'all-her-own-teeth' }
    const library = [
      start,
      albumMate,
      { id: 'alice', artist: 'Alice In Chains', albumId: 'facelift' },
      { id: 'pain', artist: 'PAIN', albumId: 'rebirth' },
      { id: 'rap', artist: 'Other', albumId: 'rap' },
    ]
    const provider = {
      getPlaylists: vi.fn().mockResolvedValue({ data: [{ id: 'rock' }] }),
      getList: vi.fn().mockImplementation((resource) =>
        Promise.resolve({
          data:
            resource === 'song'
              ? library
              : [
                  { id: 1, mediaFileId: 'tiger' },
                  { id: 2, mediaFileId: 'all-her-own-teeth' },
                  { id: 3, mediaFileId: 'alice' },
                  { id: 4, mediaFileId: 'pain' },
                  { id: 5, mediaFileId: 'outside-selected-library' },
                ],
        }),
      ),
    }
    const result = await loadRecommendations({
      provider,
      subsonic: {},
      seed: start,
      externalEnabled: false,
      libraries: ['selected'],
    })
    expect(result.map((song) => song.id)).toEqual(['alice', 'pain'])
    expect(
      result.every((song) => song.smartRecommendationSource === 'playlist'),
    ).toBe(true)
    expect(result[0].artist).toBe('Alice In Chains')
    expect(provider.getPlaylists).toHaveBeenCalledWith('tiger')
    expect(provider.getList).toHaveBeenCalledWith(
      'song',
      expect.objectContaining({ filter: { library_id: ['selected'] } }),
    )
    expect(provider.getList).toHaveBeenCalledWith(
      'playlistTrack',
      expect.objectContaining({ filter: { playlist_id: 'rock' } }),
    )
  })

  it.each(['empty', 'failed'])(
    'uses a marked diverse library continuation if playlist context is %s',
    async (context) => {
      const start = {
        id: 'untagged',
        artist: 'Seed artist',
        albumId: 'seed-album',
      }
      const library = [
        start,
        { ...start, id: 'same-album' },
        ...Array.from({ length: 15 }, (_, id) => ({
          id: String(id),
          artist: `Artist ${id % 6}`,
          albumId: `Album ${id % 8}`,
        })),
        { id: 'missing', missing: true },
        { id: 'radio', isRadio: true },
      ]
      const provider = {
        getList: vi.fn().mockResolvedValue({ data: library }),
        getPlaylists:
          context === 'empty'
            ? vi.fn().mockResolvedValue({ data: [] })
            : vi.fn().mockRejectedValue(new Error('offline')),
      }
      const result = await loadRecommendations({
        provider,
        subsonic: {},
        seed: start,
        excludedIds: ['0'],
        externalEnabled: false,
      })
      expect(result.length).toBeGreaterThan(2)
      expect(
        result.every((song) => song.smartRecommendationSource === 'library'),
      ).toBe(true)
      expect(
        result.some((song) =>
          ['untagged', 'same-album', '0', 'missing', 'radio'].includes(song.id),
        ),
      ).toBe(false)
      expect(new Set(result.map((song) => song.albumId)).size).toBe(
        result.length,
      )
      for (const artist of new Set(result.map((song) => song.artist))) {
        expect(
          result.filter((song) => song.artist === artist).length,
        ).toBeLessThanOrEqual(2)
      }
    },
  )

  it('admits one song from the starting album only if no other album can continue playback', async () => {
    const start = { id: 'seed', artist: 'Only artist', albumId: 'only-album' }
    const result = await loadRecommendations({
      provider: {
        getList: async () => ({
          data: [start, { ...start, id: 'next' }, { ...start, id: 'another' }],
        }),
      },
      subsonic: {},
      seed: start,
      externalEnabled: false,
    })
    expect(result).toHaveLength(1)
    expect(result[0]).toMatchObject({
      smartRecommendationSource: 'library',
      albumId: 'only-album',
    })
    expect(result[0].id).not.toBe('seed')
  })

  it('discards an aborted playlist lookup without starting library fallback', async () => {
    const controller = new AbortController()
    const start = { id: 'seed', artist: 'Untagged', albumId: 'seed-album' }
    const provider = {
      getList: vi
        .fn()
        .mockResolvedValue({
          data: [start, { id: 'other', albumId: 'other-album' }],
        }),
      getPlaylists: vi.fn().mockImplementation(async () => {
        controller.abort()
        return { data: [{ id: 'playlist' }] }
      }),
    }
    const result = await loadRecommendations({
      provider,
      subsonic: {},
      seed: start,
      externalEnabled: false,
      signal: controller.signal,
    })
    expect(result).toEqual([])
    expect(provider.getList).toHaveBeenCalledTimes(1)
  })

  it('uses the genre string when a client supplies an empty genres array', () => {
    const result = rankRecommendations({
      songs: [
        { id: 'related', genre: 'Electronic', genres: [], artist: 'B' },
        { id: 'unrelated', genre: 'Metal', genres: [], artist: 'C' },
      ],
      seed: { ...seed, genres: [] },
    })
    expect(result.map((song) => song.id)).toEqual(['related'])
  })
})
