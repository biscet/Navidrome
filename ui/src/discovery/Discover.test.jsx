import {
  act,
  cleanup,
  fireEvent,
  render as renderUI,
  screen,
  within,
} from '@testing-library/react'
import Discover from './Discover'
import DiscoveryActivity from '../layout/DiscoveryActivity'
import userEvent from '@testing-library/user-event'
import { DiscoveryProvider, searchKey } from './useDiscovery'
import { previewBlob, previewEndpoint } from './api'
import { previewSeconds } from './usePreview'
import { PLAYER_SET_TRACK } from '../actions'

const render = (ui) => renderUI(ui, { wrapper: DiscoveryProvider })

const mocks = vi.hoisted(() => ({
  provider: { getList: vi.fn() },
  playback: {},
  refreshPlayback: () => {},
  dispatch: vi.fn(),
  libraries: ['lib-one'],
}))
vi.mock('react-admin', () => ({
  Title: () => null,
  useDataProvider: () => mocks.provider,
}))
vi.mock('react-redux', () => ({
  useDispatch: () => mocks.dispatch,
  useSelector: (selector) =>
    selector({ library: { selectedLibraries: mocks.libraries } }),
}))
vi.mock('../studio/PlaybackContext', async () => {
  const { useReducer } = await import('react')
  return {
    usePlayback: () => {
      ;[, mocks.refreshPlayback] = useReducer((value) => value + 1, 0)
      return mocks.playback
    },
  }
})
vi.mock('../subsonic', () => ({
  default: {
    getCoverArtUrl: () => '',
    streamUrl: (id) => `/rest/stream?id=${id}`,
  },
}))
vi.mock('../utils/urls', () => ({ baseUrl: (path) => path }))

const status = {
  worker: {
    ready: true,
    models: {
      clap: {
        enabled: true,
        state: 'unloaded',
        capabilities: { audio: true, text: true },
      },
      mert: {
        enabled: true,
        state: 'unloaded',
        capabilities: { audio: true, text: false },
      },
    },
  },
  indexed: { clap: 8, mert: 0 },
  catalog: {
    name: 'Music discovery',
    description: 'Поиск по аудио и каталогам',
    providers: [{ id: 'jamendo', name: 'Jamendo', enabled: true }],
  },
}
const requestDefaults = {
  depth: 'balanced',
  libraryIds: ['lib-one'],
  preferences: { genre: '', mood: '', tempo: '', instrument: '', vocals: '' },
  options: { excludeKnown: true, excludeSeen: true, diversity: 'balanced' },
}
const result = {
  id: 'external-1',
  title: 'Night passage',
  artist: 'Outside artist',
  source: 'Jamendo',
  license: 'CC BY',
  licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
  artwork: 'https://img.jamendo.com/artwork.jpg',
  url: 'https://www.jamendo.com/track/example',
  previewUrl: '/api/discovery/preview/opaque',
  score: 0.3826,
  matchType: 'audio',
  previewSeconds: 15,
}
const spotifyResult = {
  ...result,
  spotifyUrl: 'https://open.spotify.com/track/6rqhFgbbKwnb9MLmUQDhG6',
}
const local = {
  id: 'local-1',
  title: 'Local tune',
  artist: 'Local artist',
  album: 'Local album',
}
const done = {
  id: 'job-one',
  state: 'done',
  model: 'clap',
  results: [result],
  corpusSize: 20,
}
const response = (body) => ({ ok: true, status: 200, json: async () => body })
const tick = (ms = 0) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })

