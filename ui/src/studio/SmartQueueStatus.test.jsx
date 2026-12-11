import { render, screen } from '@testing-library/react'
import { SmartQueueStatus } from './DesktopPlayer'

vi.mock('../audioplayer/PlayerToolbar', () => ({ default: () => null }))

it.each([
  ['playlist', 'Подбор по плейлисту'],
  ['library', 'Продолжение из медиатеки'],
  [undefined, 'После очереди'],
])('shows the source of continuation: %s', (source, label) => {
  render(
    <SmartQueueStatus
      playback={{
        smart: true,
        smartStatus: 'waiting',
        repeat: 'off',
        current: {},
        currentIndex: 1,
        state: {
          queue: [{}, {}, { song: { smartRecommendationSource: source } }],
        },
      }}
    />,
  )
  expect(screen.getByRole('status')).toHaveTextContent(label)
})
