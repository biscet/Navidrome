import {
  formatFragmentDuration,
  formatFragmentLabel,
  formatFragmentTime,
  isValidFragment,
  normalizeFragment,
  parseFragmentTime,
} from './fragmentTime'

it('formats stable saved interval labels including fractional seconds', () => {
  expect(formatFragmentLabel({ startSeconds: 80, endSeconds: 105 })).toBe(
    'Фрагмент 01:20–01:45 · 25 секунд',
  )
  expect(formatFragmentLabel({ startSeconds: 80.25, endSeconds: 105.75 })).toBe(
    'Фрагмент 01:20.25–01:45.75 · 25,5 секунды',
  )
  expect(formatFragmentLabel({ startSeconds: 0, endSeconds: 300 })).toBe(
    'Фрагмент 00:00–05:00 · 300 секунд',
  )
  expect(formatFragmentLabel(null)).toBeNull()
  expect(formatFragmentLabel({ startSeconds: -1, endSeconds: 4 })).toBeNull()
  expect(formatFragmentLabel({ startSeconds: 1, endSeconds: 1 })).toBeNull()
  expect(formatFragmentTime(59.999)).toBe('01:00')
  expect(formatFragmentDuration(21)).toBe('21 секунда')
})

it('parses precise user-entered time and rejects ambiguous or malformed input', () => {
  expect(parseFragmentTime('01:20.25')).toBe(80.25)
  expect(parseFragmentTime(' 80,5 ')).toBe(80.5)
  for (const text of ['', '1:', '01:99', '-3', 'Infinity', '01:20.333', '1:2'])
    expect(parseFragmentTime(text)).toBeNull()
})

it('enforces actual decoded length and the fragment duration limits', () => {
  expect(normalizeFragment(null, 18.456)).toEqual({
    startSeconds: 0,
    endSeconds: 18.45,
  })
  expect(normalizeFragment({ startSeconds: 50, endSeconds: 200 }, 300)).toEqual(
    { startSeconds: 50, endSeconds: 170 },
  )
  expect(normalizeFragment({ startSeconds: 40, endSeconds: 50 }, 30)).toEqual({
    startSeconds: 29,
    endSeconds: 30,
  })
  expect(normalizeFragment(null, 0.75)).toBeNull()
  expect(isValidFragment({ startSeconds: 80.25, endSeconds: 81.25 })).toBe(true)
  expect(isValidFragment({ startSeconds: 80.25, endSeconds: 81.24 })).toBe(
    false,
  )
  expect(isValidFragment({ startSeconds: 0, endSeconds: 120.01 })).toBe(false)
})