class PreviewAudio extends EventTarget {
  constructor() {
    super()
    this.currentTime = 0
    this.paused = true
    this.pause = vi.fn(() => {
      this.paused = true
      this.dispatchEvent(new Event('pause'))
    })
    this.play = vi.fn(async () => {
      this.paused = false
      this.dispatchEvent(new Event('play'))
    })
    this.load = vi.fn()
    this.removeAttribute = vi.fn()
    PreviewAudio.instance = this
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
  mocks.libraries = ['lib-one']
  localStorage.setItem('token', 'session-token')
  localStorage.setItem('username', 'listener')
  localStorage.setItem('subsonic-token', 'subsonic-token')
  localStorage.setItem('subsonic-salt', 'salt')
  mocks.playback.audio = new PreviewAudio()
  mocks.playback.libraryCurrent = undefined
  mocks.refreshPlayback = () => {}
  const transport = () => {
    const state = { id: null, loading: false, elapsed: 0, error: '' }
    return Object.assign(state, {
      play: vi.fn((track) => {
        state.id = track.id
        state.loading = false
        state.error = ''
        mocks.refreshPlayback()
      }),
      stop: vi.fn(() => {
        if (state.id === null && !state.error) return
        state.id = null
        state.loading = false
        state.error = ''
        mocks.refreshPlayback()
      }),
    })
  }
  mocks.playback.discoveryPreview = transport()
  mocks.playback.spotifyPlayback = Object.assign(transport(), {
    configured: true,
    connected: false,
    login: vi.fn(),
    disconnect: vi.fn(),
  })
  mocks.playback.current = { trackId: local.id, song: local }
  mocks.playback.state = { queue: [mocks.playback.current] }
  mocks.playback.media = { paused: true }
  mocks.playback.toggle = vi.fn(() => {
    const audio = mocks.playback.audio
    if (audio.paused) audio.play()
    else audio.pause()
    mocks.playback.media = { paused: audio.paused }
  })
  mocks.playback.playIndex = vi.fn()
  mocks.provider.getList.mockResolvedValue({ data: [local] })
  vi.stubGlobal('Audio', PreviewAudio)
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
    })),
  )
  let input
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, options) => {
      if (url.endsWith('/status')) return response(status)
      if (url.endsWith('/waveform'))
        return response({ duration: 240, peaks: Array(512).fill(0.5) })
      if (url.endsWith('/likes'))
        return response({
          tracks: [{ ...result, feedback: 'like', discovery: null }],
        })
      if (url.endsWith('/jobs') && options.method === 'POST') {
        const request = JSON.parse(options.body)
        delete request.subsonic
        input = request
        return response({ id: 'job-one' })
      }
      if (url.endsWith('/feedback'))
        return response({ ok: true, rating: JSON.parse(options.body).rating })
      if (url.includes('/preview/'))
        return {
          ok: true,
          headers: new Headers({ 'content-type': 'audio/mpeg' }),
          blob: async () => new Blob(['audio'], { type: 'audio/mpeg' }),
        }
      return response({
        ...done,
        input,
        model: input?.model || done.model,
        ...(input?.mode === 'track'
          ? { reference: { ...local, id: input.referenceId } }
          : {}),
      })
    }),
  )
  URL.createObjectURL = vi.fn(() => 'blob:preview')
  URL.revokeObjectURL = vi.fn()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const textSearch = async () => {
  fireEvent.change(screen.getByLabelText('Описание звучания'), {
    target: { value: 'dark atmospheric techno' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Найти музыку' }))
  await tick()
}

it('submits a text CLAP job and shows scoped results with licensed source links', async () => {
  render(<Discover />)
  await tick()
  await textSearch()
  const request = fetch.mock.calls.find(
    ([url, options]) => url.endsWith('/jobs') && options.method === 'POST',
  )[1]
  expect(JSON.parse(request.body)).toEqual({
    ...requestDefaults,
    mode: 'text',
    text: 'dark atmospheric techno',
    model: 'clap',
  })
  expect(request.headers['X-ND-Authorization']).toBe('Bearer session-token')
  expect(screen.getByText('1 трек')).toBeVisible()
  expect(screen.queryByText(/по аудио сравнено/)).not.toBeInTheDocument()
  expect(mocks.dispatch).not.toHaveBeenCalled()
  expect(
    screen.getByRole('link', {
      name: 'Открыть Night passage на Jamendo',
    }),
  ).toHaveAttribute('href', result.url)
  expect(screen.getByRole('link', { name: 'CC BY' })).toHaveAttribute(
    'href',
    result.licenseUrl,
  )
})

it('selects a local library track and sends the recommended hybrid search with Subsonic authentication', async () => {
  render(<Discover />)
  await tick()
  fireEvent.click(screen.getByRole('tab', { name: 'По треку' }))
  fireEvent.change(screen.getByLabelText('Трек из вашей медиатеки'), {
    target: { value: 'Local' },
  })
  await tick(250)
  expect(mocks.provider.getList).toHaveBeenCalledWith('song', {
    pagination: { page: 1, perPage: 8 },
    sort: { field: 'title', order: 'ASC' },
    filter: { title: 'Local', library_id: ['lib-one'] },
  })
  fireEvent.click(
    screen.getByRole('button', { name: /Local tune Local artist/ }),
  )
  fireEvent.click(screen.getByRole('button', { name: 'Найти музыку' }))
  await tick()
  const request = fetch.mock.calls.find(
    ([url, options]) => url.endsWith('/jobs') && options.method === 'POST',
  )[1]
  expect(JSON.parse(request.body)).toEqual({
    ...requestDefaults,
    mode: 'track',
    model: 'hybrid',
    referenceId: local.id,
    subsonic: { u: 'listener', t: 'subsonic-token', s: 'salt' },
  })
})

it('builds the English CLAP request entirely from Russian dropdown choices and shares genre with the catalog', async () => {
  render(<Discover />)
  await tick()
  expect(screen.getByRole('button', { name: 'Найти музыку' })).toBeDisabled()
  for (const [label, value] of [
    ['Жанр', 'techno'],
    ['Настроение', 'dark'],
    ['Темп', 'fast'],
    ['Инструменты', 'synths'],
    ['Вокал', 'instrumental'],
  ]) {
    fireEvent.change(screen.getByRole('combobox', { name: label }), {
      target: { value },
    })
  }
  expect(screen.getAllByRole('combobox', { name: 'Жанр' })).toHaveLength(1)
  expect(
    screen.queryByText('Техно · Мрачное · Быстрый · Синтезаторы · Без вокала'),
  ).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Найти музыку' }))
  await tick()
  const request = fetch.mock.calls.find(
    ([url, options]) => url.endsWith('/jobs') && options.method === 'POST',
  )[1]
  expect(JSON.parse(request.body)).toEqual({
    ...requestDefaults,
    mode: 'text',
    model: 'clap',
    catalogQuery: 'techno',
    preferences: {
      genre: 'techno',
      mood: 'dark',
      tempo: 'fast',
      instrument: 'synths',
      vocals: 'instrumental',
    },
    text: 'dark techno music, fast tempo, with synths, instrumental, no vocals',
  })
})

it('applies a preset to the actual fields and submits their combined request', async () => {
  render(<Discover />)
  await tick()
  for (const name of ['Техно', 'Эмбиент', 'Джаз', 'Рок']) {
    expect(screen.getByRole('button', { name })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
  }
  const techno = screen.getByRole('button', { name: 'Техно' })
  fireEvent.click(techno)
  for (const [label, value] of [
    ['Жанр', 'techno'],
    ['Настроение', 'dark'],
    ['Темп', 'fast'],
    ['Инструменты', 'synths'],
    ['Вокал', 'instrumental'],
  ]) {
    expect(screen.getByRole('combobox', { name: label })).toHaveValue(value)
  }
  expect(techno).toHaveAttribute('aria-pressed', 'true')
  fireEvent.change(screen.getByRole('combobox', { name: 'Настроение' }), {
    target: { value: 'warm' },
  })
  expect(techno).toHaveAttribute('aria-pressed', 'false')
  fireEvent.change(screen.getByRole('combobox', { name: 'Настроение' }), {
    target: { value: 'dark' },
  })
  expect(techno).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(screen.getByRole('button', { name: 'Найти музыку' }))
  await tick()
  const requests = fetch.mock.calls.filter(
    ([url, options]) => url.endsWith('/jobs') && options.method === 'POST',
  )
  expect(requests).toHaveLength(1)
  expect(JSON.parse(requests[0][1].body)).toEqual({
    ...requestDefaults,
    mode: 'text',
    model: 'clap',
    catalogQuery: 'techno',
    preferences: {
      genre: 'techno',
      mood: 'dark',
      tempo: 'fast',
      instrument: 'synths',
      vocals: 'instrumental',
    },
    text: 'dark techno music, fast tempo, with synths, instrumental, no vocals',
  })
})

it('resets every sound choice and the description and prevents an empty search', async () => {
  render(<Discover />)
  await tick()
  fireEvent.click(screen.getByRole('button', { name: 'Техно' }))
  fireEvent.change(screen.getByLabelText('Описание звучания'), {
    target: { value: 'soft piano' },
  })
  expect(screen.getByRole('button', { name: 'Найти музыку' })).toBeEnabled()
  fireEvent.click(screen.getByRole('button', { name: 'Сбросить' }))
  for (const label of ['Жанр', 'Настроение', 'Темп', 'Инструменты', 'Вокал']) {
    expect(screen.getByRole('combobox', { name: label })).toHaveValue('')
  }
  expect(screen.getByLabelText('Описание звучания')).toHaveValue('')
  expect(screen.getByRole('button', { name: 'Техно' })).toHaveAttribute(
    'aria-pressed',
    'false',
  )
  expect(screen.getByRole('button', { name: 'Найти музыку' })).toBeDisabled()
  fireEvent.submit(screen.getByRole('tabpanel', { name: 'По описанию' }))
  await tick()
  expect(
    fetch.mock.calls.filter(
      ([url, options]) => url.endsWith('/jobs') && options.method === 'POST',
    ),
  ).toHaveLength(0)
})

it('switches result views without refetching or losing track actions and search choices', async () => {
  render(<Discover />)
  await tick()
  await textSearch()
  const calls = fetch.mock.calls.length
  const results = within(
    screen.getByRole('region', { name: 'Найденные треки' }),
  )
  for (const [name, other, className] of [
    ['Список', 'Обложки', 'discovery-result-list'],
    ['Обложки', 'Список', 'discovery-result-grid'],
  ]) {
    fireEvent.click(results.getByRole('button', { name }))
    await tick()
    expect(results.getByRole('button', { name })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(results.getByRole('button', { name: other })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    expect(results.getByRole('list')).toHaveClass(className)
    expect(results.getByText(result.title)).toBeVisible()
    expect(
      results.getByRole('button', { name: 'Превью: Night passage' }),
    ).toBeEnabled()
    expect(
      results.getByRole('link', {
        name: 'Открыть Night passage на Jamendo',
      }),
    ).toHaveAttribute('href', result.url)
    expect(results.getByRole('link', { name: 'CC BY' })).toHaveAttribute(
      'href',
      result.licenseUrl,
    )
    expect(screen.getByLabelText('Описание звучания')).toHaveValue(
      'dark atmospheric techno',
    )
    expect(screen.getByRole('button', { name: 'Найти музыку' })).toBeEnabled()
    expect(fetch).toHaveBeenCalledTimes(calls)
  }
})

it('combines optional clarification with choices and blocks oversized descriptions without truncating them', async () => {
  render(<Discover />)
  await tick()
  fireEvent.change(screen.getByRole('combobox', { name: 'Настроение' }), {
    target: { value: 'warm' },
  })
  expect(screen.getByRole('button', { name: 'Найти музыку' })).toBeEnabled()
  const description = screen.getByLabelText('Описание звучания')
  fireEvent.change(description, { target: { value: 'a'.repeat(500) } })
  expect(description).toHaveValue('a'.repeat(500))
  expect(screen.getByRole('alert')).toHaveTextContent('Сократите своё описание')
  expect(screen.getByRole('button', { name: 'Найти музыку' })).toBeDisabled()
  fireEvent.change(description, { target: { value: 'soft piano' } })
  fireEvent.click(screen.getByRole('button', { name: 'Найти музыку' }))
  await tick()
  const request = fetch.mock.calls.find(
    ([url, options]) => url.endsWith('/jobs') && options.method === 'POST',
  )[1]
  expect(JSON.parse(request.body)).toEqual({
    ...requestDefaults,
    mode: 'text',
    model: 'clap',
    text: 'warm music, soft piano',
    preferences: { ...requestDefaults.preferences, mood: 'warm' },
  })
})

it('browses the selected local library without typing, pages both ways and selects a track', async () => {
  const songs = Array.from({ length: 10 }, (_, index) => ({
    ...local,
    id: `song-${index + 1}`,
    title: `Track ${index + 1}`,
  }))
  mocks.provider.getList.mockImplementation(async (_, { pagination }) => ({
    data: songs.slice((pagination.page - 1) * 8, pagination.page * 8),
    total: 10,
  }))
  render(<Discover />)
  await tick()
  fireEvent.click(screen.getByRole('tab', { name: 'По треку' }))
  await tick()
  expect(mocks.provider.getList).toHaveBeenLastCalledWith('song', {
    pagination: { page: 1, perPage: 8 },
    sort: { field: 'title', order: 'ASC' },
    filter: { library_id: ['lib-one'] },
  })
  expect(screen.getByText('Страница 1 из 2')).toBeVisible()
  expect(
    screen.getByRole('button', { name: 'Предыдущие песни' }),
  ).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Следующие песни' }))
  await tick()
  expect(screen.getByText('Страница 2 из 2')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Следующие песни' })).toBeDisabled()
  expect(
    screen.getByRole('button', { name: /Track 10 Local artist/ }),
  ).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Предыдущие песни' }))
  await tick()
  expect(screen.getByText('Страница 1 из 2')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: /Track 2 Local artist/ }))
  expect(screen.getByText('Track 2')).toBeVisible()
  const replace = screen.getByRole('button', { name: 'Выбрать другой трек' })
  expect(replace).toBeVisible()
  expect(replace).toHaveTextContent('Заменить')
  expect(screen.getByRole('button', { name: 'Найти музыку' })).toBeEnabled()
  fireEvent.click(replace)
  await tick()
  expect(screen.getByLabelText('Трек из вашей медиатеки')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Найти музыку' })).toBeDisabled()
})

it('cancels a job whose creation response arrives after cancellation', async () => {
  let create
  fetch.mockImplementation(async (url, options) => {
    if (url.endsWith('/status')) return response(status)
    if (url.endsWith('/jobs') && options.method === 'POST')
      return new Promise((resolve) => {
        create = resolve
      })
    return response({})
  })
  render(<Discover />)
  await tick()
  await textSearch()
  fireEvent.click(screen.getByRole('button', { name: 'Отменить' }))
  await act(async () => create(response({ id: 'late-job' })))
  await tick()
  expect(fetch).toHaveBeenCalledWith(
    '/api/discovery/jobs/late-job',
    expect.objectContaining({ method: 'DELETE' }),
  )
  expect(screen.getByText(/Поиск отменён/)).toBeVisible()
  expect(screen.queryByText(result.title)).not.toBeInTheDocument()
})

it('ignores late polling after cancellation and a new successful search', async () => {
  let poll
  let creates = 0
  fetch.mockImplementation(async (url, options) => {
    if (url.endsWith('/status')) return response(status)
    if (url.endsWith('/jobs') && options.method === 'POST')
      return response({ id: ++creates === 1 ? 'old' : 'new' })
    if (url.endsWith('/old') && !options.method)
      return new Promise((resolve) => {
        poll = resolve
      })
    return response(done)
  })
  render(<Discover />)
  await tick()
  await textSearch()
  fireEvent.click(screen.getByRole('button', { name: 'Отменить' }))
  await tick()
  await textSearch()
  await act(async () =>
    poll(
      response({
        state: 'done',
        results: [{ ...result, title: 'Stale result' }],
      }),
    ),
  )
  expect(screen.getByText(result.title)).toBeVisible()
  expect(screen.queryByText('Stale result')).not.toBeInTheDocument()
})

it('retains running work and search inputs across route changes without changing the main queue', async () => {
  mocks.playback.state = { queue: [local] }
  fetch.mockImplementation(async (url, options) => {
    if (url.endsWith('/status')) return response(status)
    if (url.endsWith('/jobs') && options.method === 'POST')
      return response({ id: 'job-one' })
    return response({
      state: 'running',
      stage: 'Сравниваем фрагменты',
      processed: 2,
      total: 8,
    })
  })
  const view = render(<Discover />)
  await tick()
  await textSearch()
  expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '2')
  expect(
    screen.queryByRole('button', { name: 'Сбросить' }),
  ).not.toBeInTheDocument()
  expect(screen.getByText('Сбросить')).not.toBeVisible()
  expect(
    screen.queryByRole('tablist', { name: 'Способ поиска' }),
  ).not.toBeInTheDocument()
  expect(
    screen.queryByRole('button', { name: 'Найти музыку' }),
  ).not.toBeInTheDocument()
  expect(screen.getByText('Найти музыку')).not.toBeVisible()
  expect(screen.getAllByRole('progressbar')).toHaveLength(1)
  expect(
    screen.getByRole('progressbar').closest('.discovery-selected'),
  ).not.toBeNull()
  for (const name of ['Техно', 'Эмбиент', 'Джаз', 'Рок']) {
    expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
  }
  for (const label of ['Жанр', 'Настроение', 'Темп', 'Инструменты', 'Вокал']) {
    expect(
      screen.queryByRole('combobox', { name: label }),
    ).not.toBeInTheDocument()
    expect(screen.getByLabelText(label)).not.toBeVisible()
    expect(screen.getByLabelText(label)).toBeDisabled()
  }
  expect(screen.getByLabelText('Описание звучания')).not.toBeVisible()
  expect(screen.getByLabelText('Описание звучания')).toBeDisabled()
  expect(mocks.dispatch).not.toHaveBeenCalled()
  expect(mocks.playback.toggle).not.toHaveBeenCalled()
  expect(mocks.playback.playIndex).not.toHaveBeenCalled()
  view.rerender(<div>Медиатека</div>)
  await tick()
  expect(
    fetch.mock.calls.some(([, options]) => options.method === 'DELETE'),
  ).toBe(false)
  view.rerender(<Discover />)
  await tick()
  expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '2')
  expect(screen.getByLabelText('Описание звучания')).toHaveValue(
    'dark atmospheric techno',
  )
  fireEvent.click(screen.getByRole('button', { name: 'Отменить' }))
  await tick()
  expect(fetch).toHaveBeenCalledWith(
    '/api/discovery/jobs/job-one',
    expect.objectContaining({ method: 'DELETE' }),
  )
  expect(mocks.playback.state.queue).toEqual([local])
})

it('forwards preview playback and stop to the shared transport without creating a local player', async () => {
  const main = mocks.playback.audio
  const preview = mocks.playback.discoveryPreview
  render(<Discover />)
  await tick()
  await textSearch()
  fireEvent.click(screen.getByRole('button', { name: 'Превью: Night passage' }))
  expect(preview.play).toHaveBeenCalledWith(result)
  expect(PreviewAudio.instance).toBe(main)
  expect(fetch.mock.calls.some(([url]) => url.includes('/preview/'))).toBe(
    false,
  )
  preview.stop.mockClear()
  fireEvent.click(
    screen.getByRole('button', { name: 'Остановить: Night passage' }),
  )
  expect(preview.stop).toHaveBeenCalledOnce()
  expect(main.play).not.toHaveBeenCalled()
})

it.each(['discoveryPreview', 'spotifyPlayback'])(
  'keeps shared %s playing when entering and leaving Discovery',
  async (name) => {
    const player = mocks.playback[name]
    player.id = result.id
    const view = render(<Discover />)
    await tick()
    expect(player.stop).not.toHaveBeenCalled()
    view.unmount()
    expect(player.stop).not.toHaveBeenCalled()
  },
)

it('allows service-status retry and keyboard navigation between search modes', async () => {
  fetch.mockResolvedValueOnce({
    ok: false,
    status: 503,
    json: async () => ({ error: 'Модель загружается' }),
  })
  render(<Discover />)
  await tick()
  expect(screen.getByRole('button', { name: 'Найти музыку' })).toBeDisabled()
  expect(screen.getByRole('alert')).toHaveTextContent('Модель загружается')
  fireEvent.click(screen.getByRole('button', { name: 'Повторить проверку' }))
  await tick()
  fireEvent.keyDown(screen.getByRole('tab', { name: 'По описанию' }), {
    key: 'ArrowRight',
  })
  expect(screen.getByRole('tab', { name: 'По треку' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  expect(screen.getByRole('tab', { name: 'По треку' })).toHaveFocus()
})

it('never forwards authentication to external preview URLs and refuses oversized bodies', async () => {
  expect(() =>
    previewEndpoint('https://evil.example/api/discovery/preview/x'),
  ).toThrow('Превью недоступно')
  expect(() => previewEndpoint('/rest/stream')).toThrow('Превью недоступно')
  const cancel = vi.fn()
  fetch.mockResolvedValueOnce({
    ok: true,
    headers: new Headers({ 'content-length': String(9 * 1024 * 1024) }),
    body: { cancel },
  })
  await expect(
    previewBlob('/api/discovery/preview/x', new AbortController().signal),
  ).rejects.toThrow('слишком большое')
  expect(cancel).toHaveBeenCalledOnce()
})

it('plays and pauses the current reference through the shared transport without resetting its position', async () => {
  const main = mocks.playback.audio
  main.currentTime = 47
  const view = render(<Discover />)
  await tick()
  fireEvent.click(screen.getByRole('tab', { name: 'По треку' }))
  fireEvent.click(screen.getByRole('button', { name: 'Взять текущий трек' }))
  const play = screen.getByRole('button', { name: `Слушать: ${local.title}` })
  expect(play).toHaveAttribute('aria-pressed', 'false')
  fireEvent.click(play)
  view.rerender(<Discover />)
  expect(main.play).toHaveBeenCalledOnce()
  const pause = screen.getByRole('button', { name: `Пауза: ${local.title}` })
  expect(pause).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(pause)
  view.rerender(<Discover />)
  expect(main.pause).toHaveBeenCalledOnce()
  expect(main.currentTime).toBe(47)
  expect(
    screen.getByRole('button', { name: `Слушать: ${local.title}` }),
  ).toHaveAttribute('aria-pressed', 'false')
  expect(mocks.playback.toggle).toHaveBeenCalledTimes(2)
  expect(mocks.playback.playIndex).not.toHaveBeenCalled()
  expect(mocks.dispatch).not.toHaveBeenCalled()
})

it('plays an already queued reference through the existing queue occurrence', async () => {
  const current = {
    trackId: 'other-current',
    song: { ...local, id: 'other-current' },
  }
  mocks.playback.current = current
  mocks.playback.state = {
    queue: [current, { trackId: local.id, song: local }],
  }
  mocks.playback.media = { paused: false }
  render(<Discover />)
  await tick()
  fireEvent.click(screen.getByRole('tab', { name: 'По треку' }))
  await tick()
  fireEvent.click(
    screen.getByRole('button', { name: /Local tune Local artist/ }),
  )
  fireEvent.click(
    screen.getByRole('button', { name: `Слушать: ${local.title}` }),
  )
  expect(mocks.playback.playIndex).toHaveBeenCalledExactlyOnceWith(1)
  expect(mocks.playback.toggle).not.toHaveBeenCalled()
  expect(mocks.dispatch).not.toHaveBeenCalled()
})

it('starts an unqueued reference only after an explicit listen click', async () => {
  const current = {
    trackId: 'other-current',
    song: { ...local, id: 'other-current' },
  }
  mocks.playback.current = current
  mocks.playback.state = { queue: [current] }
  render(<Discover />)
  await tick()
  fireEvent.click(screen.getByRole('tab', { name: 'По треку' }))
  await tick()
  fireEvent.click(
    screen.getByRole('button', { name: /Local tune Local artist/ }),
  )
  expect(mocks.dispatch).not.toHaveBeenCalled()
  fireEvent.click(
    screen.getByRole('button', { name: `Слушать: ${local.title}` }),
  )
  expect(mocks.dispatch).toHaveBeenCalledExactlyOnceWith({
    type: PLAYER_SET_TRACK,
    data: local,
  })
  expect(mocks.playback.toggle).not.toHaveBeenCalled()
  expect(mocks.playback.playIndex).not.toHaveBeenCalled()
})

it('keeps the reference playable inside the single search animation and restores controls after cancellation', async () => {
  returnJob({
    state: 'running',
    model: 'hybrid',
    reference: local,
    stage: 'Сравниваем фрагменты',
    processed: 2,
    total: 8,
  })
  render(<Discover />)
  await tick()
  await trackSearch()
  const progress = screen.getByRole('progressbar')
  const selected = progress.closest('.discovery-selected')
  expect(selected).not.toBeNull()
  expect(within(selected).getByText(local.title)).toBeVisible()
  expect(screen.getAllByRole('progressbar')).toHaveLength(1)
  expect(progress).toHaveAttribute('aria-valuenow', '2')
  expect(screen.getAllByRole('button', { name: 'Отменить' })).toHaveLength(1)
  expect(
    screen.queryByRole('tablist', { name: 'Способ поиска' }),
  ).not.toBeInTheDocument()
  expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
  for (const name of [
    'Звучание',
    'Характер',
    'Найти музыку',
    'Выбрать другой трек',
  ]) {
    expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
  }
  expect(screen.getByLabelText('Жанр')).not.toBeVisible()
  expect(screen.getByText('Найти музыку')).not.toBeVisible()
  expect(mocks.dispatch).not.toHaveBeenCalled()
  expect(mocks.playback.toggle).not.toHaveBeenCalled()
  expect(mocks.playback.playIndex).not.toHaveBeenCalled()
  const play = within(selected).getByRole('button', {
    name: `Слушать: ${local.title}`,
  })
  expect(play).toBeEnabled()
  fireEvent.click(play)
  expect(mocks.playback.toggle).toHaveBeenCalledOnce()
  expect(progress).toBeVisible()
  expect(
    fetch.mock.calls.filter(
      ([url, options]) => url.endsWith('/jobs') && options.method === 'POST',
    ),
  ).toHaveLength(1)
  fireEvent.click(within(selected).getByRole('button', { name: 'Отменить' }))
  await tick()
  expect(fetch).toHaveBeenCalledWith(
    '/api/discovery/jobs/job-one',
    expect.objectContaining({ method: 'DELETE' }),
  )
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
  expect(screen.getByRole('tablist', { name: 'Способ поиска' })).toBeVisible()
  expect(screen.getByRole('combobox', { name: 'Жанр' })).toBeEnabled()
  expect(
    screen.getByRole('button', { name: 'Выбрать другой трек' }),
  ).toBeEnabled()
  expect(screen.getByRole('button', { name: 'Найти музыку' })).toBeEnabled()
  expect(screen.getByText(local.title)).toBeVisible()
  expect(screen.getByText('Поиск отменён.')).toBeVisible()
  expect(mocks.dispatch).not.toHaveBeenCalled()
})

it('stops an external preview before listening to the selected reference', async () => {
  render(<Discover />)
  await tick()
  await trackSearch()
  fireEvent.click(screen.getByRole('button', { name: 'Превью: Night passage' }))
  await tick()
  const preview = mocks.playback.discoveryPreview
  expect(preview.id).toBe(result.id)
  preview.stop.mockClear()
  fireEvent.click(
    screen.getByRole('button', { name: `Слушать: ${local.title}` }),
  )
  expect(preview.stop).toHaveBeenCalledOnce()
  expect(preview.id).toBeNull()
  expect(mocks.playback.audio.play).toHaveBeenCalledOnce()
  expect(mocks.playback.toggle).toHaveBeenCalledOnce()
  expect(mocks.dispatch).not.toHaveBeenCalled()
})

it('takes the selected track genre, keeps a manual choice across model changes and clears it for an untagged replacement', async () => {
  const tagged = {
    ...local,
    id: 'tagged',
    title: 'Tagged tune',
    genre: 'Hip Hop',
  }
  mocks.provider.getList.mockResolvedValue({ data: [tagged, local] })
  render(<Discover />)
  await tick()
  fireEvent.click(screen.getByRole('tab', { name: 'По треку' }))
  await tick()
  fireEvent.click(
    screen.getByRole('button', { name: /Tagged tune Local artist/ }),
  )
  expect(screen.getByRole('combobox', { name: 'Жанр' })).toHaveValue('hip-hop')
  fireEvent.change(screen.getByRole('combobox', { name: 'Жанр' }), {
    target: { value: 'jazz' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Характер' }))
  expect(screen.getByRole('combobox', { name: 'Жанр' })).toHaveValue('jazz')
  fireEvent.click(screen.getByRole('button', { name: 'Выбрать другой трек' }))
  await tick()
  fireEvent.click(
    screen.getByRole('button', { name: /Local tune Local artist/ }),
  )
  expect(screen.getByRole('combobox', { name: 'Жанр' })).toHaveValue('')
})

const trackSearch = async () => {
  fireEvent.click(screen.getByRole('tab', { name: 'По треку' }))
  fireEvent.click(screen.getByRole('button', { name: 'Взять текущий трек' }))
  fireEvent.click(screen.getByRole('button', { name: 'Найти музыку' }))
  await tick()
}

const returnJob = (job) => {
  const fallback = fetch.getMockImplementation()
  fetch.mockImplementation((url, options) =>
    url.endsWith('/job-one') && !options.method
      ? response(job)
      : fallback(url, options),
  )
}

it('keeps the selected track playable without showing catalog or analysis diagnostics', async () => {
  const reference = {
    ...local,
    audioSha256: 'a'.repeat(64),
    modelId: 'm-a-p/MERT-v1-95M',
    dimension: 768,
    durationSeconds: 180,
    computedAt: '2026-09-08T10:00:00Z',
    analysis: {
      segments: [
        { startSeconds: 10, durationSeconds: 15 },
        { startSeconds: 100, durationSeconds: 15 },
      ],
    },
  }
  returnJob({
    ...done,
    model: 'hybrid',
    input: {
      ...requestDefaults,
      mode: 'track',
      model: 'hybrid',
      referenceId: local.id,
    },
    reference,
  })
  render(<Discover />)
  await tick()
  await trackSearch()
  expect(screen.getByText(local.title)).toBeVisible()
  expect(
    screen.getByRole('button', { name: `Слушать: ${local.title}` }),
  ).toBeEnabled()
  for (const diagnostic of [
    /Основа поиска:/,
    'Данные анализа выбранного аудио',
    'Подробности поиска',
    'Поиск доступен',
    'Новая музыка',
    reference.audioSha256,
    reference.modelId,
    '768',
    '10–25 с, 100–115 с',
  ]) {
    expect(screen.queryByText(diagnostic)).not.toBeInTheDocument()
  }
  expect(
    screen.queryByTitle(status.catalog.description),
  ).not.toBeInTheDocument()
  expect(screen.getByText('0.383')).toBeVisible()
})

it('hides old results and stops their preview when replacing the reference, then submits the new id', async () => {
  const other = { ...local, id: 'local-2', title: 'Different tune' }
  mocks.provider.getList.mockResolvedValue({ data: [other] })
  render(<Discover />)
  await tick()
  await trackSearch()
  fireEvent.click(screen.getByRole('button', { name: 'Превью: Night passage' }))
  await tick()
  const player = mocks.playback.discoveryPreview
  fireEvent.click(screen.getByRole('button', { name: 'Выбрать другой трек' }))
  await tick()
  expect(
    screen.queryByRole('region', { name: 'Найденные треки' }),
  ).not.toBeInTheDocument()
  expect(screen.queryByText(/Основа поиска:/)).not.toBeInTheDocument()
  expect(screen.queryByText(/Параметры изменены/)).not.toBeInTheDocument()
  expect(player.id).toBeNull()
  fireEvent.click(
    screen.getByRole('button', { name: /Different tune Local artist/ }),
  )
  expect(screen.queryByText(result.title)).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Найти музыку' }))
  await tick()
  const requests = fetch.mock.calls.filter(
    ([url, options]) => url.endsWith('/jobs') && options.method === 'POST',
  )
  expect(JSON.parse(requests.at(-1)[1].body).referenceId).toBe(other.id)
  expect(screen.getByText(result.title)).toBeVisible()
})

it.each(['model', 'genre', 'mode'])(
  'hides results when the %s changes after a completed track search',
  async (field) => {
    render(<Discover />)
    await tick()
    await trackSearch()
    expect(screen.getByText(result.title)).toBeVisible()
    if (field === 'model')
      fireEvent.click(screen.getByRole('button', { name: 'Характер' }))
    if (field === 'genre')
      fireEvent.change(screen.getByRole('combobox', { name: 'Жанр' }), {
        target: { value: 'jazz' },
      })
    if (field === 'mode')
      fireEvent.click(screen.getByRole('tab', { name: 'По описанию' }))
    expect(screen.queryByText(result.title)).not.toBeInTheDocument()
    expect(screen.queryByText(/Параметры изменены/)).not.toBeInTheDocument()
    expect(
      screen.queryByText('В этой выборке ничего не нашлось'),
    ).not.toBeInTheDocument()
  },
)

it.each([
  ['a different reference', { reference: { id: 'wrong-track' } }],
  ['a missing reference', { reference: undefined }],
  ['a different model', { model: 'clap', reference: local }],
  [
    'a different input',
    {
      reference: local,
      input: { mode: 'track', model: 'hybrid', referenceId: 'wrong-track' },
    },
  ],
])('rejects completed track results with %s', async (_, overrides) => {
  returnJob({ ...done, model: 'hybrid', ...overrides })
  render(<Discover />)
  await tick()
  await trackSearch()
  expect(screen.queryByText(result.title)).not.toBeInTheDocument()
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Сервис вернул результаты для другого запроса или не подтвердил выбранный трек',
  )
})

it('labels catalog matches without implying acoustic similarity or an open license and shows Spotify metadata links', async () => {
  const spotifyUrl = 'https://open.spotify.com/track/example'
  returnJob({
    ...done,
    results: [
      {
        ...result,
        matchType: 'catalog',
        score: null,
        previewUrl: null,
        license: null,
        licenseUrl: null,
        spotifyUrl,
      },
    ],
  })
  render(<Discover />)
  await tick()
  await textSearch()
  expect(
    screen.getByRole('heading', { name: 'Найденная музыка' }),
  ).toBeVisible()
  expect(screen.getByText('По каталогу')).toBeVisible()
  expect(screen.queryByText('0.383')).not.toBeInTheDocument()
  expect(screen.queryByText('Открытая лицензия')).not.toBeInTheDocument()
  expect(
    screen.getByRole('button', { name: 'Превью: Night passage' }),
  ).toBeDisabled()
  expect(
    screen.getByRole('link', { name: 'Открыть Night passage в Spotify' }),
  ).toHaveAttribute('href', spotifyUrl)
  expect(
    screen.queryByTitle('Поиск по аудио и каталогам'),
  ).not.toBeInTheDocument()
})

it('shows the supplied duration and shared preview progress without a local timer', async () => {
  returnJob({ ...done, results: [{ ...result, previewSeconds: 30 }] })
  const view = render(<Discover />)
  await tick()
  await textSearch()
  expect(screen.getByText('30 с')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Превью: Night passage' }))
  mocks.playback.discoveryPreview.elapsed = 19.4
  view.rerender(<Discover />)
  expect(screen.getByText('19 / 30 с')).toBeVisible()
  await tick(30000)
  expect(mocks.playback.discoveryPreview.id).toBe(result.id)
})

it('offers two playback actions for metadata results and uses a 30 second preview fallback', async () => {
  const metadata = { ...spotifyResult, matchType: 'catalog', score: null }
  delete metadata.previewSeconds
  returnJob({ ...done, results: [metadata] })
  render(<Discover />)
  await tick()
  await textSearch()
  const row = screen
    .getByRole('button', { name: `Превью: ${result.title}` })
    .closest('li')
  const preview = within(row).getByRole('button', {
    name: `Превью: ${result.title}`,
  })
  expect(preview).toBeEnabled()
  expect(preview).toHaveTextContent('30 с')
  expect(
    within(row).getByRole('button', {
      name: `Слушать в Spotify: ${result.title}`,
    }),
  ).toBeEnabled()
  expect(within(row).queryByText('Открыть')).not.toBeInTheDocument()
  expect(
    within(row).getByRole('link', {
      name: `Открыть ${result.title} на ${result.source}`,
    }),
  ).toHaveTextContent(result.source)
  fireEvent.click(preview)
  expect(mocks.playback.discoveryPreview.play).toHaveBeenCalledWith(metadata)
})

it('keeps previews within 30 seconds while respecting shorter source excerpts', () => {
  expect(previewSeconds({ previewSeconds: 60 })).toBe(30)
  expect(previewSeconds({ previewSeconds: 15 })).toBe(15)
  for (const value of [undefined, null, -1, 0, NaN, Infinity]) {
    expect(previewSeconds({ previewSeconds: value })).toBe(30)
  }
})

it('starts Spotify through the shared transport before connection, reflects loading and pauses without changing the queue', async () => {
  returnJob({ ...done, results: [spotifyResult] })
  const view = render(<Discover />)
  await tick()
  await textSearch()
  const spotify = mocks.playback.spotifyPlayback
  expect(spotify.connected).toBe(false)
  fireEvent.click(
    screen.getByRole('button', { name: `Слушать в Spotify: ${result.title}` }),
  )
  expect(spotify.play).toHaveBeenCalledWith(spotifyResult)
  spotify.loading = true
  view.rerender(<Discover />)
  const pause = screen.getByRole('button', {
    name: `Приостановить Spotify: ${result.title}`,
  })
  expect(pause).toHaveAttribute('aria-pressed', 'true')
  expect(pause.querySelector('.discovery-spin')).toBeInTheDocument()
  spotify.stop.mockClear()
  fireEvent.click(pause)
  expect(spotify.stop).toHaveBeenCalledOnce()
  expect(
    screen.getByRole('button', { name: `Слушать в Spotify: ${result.title}` }),
  ).toHaveAttribute('aria-pressed', 'false')
  expect(mocks.dispatch).not.toHaveBeenCalled()
  expect(mocks.playback.state.queue).toEqual([mocks.playback.current])
})

it.each([
  ['no Spotify match', result, true, 'Для этого трека нет ссылки Spotify.'],
  [
    'not configured',
    spotifyResult,
    false,
    'Воспроизведение Spotify ещё не настроено.',
  ],
])(
  'explains a disabled Spotify action when %s',
  async (_, track, configured, explanation) => {
    mocks.playback.spotifyPlayback.configured = configured
    returnJob({ ...done, results: [track] })
    render(<Discover />)
    await tick()
    await textSearch()
    const play = screen.getByRole('button', {
      name: `Слушать в Spotify: ${result.title}`,
    })
    expect(play).toBeDisabled()
    expect(play).toHaveAttribute('title', explanation)
    expect(
      screen.getByRole('button', { name: `Превью: ${result.title}` }),
    ).toBeEnabled()
    if (!configured)
      expect(
        screen.queryByRole('button', { name: 'Войти в Spotify' }),
      ).not.toBeInTheDocument()
  },
)

it('connects explicitly and provides a keyboard accessible Spotify disconnect menu', async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  const view = render(<Discover />)
  await tick()
  await textSearch()
  const spotify = mocks.playback.spotifyPlayback
  const login = screen.getByRole('button', { name: 'Войти в Spotify' })
  login.focus()
  await user.keyboard('{Enter}')
  expect(spotify.login).toHaveBeenCalledOnce()
  spotify.connected = true
  view.rerender(<Discover />)
  const connection = screen.getByRole('button', { name: 'Подключение Spotify' })
  connection.focus()
  await user.keyboard('{ArrowDown}')
  const disconnect = screen.getByRole('menuitem', { name: 'Выйти из Spotify' })
  expect(disconnect).toHaveFocus()
  await user.keyboard('{Escape}')
  expect(connection).toHaveFocus()
  expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  await user.keyboard('{Enter}')
  await user.keyboard('{Enter}')
  expect(spotify.disconnect).toHaveBeenCalledOnce()
  expect(screen.queryByRole('menu')).not.toBeInTheDocument()
})

it('shows shared playback errors once and clears them when transport recovers', async () => {
  const view = render(<Discover />)
  await tick()
  await textSearch()
  mocks.playback.spotifyPlayback.error =
    'Для воспроизведения нужен Spotify Premium.'
  mocks.playback.discoveryPreview.error = 'Не удалось загрузить превью.'
  view.rerender(<Discover />)
  expect(screen.getAllByRole('alert')).toHaveLength(1)
  expect(screen.getByRole('alert')).toHaveTextContent('Spotify Premium')
  mocks.playback.spotifyPlayback.error = ''
  view.rerender(<Discover />)
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Не удалось загрузить превью.',
  )
  mocks.playback.discoveryPreview.error = ''
  view.rerender(<Discover />)
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

it('uses the underlying library track as reference while a discovery track occupies the player', async () => {
  mocks.playback.libraryCurrent = { trackId: local.id, song: local }
  mocks.playback.current = { trackId: result.id, song: result }
  mocks.playback.discoveryPreview.id = result.id
  render(<Discover />)
  await tick()
  fireEvent.click(screen.getByRole('tab', { name: 'По треку' }))
  fireEvent.click(screen.getByRole('button', { name: 'Взять текущий трек' }))
  expect(
    screen.getByRole('button', { name: `Слушать: ${local.title}` }),
  ).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Найти музыку' }))
  await tick()
  const request = fetch.mock.calls.find(
    ([url, options]) => url.endsWith('/jobs') && options.method === 'POST',
  )
  expect(JSON.parse(request[1].body).referenceId).toBe(local.id)
})

it('searches the chosen interval, keeps its job on like, and restores whole-track genre', async () => {
  mocks.playback.current.song = { ...local, duration: 240, genre: 'Jazz' }
  render(<Discover />)
  await tick()
  fireEvent.click(screen.getByRole('tab', { name: 'По треку' }))
  fireEvent.click(screen.getByRole('button', { name: 'Взять текущий трек' }))
  const switcher = screen.getByRole('switch', { name: 'По фрагменту' })
  expect(switcher).toHaveAttribute('aria-checked', 'false')
  expect(fetch.mock.calls.some(([url]) => url.endsWith('/waveform'))).toBe(
    false,
  )
  fireEvent.click(switcher)
  await tick()
  const start = screen.getByRole('textbox', { name: 'Начало, время фрагмента' })
  const end = screen.getByRole('textbox', { name: 'Конец, время фрагмента' })
  fireEvent.change(end, { target: { value: '01:45' } })
  fireEvent.blur(end)
  fireEvent.change(start, { target: { value: '01:20' } })
  fireEvent.blur(start)
  fireEvent.click(screen.getByRole('button', { name: 'Найти музыку' }))
  await tick()
  const request = JSON.parse(
    fetch.mock.calls.find(
      ([url, options]) => url.endsWith('/jobs') && options.method === 'POST',
    )[1].body,
  )
  expect(request).toMatchObject({
    mode: 'track',
    referenceId: local.id,
    fragment: { startSeconds: 80, endSeconds: 105 },
    preferences: { genre: '' },
  })
  expect(request).not.toHaveProperty('catalogQuery')
  fireEvent.click(
    screen.getByRole('button', { name: `Нравится: ${result.title}` }),
  )
  await tick()
  const feedbackRequest = JSON.parse(
    fetch.mock.calls.find(([url]) => url.endsWith('/feedback'))[1].body,
  )
  expect(feedbackRequest.jobId).toBe('job-one')
  fireEvent.click(screen.getByRole('switch', { name: 'По фрагменту' }))
  expect(screen.queryByText(result.title)).not.toBeInTheDocument()
  expect(screen.getByLabelText('Жанр')).toHaveValue('jazz')
  fireEvent.click(screen.getByRole('button', { name: 'Найти музыку' }))
  await tick()
  const lastRequest = JSON.parse(
    fetch.mock.calls
      .filter(
        ([url, options]) => url.endsWith('/jobs') && options.method === 'POST',
      )
      .at(-1)[1].body,
  )
  expect(lastRequest).not.toHaveProperty('fragment')
  expect(lastRequest.catalogQuery).toBe('jazz')
})

it.each(
  [
    ['hybrid', 'Вместе'],
    ['mert', 'Звучание'],
    ['clap', 'Характер'],
    ['music-clap', 'CLAP'],
    ['muq', 'MuQ'],
  ].flatMap(([model, label]) =>
    [false, true].map((fragment) => ({ model, label, fragment })),
  ),
)(
  'combines no-vocals with $model, fragment=$fragment',
  async ({ model, label, fragment }) => {
    const fallback = fetch.getMockImplementation()
    fetch.mockImplementation((url, options) =>
      url.endsWith('/status')
        ? Promise.resolve(
            response({
              ...status,
              worker: {
                ...status.worker,
                models: {
                  ...status.worker.models,
                  'music-clap': status.worker.models.clap,
                  muq: status.worker.models.clap,
                },
              },
            }),
          )
        : fallback(url, options),
    )
    mocks.playback.current.song = { ...local, duration: 240, genre: 'Jazz' }
    render(<Discover />)
    await tick()
    fireEvent.click(screen.getByRole('tab', { name: 'По треку' }))
    fireEvent.click(screen.getByRole('button', { name: 'Взять текущий трек' }))
    const filter = screen.getByRole('switch', { name: 'Без слов' })
    expect(filter).toHaveAttribute('aria-checked', 'false')
    fireEvent.click(filter)
    fireEvent.click(screen.getByRole('button', { name: label, exact: true }))
    if (fragment) {
      fireEvent.click(screen.getByRole('switch', { name: 'По фрагменту' }))
      await tick()
    }
    expect(filter).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Найти музыку' }))
    await tick()
    const request = JSON.parse(
      fetch.mock.calls.find(
        ([url, options]) => url.endsWith('/jobs') && options.method === 'POST',
      )[1].body,
    )
    expect(request).toMatchObject({
      mode: 'track',
      model,
      referenceId: local.id,
      preferences: { vocals: 'instrumental', genre: fragment ? '' : 'jazz' },
    })
    if (fragment)
      expect(request.fragment).toEqual({ startSeconds: 0, endSeconds: 25 })
    else expect(request).not.toHaveProperty('fragment')
    expect(screen.getByText(result.title)).toBeVisible()
    fireEvent.click(screen.getByRole('switch', { name: 'Без слов' }))
    expect(screen.queryByText(result.title)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Найти музыку' }))
    await tick()
    const unfiltered = JSON.parse(
      fetch.mock.calls
        .filter(
          ([url, options]) =>
            url.endsWith('/jobs') && options.method === 'POST',
        )
        .at(-1)[1].body,
    )
    expect(unfiltered.preferences.vocals).toBe('')
    expect(unfiltered.model).toBe(model)
    expect(unfiltered.fragment).toEqual(request.fragment)
  },
)

it('shares the no-vocals filter across search modes and clears it on reset', async () => {
  render(<Discover />)
  await tick()
  fireEvent.change(screen.getByLabelText('Вокал'), {
    target: { value: 'instrumental' },
  })
  fireEvent.click(screen.getByRole('tab', { name: 'По треку' }))
  expect(screen.getByRole('switch', { name: 'Без слов' })).toHaveAttribute(
    'aria-checked',
    'true',
  )
  fireEvent.click(screen.getByRole('tab', { name: 'По описанию' }))
  expect(screen.getByLabelText('Вокал')).toHaveValue('instrumental')
  fireEvent.click(screen.getByRole('tab', { name: 'По треку' }))
  fireEvent.click(screen.getByRole('button', { name: 'Сбросить' }))
  expect(screen.getByRole('switch', { name: 'Без слов' })).toHaveAttribute(
    'aria-checked',
    'false',
  )
})

it('blocks fragment search while waveform is unavailable and permits whole track fallback', async () => {
  const fallback = fetch.getMockImplementation()
  fetch.mockImplementation((url, options) =>
    url.endsWith('/waveform')
      ? Promise.resolve({
          ok: false,
          status: 502,
          json: async () => ({ error: 'Звуковая волна недоступна.' }),
        })
      : fallback(url, options),
  )
  render(<Discover />)
  await tick()
  fireEvent.click(screen.getByRole('tab', { name: 'По треку' }))
  fireEvent.click(screen.getByRole('button', { name: 'Взять текущий трек' }))
  fireEvent.click(screen.getByRole('switch', { name: 'По фрагменту' }))
  await tick()
  expect(screen.getByRole('button', { name: 'Найти музыку' })).toBeDisabled()
  expect(screen.getByText('Звуковая волна недоступна.')).toBeVisible()
  fireEvent.click(screen.getByRole('switch', { name: 'По фрагменту' }))
  expect(screen.getByRole('button', { name: 'Найти музыку' })).toBeEnabled()
})

it('retains the fragment caption during the cancellation exit animation', async () => {
  const fallback = fetch.getMockImplementation()
  fetch.mockImplementation(async (url, options) => {
    const result = await fallback(url, options)
    if (url.endsWith('/jobs/job-one') && !options?.method) {
      const job = await result.json()
      return response({ ...job, state: 'running', results: [] })
    }
    return result
  })
  render(<Discover />)
  await tick()
  fireEvent.click(screen.getByRole('tab', { name: 'По треку' }))
  fireEvent.click(screen.getByRole('button', { name: 'Взять текущий трек' }))
  fireEvent.click(screen.getByRole('switch', { name: 'По фрагменту' }))
  await tick()
  window.matchMedia.mockReturnValue({ matches: false })
  const originalAnimate = Element.prototype.animate
  Element.prototype.animate = vi.fn(() => ({ cancel: vi.fn() }))
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Найти музыку' }))
    await tick()
    expect(screen.getByText('Фрагмент 00:00–00:25 · 25 секунд')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Отменить' }))
    await tick(200)
    expect(screen.getByText('Фрагмент 00:00–00:25 · 25 секунд')).toBeVisible()
    await tick(120)
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
    expect(
      screen.getByRole('textbox', { name: 'Конец, время фрагмента' }),
    ).toHaveValue('00:25')
  } finally {
    if (originalAnimate) Element.prototype.animate = originalAnimate
    else delete Element.prototype.animate
  }
})

it('stops Spotify when its result is dismissed or the selected library changes', async () => {
  returnJob({ ...done, results: [spotifyResult] })
  const view = render(<Discover />)
  await tick()
  await textSearch()
  const spotify = mocks.playback.spotifyPlayback
  fireEvent.click(
    screen.getByRole('button', { name: `Слушать в Spotify: ${result.title}` }),
  )
  spotify.stop.mockClear()
  fireEvent.click(
    screen.getByRole('button', { name: `Уже знаю: ${result.title}` }),
  )
  await tick()
  expect(spotify.stop).toHaveBeenCalledOnce()
  fireEvent.click(
    screen.getByRole('button', { name: `Отменить оценку: ${result.title}` }),
  )
  await tick()
  fireEvent.click(
    screen.getByRole('button', { name: `Слушать в Spotify: ${result.title}` }),
  )
  spotify.stop.mockClear()
  mocks.libraries = ['lib-two']
  view.rerender(<Discover />)
  expect(spotify.stop).toHaveBeenCalledOnce()
  expect(
    screen.queryByRole('region', { name: 'Найденные треки' }),
  ).not.toBeInTheDocument()
})

it.each([
  { id: 'fast', label: 'Быстрый', results: 12 },
  { id: 'balanced', label: 'Обычный', results: 24 },
  { id: 'deep', label: 'Глубокий', results: 36 },
])(
  'submits the $label depth and its result limit without changing sound preferences',
  async ({ id, label, results }) => {
    render(<Discover />)
    await tick()
    const depths = within(screen.getByRole('group', { name: 'Глубина поиска' }))
    expect(depths.getByRole('button', { name: 'Обычный' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    const choice = depths.getByRole('button', { name: label })
    fireEvent.click(choice)
    expect(choice).toHaveAttribute('aria-pressed', 'true')
    expect(choice.title).toContain(`До ${results} находок`)
    await textSearch()
    const request = fetch.mock.calls.find(
      ([url, options]) => url.endsWith('/jobs') && options.method === 'POST',
    )[1]
    expect(JSON.parse(request.body)).toMatchObject({
      ...requestDefaults,
      depth: id,
      model: 'clap',
    })
  },
)

it('keeps Russian free text and structured choices for server normalization', async () => {
  render(<Discover />)
  await tick()
  fireEvent.click(screen.getByRole('button', { name: 'Техно' }))
  fireEvent.change(screen.getByLabelText('Описание звучания'), {
    target: { value: 'без речи, как ночная поездка' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Найти музыку' }))
  await tick()
  const request = fetch.mock.calls.find(
    ([url, options]) => url.endsWith('/jobs') && options.method === 'POST',
  )[1]
  expect(JSON.parse(request.body)).toMatchObject({
    text: 'dark techno music, fast tempo, with synths, instrumental, no vocals, без речи, как ночная поездка',
    preferences: {
      genre: 'techno',
      mood: 'dark',
      tempo: 'fast',
      instrument: 'synths',
      vocals: 'instrumental',
    },
  })
})

it('opens the compact settings menu with Enter and supports Tab, Space and Escape', async () => {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  render(<Discover />)
  await tick()
  expect(document.querySelector('details')).toBeNull()
  const trigger = screen.getByRole('button', { name: 'Параметры поиска' })
  expect(trigger).toHaveAttribute('aria-expanded', 'false')
  trigger.focus()
  await user.keyboard('{Enter}')
  expect(screen.getByRole('dialog', { name: 'Параметры поиска' })).toBeVisible()
  expect(screen.getByLabelText('Скрывать треки из медиатеки')).toHaveFocus()
  await user.keyboard(' ')
  await user.tab()
  expect(screen.getByLabelText('Скрывать уже показанные')).toHaveFocus()
  await user.keyboard(' ')
  await user.tab()
  expect(screen.getByRole('radio', { name: 'Баланс' })).toHaveFocus()
  await user.keyboard('{ArrowDown}')
  expect(screen.getByRole('radio', { name: 'Больше открытий' })).toBeChecked()
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(trigger).toHaveFocus()
  await textSearch()
  const request = fetch.mock.calls.find(
    ([url, options]) => url.endsWith('/jobs') && options.method === 'POST',
  )[1]
  expect(JSON.parse(request.body).options).toEqual({
    excludeKnown: false,
    excludeSeen: false,
    diversity: 'explore',
  })
})

it('closes search settings on an outside click and when starting a search', async () => {
  render(<Discover />)
  await tick()
  const trigger = screen.getByRole('button', { name: 'Параметры поиска' })
  fireEvent.click(trigger)
  expect(screen.getByRole('dialog')).toBeVisible()
  fireEvent.pointerDown(screen.getByRole('heading', { name: 'Открывать' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('Описание звучания'), {
    target: { value: 'warm music' },
  })
  fireEvent.click(trigger)
  fireEvent.click(screen.getByRole('button', { name: 'Найти музыку' }))
  await tick()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

it.each(['depth', 'diversity', 'excludeKnown', 'excludeSeen', 'libraryIds'])(
  'hides completed results when %s changes',
  async (field) => {
    const view = render(<Discover />)
    await tick()
    await textSearch()
    expect(screen.getByText(result.title)).toBeVisible()
    if (field === 'libraryIds') {
      mocks.libraries = ['lib-two']
      view.rerender(<Discover />)
    } else if (field === 'depth') {
      fireEvent.click(screen.getByRole('button', { name: 'Глубокий' }))
    } else {
      fireEvent.click(screen.getByRole('button', { name: 'Параметры поиска' }))
      if (field === 'diversity')
        fireEvent.click(screen.getByRole('radio', { name: 'Ближе к запросу' }))
      else
        fireEvent.click(
          screen.getByLabelText(
            field === 'excludeKnown'
              ? 'Скрывать треки из медиатеки'
              : 'Скрывать уже показанные',
          ),
        )
    }
    expect(screen.queryByText(result.title)).not.toBeInTheDocument()
  },
)

it('keeps running work when the selected library changes outside the form until explicit cancellation', async () => {
  returnJob({ state: 'running', stage: 'Ищем кандидатов' })
  const view = render(<Discover />)
  await tick()
  await textSearch()
  mocks.libraries = ['lib-two']
  view.rerender(<Discover />)
  await tick()
  expect(
    fetch.mock.calls.some(([, options]) => options.method === 'DELETE'),
  ).toBe(false)
  expect(screen.getByRole('progressbar')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Отменить' }))
  await tick()
  expect(fetch).toHaveBeenCalledWith(
    '/api/discovery/jobs/job-one',
    expect.objectContaining({ method: 'DELETE' }),
  )
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
})

it('keeps every ranking input in search identity, independent of object order or credentials', () => {
  const base = {
    ...requestDefaults,
    mode: 'text',
    model: 'clap',
    text: 'music',
  }
  const key = searchKey(base)
  for (const change of [
    { depth: 'deep' },
    { model: 'music-clap' },
    { libraryIds: ['lib-two'] },
    ...['genre', 'mood', 'tempo', 'instrument', 'vocals'].map((name) => ({
      preferences: { ...base.preferences, [name]: 'changed' },
    })),
    { options: { ...base.options, excludeKnown: false } },
    { options: { ...base.options, excludeSeen: false } },
    { options: { ...base.options, diversity: 'explore' } },
  ])
    expect(searchKey({ ...base, ...change })).not.toBe(key)
  expect(searchKey({ ...base, subsonic: { u: 'secret', t: 'secret' } })).toBe(
    key,
  )
  expect(
    searchKey({
      ...base,
      options: { diversity: 'balanced', excludeSeen: true, excludeKnown: true },
    }),
  ).toBe(key)
})

const returnStatus = (models) => {
  const fallback = fetch.getMockImplementation()
  fetch.mockImplementation((url, options) =>
    url.endsWith('/status')
      ? response({ ...status, worker: { ready: true, models } })
      : fallback(url, options),
  )
}

it('allows lazy model loading but blocks a failed selected model with its actual error', async () => {
  returnStatus({
    ...status.worker.models,
    mert: { state: 'error', error: 'MERT: не удалось загрузить веса' },
  })
  render(<Discover />)
  await tick()
  fireEvent.click(screen.getByRole('tab', { name: 'По треку' }))
  fireEvent.click(screen.getByRole('button', { name: 'Взять текущий трек' }))
  expect(screen.getByRole('button', { name: 'Вместе' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  expect(screen.getByRole('button', { name: 'Найти музыку' })).toBeDisabled()
  expect(screen.getByRole('alert')).toHaveTextContent(
    'MERT: не удалось загрузить веса',
  )
  fireEvent.click(screen.getByRole('button', { name: 'Характер' }))
  expect(screen.getByRole('button', { name: 'Найти музыку' })).toBeEnabled()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

it('offers only available optional models and honors text capabilities', async () => {
  returnStatus({
    ...status.worker.models,
    'music-clap': {
      enabled: true,
      state: 'unloaded',
      capabilities: { audio: true, text: true },
    },
    muq: {
      enabled: true,
      state: 'ready',
      capabilities: { audio: true, text: false },
    },
  })
  render(<Discover />)
  await tick()
  expect(screen.getByRole('button', { name: 'CLAP' })).toBeEnabled()
  expect(screen.queryByRole('button', { name: 'MuQ' })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'CLAP' }))
  await textSearch()
  const request = fetch.mock.calls.find(
    ([url, options]) => url.endsWith('/jobs') && options.method === 'POST',
  )[1]
  expect(JSON.parse(request.body).model).toBe('music-clap')
  fireEvent.click(screen.getByRole('tab', { name: 'По треку' }))
  expect(screen.getByRole('button', { name: 'MuQ' })).toBeEnabled()
})

it('allows text search with an unloaded MuQ model that advertises text capability', async () => {
  returnStatus({
    ...status.worker.models,
    muq: {
      enabled: true,
      state: 'unloaded',
      capabilities: { audio: true, text: true },
    },
  })
  render(<Discover />)
  await tick()
  fireEvent.click(screen.getByRole('button', { name: 'MuQ' }))
  await textSearch()
  const request = fetch.mock.calls.find(
    ([url, options]) => url.endsWith('/jobs') && options.method === 'POST',
  )[1]
  expect(JSON.parse(request.body)).toMatchObject({ mode: 'text', model: 'muq' })
  expect(screen.getByText(result.title)).toBeVisible()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

it('persists a like with authentication and can clear it', async () => {
  render(<Discover />)
  await tick()
  await textSearch()
  const like = screen.getByRole('button', { name: `Нравится: ${result.title}` })
  fireEvent.click(like)
  await tick()
  expect(like).toHaveAttribute('aria-pressed', 'true')
  expect(fetch).toHaveBeenCalledWith(
    '/api/discovery/feedback',
    expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({
        'X-ND-Authorization': 'Bearer session-token',
      }),
      body: JSON.stringify({
        trackId: result.id,
        rating: 'like',
        jobId: 'job-one',
      }),
    }),
  )
  fireEvent.click(like)
  await tick()
  expect(like).toHaveAttribute('aria-pressed', 'false')
  expect(JSON.parse(fetch.mock.calls.at(-1)[1].body)).toEqual({
    trackId: result.id,
    rating: null,
    jobId: 'job-one',
  })
})

it.each([
  ['dislike', 'Не подходит'],
  ['known', 'Уже знаю'],
])(
  'dismisses %s, stops its preview, and restores the result on undo',
  async (rating, label) => {
    render(<Discover />)
    await tick()
    await textSearch()
    fireEvent.click(
      screen.getByRole('button', { name: `Превью: ${result.title}` }),
    )
    await tick()
    const player = mocks.playback.discoveryPreview
    fireEvent.click(
      screen.getByRole('button', { name: `${label}: ${result.title}` }),
    )
    await tick()
    expect(
      screen.queryByRole('button', { name: `Превью: ${result.title}` }),
    ).not.toBeInTheDocument()
    expect(player.id).toBeNull()
    expect(
      screen.queryByText('В этой выборке ничего не нашлось'),
    ).not.toBeInTheDocument()
    expect(JSON.parse(fetch.mock.calls.at(-1)[1].body).rating).toBe(rating)
    fireEvent.click(
      screen.getByRole('button', { name: `Отменить оценку: ${result.title}` }),
    )
    await tick()
    expect(
      screen.getByRole('button', { name: `Превью: ${result.title}` }),
    ).toBeVisible()
    expect(JSON.parse(fetch.mock.calls.at(-1)[1].body).rating).toBeNull()
  },
)

it('retains a result and previous feedback when saving feedback fails', async () => {
  render(<Discover />)
  await tick()
  await textSearch()
  fetch.mockResolvedValueOnce({
    ok: false,
    status: 503,
    json: async () => ({ error: 'Не удалось сохранить оценку' }),
  })
  fireEvent.click(
    screen.getByRole('button', { name: `Не подходит: ${result.title}` }),
  )
  await tick()
  expect(
    screen.getByRole('button', { name: `Превью: ${result.title}` }),
  ).toBeVisible()
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Не удалось сохранить оценку',
  )
  expect(
    screen.getByRole('button', { name: `Не подходит: ${result.title}` }),
  ).toHaveAttribute('aria-pressed', 'false')
})

it('uses persisted feedback and keeps hybrid scores and search diagnostics out of the main results', async () => {
  returnJob({
    ...done,
    model: 'hybrid',
    reference: local,
    results: [{ ...result, scoreType: 'hybrid', feedback: 'like' }],
    query: { normalizedText: 'warm instrumental music', tokenCount: 5 },
    stats: {
      candidateCount: 200,
      eligibleCount: 180,
      analyzedCount: 64,
      failedCount: 3,
    },
  })
  render(<Discover />)
  await tick()
  await trackSearch()
  expect(screen.getByText('По звучанию и характеру')).toBeVisible()
  expect(screen.queryByText('0.383')).not.toBeInTheDocument()
  expect(
    screen.getByRole('button', { name: `Нравится: ${result.title}` }),
  ).toHaveAttribute('aria-pressed', 'true')
  expect(
    screen.getByText(/1 трек · сравнено 64 · 3 не удалось сравнить/),
  ).toBeVisible()
  expect(document.querySelector('details')).toBeNull()
  expect(screen.queryByText(/warm instrumental music/)).not.toBeInTheDocument()
})

it('opens liked finds independently and preserves the search when navigating back with the keyboard', async () => {
  render(<Discover />)
  await tick()
  fireEvent.change(screen.getByLabelText('Описание звучания'), {
    target: { value: 'warm piano' },
  })
  const tabs = within(screen.getByRole('tablist', { name: 'Открывать' }))
  fireEvent.keyDown(tabs.getByRole('tab', { name: 'Поиск' }), {
    key: 'ArrowRight',
  })
  await tick()
  expect(tabs.getByRole('tab', { name: 'Понравилось' })).toHaveFocus()
  expect(
    screen.getByRole('list', { name: 'Понравившиеся треки' }),
  ).toHaveTextContent(result.title)
  expect(screen.queryByLabelText('Описание звучания')).not.toBeVisible()
  fireEvent.keyDown(tabs.getByRole('tab', { name: 'Понравилось' }), {
    key: 'Home',
  })
  expect(screen.getByLabelText('Описание звучания')).toHaveValue('warm piano')
  expect(fetch.mock.calls.some(([url]) => url.endsWith('/jobs'))).toBe(false)
})

it('keeps an in-flight search running when opening liked finds', async () => {
  returnJob({ state: 'running', stage: 'Ищем кандидатов' })
  render(<Discover />)
  await tick()
  await textSearch()
  fireEvent.click(screen.getByRole('tab', { name: 'Понравилось' }))
  await tick()
  expect(
    screen.getByRole('list', { name: 'Понравившиеся треки' }),
  ).toBeVisible()
  expect(
    fetch.mock.calls.some(([, options]) => options.method === 'DELETE'),
  ).toBe(false)
  fireEvent.click(screen.getByRole('tab', { name: 'Поиск', exact: true }))
  expect(screen.getByRole('progressbar')).toBeVisible()
})

it.each(['like', 'unlike'])(
  'refreshes saved finds when a pending %s finishes after switching tabs',
  async (action) => {
    const originalFetch = fetch.getMockImplementation()
    let finishRating
    let liked = action === 'unlike'
    fetch.mockImplementation(async (url, options) => {
      if (url.endsWith('/likes'))
        return response({
          tracks: liked
            ? [{ ...result, feedback: 'like', discovery: null }]
            : [],
        })
      if (url.endsWith('/feedback'))
        return new Promise((resolve) => {
          finishRating = () => {
            const rating = JSON.parse(options.body).rating
            liked = rating === 'like'
            resolve(response({ ok: true, rating }))
          }
        })
      return originalFetch(url, options)
    })
    render(<Discover />)
    await tick()
    if (action === 'like') {
      await textSearch()
      fireEvent.click(
        screen.getByRole('button', { name: `Нравится: ${result.title}` }),
      )
    } else {
      fireEvent.click(screen.getByRole('tab', { name: 'Понравилось' }))
      await tick()
      fireEvent.click(
        screen.getByRole('button', {
          name: `Убрать из понравившихся: ${result.title}`,
        }),
      )
      fireEvent.click(screen.getByRole('tab', { name: 'Поиск', exact: true }))
    }
    fireEvent.click(screen.getByRole('tab', { name: 'Понравилось' }))
    await tick()
    await act(async () => finishRating())
    await tick(240)
    const panel = within(screen.getByRole('tabpanel', { name: 'Понравилось' }))
    if (action === 'like')
      expect(panel.getByRole('list')).toHaveTextContent(result.title)
    else expect(panel.getByText('Пока нет понравившихся треков')).toBeVisible()
  },
)

it.each([
  ['like', 'Нравится'],
  ['dislike', 'Не подходит'],
  ['known', 'Уже знаю'],
])(
  'retains settled %s feedback when returning to the discovery route',
  async (rating, label) => {
    const view = render(<Discover />)
    await tick()
    await textSearch()
    fireEvent.click(
      screen.getByRole('button', { name: `${label}: ${result.title}` }),
    )
    await tick()
    view.rerender(<div>Медиатека</div>)
    view.rerender(<Discover />)
    await tick()

    if (rating === 'like') {
      expect(
        screen.getByRole('button', { name: `Нравится: ${result.title}` }),
      ).toHaveAttribute('aria-pressed', 'true')
    } else {
      expect(
        screen.queryByRole('button', { name: `Превью: ${result.title}` }),
      ).not.toBeInTheDocument()
      expect(
        screen.getByRole('button', {
          name: `Отменить оценку: ${result.title}`,
        }),
      ).toBeVisible()
      fireEvent.click(
        screen.getByRole('button', {
          name: `Отменить оценку: ${result.title}`,
        }),
      )
      await tick()
      expect(
        screen.getByRole('button', { name: `Превью: ${result.title}` }),
      ).toBeVisible()
    }
  },
)

it('retains a pending like that finishes while the discovery route is absent', async () => {
  const originalFetch = fetch.getMockImplementation()
  let finishRating
  fetch.mockImplementation((url, options) =>
    url.endsWith('/feedback')
      ? new Promise((resolve) => {
          finishRating = () => resolve(response({ ok: true, rating: 'like' }))
        })
      : originalFetch(url, options),
  )
  const view = render(<Discover />)
  await tick()
  await textSearch()
  fireEvent.click(
    screen.getByRole('button', { name: `Нравится: ${result.title}` }),
  )
  expect(
    screen.getByRole('button', { name: `Нравится: ${result.title}` }),
  ).toBeDisabled()
  view.rerender(<div>Медиатека</div>)
  await act(async () => finishRating())
  view.rerender(<Discover />)
  await tick()

  const like = screen.getByRole('button', { name: `Нравится: ${result.title}` })
  expect(like).toBeEnabled()
  expect(like).toHaveAttribute('aria-pressed', 'true')
  expect(
    fetch.mock.calls.filter(([url]) => url.endsWith('/feedback')),
  ).toHaveLength(1)
})

it('clears the completed navigation dot and results when resetting the search, including after route remount', async () => {
  const discoveryRoute = (
    <>
      <DiscoveryActivity />
      <Discover />
    </>
  )
  const view = render(discoveryRoute)
  await tick()
  await textSearch()
  expect(
    screen.getByRole('status', { name: 'Исследование завершено' }),
  ).toBeVisible()
  expect(screen.getByText(result.title)).toBeVisible()

  fireEvent.click(screen.getByRole('button', { name: 'Сбросить' }))
  await tick()
  expect(
    screen.queryByRole('status', { name: 'Исследование завершено' }),
  ).not.toBeInTheDocument()
  expect(screen.queryByText(result.title)).not.toBeInTheDocument()
  expect(screen.getByLabelText('Описание звучания')).toHaveValue('')
  expect(screen.getByRole('button', { name: 'Найти музыку' })).toBeDisabled()

  view.rerender(
    <>
      <DiscoveryActivity />
      <div>Медиатека</div>
    </>,
  )
  view.rerender(discoveryRoute)
  await tick()
  expect(
    screen.queryByRole('status', { name: 'Исследование завершено' }),
  ).not.toBeInTheDocument()
  expect(screen.queryByText(result.title)).not.toBeInTheDocument()
  expect(screen.getByLabelText('Описание звучания')).toHaveValue('')
  expect(
    fetch.mock.calls.some(([, options]) => options.method === 'DELETE'),
  ).toBe(false)
})
