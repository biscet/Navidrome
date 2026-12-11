export const fragmentMinSeconds = 1
export const fragmentMaxSeconds = 120

export const formatFragmentTime = (seconds = 0) => {
  const hundredths = Math.round(Math.max(0, Number(seconds) || 0) * 100)
  const whole = Math.floor(hundredths / 100)
  const fraction = hundredths % 100
  return `${String(Math.floor(whole / 60)).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}${fraction ? `.${String(fraction).padStart(2, '0').replace(/0$/, '')}` : ''}`
}

export const parseFragmentTime = (value) => {
  const text = String(value).trim().replace(',', '.')
  if (!/^\d+(?::[0-5]\d)?(?:\.\d{1,2})?$/.test(text)) return null
  const parts = text.split(':').map(Number)
  const seconds = parts.length === 2 ? parts[0] * 60 + parts[1] : parts[0]
  return Number.isFinite(seconds) ? Math.round(seconds * 100) / 100 : null
}

export const isValidFragment = (value) =>
  !!value &&
  Number.isFinite(value.startSeconds) &&
  Number.isFinite(value.endSeconds) &&
  value.startSeconds >= 0 &&
  Math.round((value.endSeconds - value.startSeconds) * 100) >=
    fragmentMinSeconds * 100 &&
  Math.round((value.endSeconds - value.startSeconds) * 100) <=
    fragmentMaxSeconds * 100

export const formatFragmentDuration = (seconds) => {
  const value = Math.round(Math.max(0, Number(seconds) || 0) * 100) / 100
  const noun = {
    one: 'секунда',
    few: 'секунды',
    many: 'секунд',
    other: 'секунды',
  }[new Intl.PluralRules('ru').select(value)]
  return `${new Intl.NumberFormat('ru', { maximumFractionDigits: 2 }).format(value)} ${noun}`
}

export const formatFragmentLabel = (fragment) => {
  if (
    !Number.isFinite(fragment?.startSeconds) ||
    !Number.isFinite(fragment?.endSeconds) ||
    fragment.startSeconds < 0 ||
    fragment.endSeconds <= fragment.startSeconds
  )
    return null
  return `Фрагмент ${formatFragmentTime(fragment.startSeconds)}–${formatFragmentTime(fragment.endSeconds)} · ${formatFragmentDuration(fragment.endSeconds - fragment.startSeconds)}`
}

export const normalizeFragment = (value, duration) => {
  if (!Number.isFinite(duration) || duration < fragmentMinSeconds) return null
  const endLimit = Math.floor(duration * 100) / 100
  const startSeconds =
    Math.round(
      Math.max(
        0,
        Math.min(
          endLimit - fragmentMinSeconds,
          Number(value?.startSeconds) || 0,
        ),
      ) * 100,
    ) / 100
  const requestedEnd = Number.isFinite(value?.endSeconds)
    ? value.endSeconds
    : startSeconds + 25
  const endSeconds =
    Math.round(
      Math.min(
        endLimit,
        startSeconds + fragmentMaxSeconds,
        Math.max(startSeconds + fragmentMinSeconds, requestedEnd),
      ) * 100,
    ) / 100
  return { startSeconds, endSeconds }
}
