import { genreForTrack } from './trackGenre'

describe('genreForTrack', () => {
  it('uses the first nonempty structured genre from the selected track', () => {
    expect(
      genreForTrack({
        genres: [{ name: ' ' }, { name: 'Hip-Hop' }, { name: 'Electronic' }],
        genre: 'Rock',
      }),
    ).toEqual({ value: 'hip-hop', label: 'Хип-хоп' })
  })

  it.each(['Hip Hop', 'Hip‑Hop', 'rap', 'Russian Rap', 'Trap', 'Русский рэп'])(
    'selects hip-hop for the %s tag',
    (genre) => {
      expect(genreForTrack({ genre })).toEqual({
        value: 'hip-hop',
        label: 'Хип-хоп',
      })
    },
  )

  it.each([
    [' Electronic ', 'electronic', 'Электроника'],
    ['Electronica', 'electronic', 'Электроника'],
    ['Alternative Rock', 'rock', 'Рок'],
    ['Deep House', 'house', 'Хаус'],
    ['Эмбиент', 'ambient', 'Эмбиент'],
  ])('selects an existing option for %s', (genre, value, label) => {
    expect(genreForTrack({ genre })).toEqual({ value, label })
  })

  it.each([{ genres: [] }, { genres: [null, {}, { name: '  ' }] }])(
    'falls back to the legacy field when structured tags are empty: $genres',
    ({ genres }) => {
      expect(genreForTrack({ genres, genre: 'Jazz' })).toEqual({
        value: 'jazz',
        label: 'Джаз',
      })
    },
  )

  it('retains an unknown first tag as a dynamic option without broad matching', () => {
    expect(
      genreForTrack({
        genres: [{ name: '  Dubstep  ' }, { name: 'Electronic' }],
      }),
    ).toEqual({ value: 'Dubstep', label: 'Dubstep' })
  })

  it('treats arbitrary custom genre tags as text', () => {
    expect(genreForTrack({ genre: 'constructor' })).toEqual({
      value: 'constructor',
      label: 'constructor',
    })
  })

  it.each([
    'Unknown',
    ' unknown ',
    '(Unknown)',
    '[unknown]',
    'Unknown Genre',
    'Неизвестно',
    'неизвестный жанр',
    'пусто',
    'N/A',
    'None',
    'Без жанра',
    '—',
  ])('clears placeholder genre tags instead of searching for %s', (genre) => {
    expect(genreForTrack({ genre })).toEqual({ value: '', label: '' })
    expect(genreForTrack({ genres: [{ name: genre }], genre })).toEqual({
      value: '',
      label: '',
    })
  })

  it('skips placeholder tags and uses the first real structured genre', () => {
    expect(
      genreForTrack({
        genres: [{ name: 'Unknown' }, { name: 'Chillout' }, { name: 'Rock' }],
        genre: 'Unknown',
      }),
    ).toEqual({ value: 'Chillout', label: 'Chillout' })
  })

  it('falls back to a real legacy genre after placeholder structured tags', () => {
    expect(
      genreForTrack({ genres: [{ name: '(unknown)' }], genre: 'Chillout' }),
    ).toEqual({ value: 'Chillout', label: 'Chillout' })
  })

  it.each([
    undefined,
    null,
    {},
    { genre: ' ' },
    { genres: [null, {}], genre: null },
    { genres: [], genre: 42 },
    { title: 'Jazz', artist: 'Rock', album: 'House' },
  ])(
    'clears the genre when the selected track has no genre tags: %j',
    (song) => {
      expect(genreForTrack(song)).toEqual({ value: '', label: '' })
    },
  )
})
