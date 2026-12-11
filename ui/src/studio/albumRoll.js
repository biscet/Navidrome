export const ROLL_DURATION = 5200
export const REVEAL_DURATION = 800
export const HANDOFF_DURATION = 720
export const DIALOG_FADE_DURATION = 420

export function createAlbumRoll(albums, random = Math.random) {
  const available = [
    ...new Map(
      albums
        .filter((album) => album.id && !album.missing && album.songCount !== 0)
        .map((album) => [String(album.id), album]),
    ).values(),
  ]
  if (!available.length) return null
  const pick = () => available[Math.floor(random() * available.length)]
  // Select uniformly from albums, independently of their song counts and
  // the decorative reel. Its fixed landing slot contains that exact album.
  const album = pick()
  const winnerIndex = 34
  const reel = Array.from({ length: 40 }, pick)
  reel[winnerIndex] = album
  return { album, reel, winnerIndex }
}

export function waitForRoll(ms, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer)
      reject(new DOMException('Cancelled', 'AbortError'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, ms)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  })
}
