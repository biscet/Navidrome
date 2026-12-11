import { genres } from './choices'

const normalize = (value) =>
  value
    .toLowerCase()
    .replace(/[‐‑–—-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const knownGenres = new Map(
  genres.flatMap(([value, label]) => [
    [normalize(value), { value, label }],
    [normalize(label), { value, label }],
  ]),
)

const aliases = new Map(
  Object.entries({
    hiphop: 'hip-hop',
    rap: 'hip-hop',
    'hip hop/rap': 'hip-hop',
    'russian rap': 'hip-hop',
    'russian hip hop': 'hip-hop',
    trap: 'hip-hop',
    рэп: 'hip-hop',
    'русский рэп': 'hip-hop',
    electronica: 'electronic',
    'alternative rock': 'rock',
    'indie rock': 'rock',
    'hard rock': 'rock',
    'heavy metal': 'metal',
    'deep house': 'house',
    'tech house': 'house',
    'progressive house': 'house',
  }),
)

const missingGenres = new Set([
  '',
  'unknown',
  'unknown genre',
  'n/a',
  'none',
  'not set',
  'not specified',
  'неизвестно',
  'неизвестный',
  'неизвестный жанр',
  'без жанра',
  'не указан',
  'не указано',
  'пусто',
])

const genreName = (value) => {
  const label = typeof value === 'string' ? value.trim() : ''
  const key = normalize(label)
    .replace(/[()[\]]/g, '')
    .trim()
  return missingGenres.has(key) ? '' : label
}

export const genreForTrack = (song) => {
  // Navidrome exposes all genre tags as { name } entries and its first tag
  // as the legacy genre string. Preserve that order instead of guessing.
  const taggedGenre = Array.isArray(song?.genres)
    ? song.genres.map((entry) => genreName(entry?.name ?? entry)).find(Boolean)
    : ''
  const label = taggedGenre || genreName(song?.genre)
  const key = normalize(label)
  return (
    knownGenres.get(key) ||
    knownGenres.get(normalize(aliases.get(key) || '')) || {
      value: label,
      label,
    }
  )
}
