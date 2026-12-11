import { useState } from 'react'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import SearchInfoDialog from './SearchInfoDialog'

vi.mock('../subsonic', () => ({
  default: {
    getCoverArtUrl: (track) => `/rest/getCoverArt?id=${track.albumId}`,
  },
}))
vi.mock('../utils/urls', () => ({ baseUrl: (path) => path }))

const track = {
  id: 'external-one',
  title: 'Night passage',
  artist: 'Outside artist',
  album: 'After hours',
  artwork: 'https://example.com/found.jpg',
}
const discovery = {
  foundAt: '2026-09-08T12:30:00.000Z',
  reference: {
    id: 'local-one',
    title: 'Source song',
    artist: 'Source artist',
    album: 'Source album',
    albumId: 'source-album',
  },
  input: {
    mode: 'track',
    model: 'hybrid',
    depth: 'deep',
    preferences: {
      genre: 'ambient',
      mood: 'atmospheric',
      tempo: 'slow',
      instrument: '',
      vocals: 'instrumental',
    },
    options: {
      excludeKnown: true,
      excludeSeen: false,
      diversity: 'explore',
    },
    libraryIds: ['internal-library-id'],
  },
}

afterEach(cleanup)

const detail = (label) => screen.getByText(label).closest('div')

it('stays closed until a song is selected', () => {
  render(<SearchInfoDialog track={null} onClose={vi.fn()} />)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

it('shows the saved song without inventing search settings for legacy likes', () => {
  render(<SearchInfoDialog track={track} onClose={vi.fn()} />)

  const dialog = screen.getByRole('dialog', { name: 'О поиске' })
  expect(within(dialog).getByText('Night passage')).toBeInTheDocument()
  expect(within(dialog).getByText('Outside artist')).toBeInTheDocument()
  expect(within(dialog).getByText('After hours')).toBeInTheDocument()
  expect(
    within(dialog).getByText('Параметры этого поиска не сохранились.'),
  ).toBeInTheDocument()
  expect(within(dialog).queryByText('По треку')).not.toBeInTheDocument()
  expect(within(dialog).queryByText('Глубина поиска')).not.toBeInTheDocument()
})

it('shows the original track and actual saved settings with search control labels', () => {
  render(<SearchInfoDialog track={{ ...track, discovery }} onClose={vi.fn()} />)

  expect(screen.getByText('По треку')).toBeInTheDocument()
  expect(screen.getByText('Source song')).toBeInTheDocument()
  expect(screen.getByText('Source artist')).toBeInTheDocument()
  expect(detail('Сравнение')).toHaveTextContent('Вместе')
  expect(detail('Глубина поиска')).toHaveTextContent('Глубокий')
  expect(detail('Разнообразие')).toHaveTextContent('Больше открытий')
  expect(detail('Жанр')).toHaveTextContent('Эмбиент')
  expect(detail('Настроение')).toHaveTextContent('Атмосферное')
  expect(detail('Темп')).toHaveTextContent('Медленный')
  expect(detail('Инструменты')).toHaveTextContent('Любые')
  expect(detail('Вокал')).toHaveTextContent('Без вокала')
  expect(detail('Треки из медиатеки')).toHaveTextContent('Скрыты')
  expect(detail('Уже показанные')).toHaveTextContent('Включены')
  expect(detail('Найден').querySelector('time')).toHaveAttribute(
    'datetime',
    discovery.foundAt,
  )
  const images = [...screen.getByRole('dialog').querySelectorAll('img')]
  expect(images.map((image) => image.getAttribute('src'))).toEqual([
    track.artwork,
    '/rest/getCoverArt?id=source-album',
  ])
  expect(screen.queryByText('internal-library-id')).not.toBeInTheDocument()
  expect(screen.queryByText(/^Фрагмент /)).not.toBeInTheDocument()
})

it.each([
  [80, 105, 'Фрагмент 01:20–01:45 · 25 секунд'],
  [80.25, 105.75, 'Фрагмент 01:20.25–01:45.75 · 25,5 секунды'],
  [59.99, 61, 'Фрагмент 00:59.99–01:01 · 1,01 секунды'],
])(
  'shows the exact saved fragment %s–%s',
  (startSeconds, endSeconds, label) => {
    render(
      <SearchInfoDialog
        track={{
          ...track,
          discovery: {
            ...discovery,
            input: {
              ...discovery.input,
              fragment: { startSeconds, endSeconds },
            },
          },
        }}
        onClose={vi.fn()}
      />,
    )

    expect(screen.getByText(label)).toBeInTheDocument()
    expect(screen.getByText('Source song')).toBeInTheDocument()
    expect(screen.getByText('Source artist')).toBeInTheDocument()
  },
)

it.each([
  null,
  {},
  { startSeconds: '80', endSeconds: '105' },
  { startSeconds: -1, endSeconds: 20 },
  { startSeconds: 80, endSeconds: 80 },
  { startSeconds: 105, endSeconds: 80 },
  { startSeconds: 80, endSeconds: Infinity },
  { startSeconds: NaN, endSeconds: 105 },
])(
  'does not invent a saved interval from malformed fragment %j',
  (fragment) => {
    render(
      <SearchInfoDialog
        track={{
          ...track,
          discovery: {
            ...discovery,
            input: { ...discovery.input, fragment },
          },
        }}
        onClose={vi.fn()}
      />,
    )

    expect(screen.getByText('Source song')).toBeInTheDocument()
    expect(screen.queryByText(/^Фрагмент /)).not.toBeInTheDocument()
  },
)

it('uses the restored saved snapshot after viewing the result of another search', () => {
  const savedTrack = JSON.parse(
    JSON.stringify({
      ...track,
      discovery: {
        ...discovery,
        input: {
          ...discovery.input,
          fragment: { startSeconds: 80, endSeconds: 105 },
        },
      },
    }),
  )
  const laterTrack = {
    ...track,
    id: 'external-two',
    discovery: {
      reference: { title: 'Another source', artist: 'Another artist' },
      input: {
        mode: 'track',
        fragment: { startSeconds: 10, endSeconds: 40 },
      },
    },
  }
  const { rerender } = render(
    <SearchInfoDialog track={savedTrack} onClose={vi.fn()} />,
  )
  rerender(<SearchInfoDialog track={laterTrack} onClose={vi.fn()} />)
  expect(screen.getByText('Another source')).toBeInTheDocument()
  expect(
    screen.getByText('Фрагмент 00:10–00:40 · 30 секунд'),
  ).toBeInTheDocument()
  rerender(<SearchInfoDialog track={savedTrack} onClose={vi.fn()} />)

  const dialog = screen.getByRole('dialog')
  expect(within(dialog).getByText('Source song')).toBeInTheDocument()
  expect(within(dialog).getByText('Source artist')).toBeInTheDocument()
  expect(
    within(dialog).getByText('Фрагмент 01:20–01:45 · 25 секунд'),
  ).toBeInTheDocument()
  expect(within(dialog).queryByText(/Another/)).not.toBeInTheDocument()
  expect(within(dialog).queryByText(/00:10/)).not.toBeInTheDocument()
})

it('shows description searches, optional models and catalogue text without a source song', () => {
  render(
    <SearchInfoDialog
      track={{
        ...track,
        artwork: 'javascript:alert(1)',
        discovery: {
          ...discovery,
          reference: null,
          input: {
            mode: 'text',
            model: 'music-clap',
            depth: 'fast',
            text: 'Тихое пианино\nС дождём на фоне',
            catalogQuery: 'nocturne',
            fragment: { startSeconds: 80, endSeconds: 105 },
          },
        },
      }}
      onClose={vi.fn()}
    />,
  )

  expect(screen.getByText('По описанию')).toBeInTheDocument()
  expect(screen.queryByText('Source song')).not.toBeInTheDocument()
  expect(screen.queryByText(/^Фрагмент /)).not.toBeInTheDocument()
  expect(detail('Сравнение')).toHaveTextContent('CLAP')
  expect(detail('Глубина поиска')).toHaveTextContent('Быстрый')
  expect(detail('Описание')).toHaveTextContent('Тихое пианино С дождём на фоне')
  expect(detail('Поиск в каталоге')).toHaveTextContent('nocturne')
  expect(screen.getByRole('dialog').querySelector('img')).toBeNull()
})

it('does not substitute present-day defaults for missing saved parameters', () => {
  render(
    <SearchInfoDialog
      track={{
        ...track,
        discovery: {
          foundAt: 'invalid-date',
          input: {
            mode: 'track',
            model: 'retired-internal-model',
            preferences: { genre: '' },
          },
        },
      }}
      onClose={vi.fn()}
    />,
  )

  expect(screen.getByText('Исходный трек не сохранился.')).toBeInTheDocument()
  expect(detail('Сравнение')).toHaveTextContent('Не сохранено')
  expect(detail('Глубина поиска')).toHaveTextContent('Не сохранено')
  expect(detail('Жанр')).toHaveTextContent('Любой')
  expect(detail('Настроение')).toHaveTextContent('Не сохранено')
  expect(screen.queryByText('Найден')).not.toBeInTheDocument()
  expect(screen.queryByText('Треки из медиатеки')).not.toBeInTheDocument()
  expect(screen.queryByText('retired-internal-model')).not.toBeInTheDocument()
})

it('shows a custom saved genre once instead of treating it as a missing value', () => {
  render(
    <SearchInfoDialog
      track={{
        ...track,
        discovery: {
          ...discovery,
          input: {
            ...discovery.input,
            preferences: {
              ...discovery.input.preferences,
              genre: 'progressive metal',
            },
            catalogQuery: 'progressive metal',
          },
        },
      }}
      onClose={vi.fn()}
    />,
  )

  expect(detail('Жанр')).toHaveTextContent('progressive metal')
  expect(screen.getAllByText('progressive metal')).toHaveLength(1)
  expect(screen.queryByText('Поиск в каталоге')).not.toBeInTheDocument()
})

it.each(['', ', Без гитары, с дождём на фоне'])(
  'shows only the manual description after preset-generated text: %s',
  (manualSuffix) => {
    render(
      <SearchInfoDialog
        track={{
          ...track,
          discovery: {
            ...discovery,
            input: {
              ...discovery.input,
              mode: 'text',
              text:
                'atmospheric ambient music, slow tempo, instrumental, no vocals' +
                manualSuffix,
              catalogQuery: 'ambient',
            },
          },
        }}
        onClose={vi.fn()}
      />,
    )

    expect(detail('Жанр')).toHaveTextContent('Эмбиент')
    expect(detail('Настроение')).toHaveTextContent('Атмосферное')
    expect(screen.queryByText('Поиск в каталоге')).not.toBeInTheDocument()
    expect(
      screen.queryByText(/atmospheric ambient music/),
    ).not.toBeInTheDocument()
    if (manualSuffix) {
      expect(detail('Описание')).toHaveTextContent(
        'Без гитары, с дождём на фоне',
      )
    } else {
      expect(screen.queryByText('Описание')).not.toBeInTheDocument()
    }
  },
)

it.each(['button', 'escape'])(
  'closes through %s and returns focus to its trigger',
  async (method) => {
    const user = userEvent.setup()
    function Harness() {
      const [selected, setSelected] = useState(null)
      return (
        <>
          <button onClick={() => setSelected(track)}>Инфо</button>
          <SearchInfoDialog
            track={selected}
            onClose={() => setSelected(null)}
          />
        </>
      )
    }
    render(<Harness />)
    const trigger = screen.getByRole('button', { name: 'Инфо' })
    await user.click(trigger)
    expect(screen.getByRole('dialog')).toBeInTheDocument()

    if (method === 'button') {
      await user.click(screen.getByRole('button', { name: 'Закрыть' }))
    } else {
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    }

    // The old song stays visible while the modal animates out.
    expect(screen.getByText('Night passage')).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    )
    expect(trigger).toHaveFocus()
  },
)
