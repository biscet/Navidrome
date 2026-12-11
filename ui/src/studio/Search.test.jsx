import React from 'react'
import { act, render, fireEvent, screen } from '@testing-library/react'
import { Router } from 'react-router-dom'
import { createMemoryHistory } from 'history'
import Search, { SearchField } from './Search'

const mocks = vi.hoisted(() => ({
  provider: { getList: vi.fn() },
  state: { library: { selectedLibraries: ['one'] } },
}))
vi.mock('react-redux', () => ({ useSelector: (select) => select(mocks.state) }))
vi.mock('react-admin', () => ({
  Title: () => null,
  useDataProvider: () => mocks.provider,
  ListContextProvider: ({ children }) => children,
  BulkActionsToolbar: () => null,
  useRecordSelection: () => [
    [],
    { select: vi.fn(), toggle: vi.fn(), clearSelection: vi.fn() },
  ],
}))
vi.mock('@material-ui/core', () => ({ useMediaQuery: () => true }))
vi.mock('./Home', () => ({
  Artwork: () => null,
  AlbumShelf: ({ albums }) => (
    <div>
      {albums.map((album) => (
        <span key={album.id}>{album.name}</span>
      ))}
    </div>
  ),
}))
vi.mock('../common', () => ({
  ArtistLinkField: () => null,
  SongDatagrid: () => null,
  SongSimpleList: () => null,
  SongTitleField: () => null,
  SongContextMenu: () => null,
  DurationField: () => null,
  SongBulkActions: () => null,
}))
vi.mock('../song/AlbumLinkField', () => ({ AlbumLinkField: () => null }))

describe('music search', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    mocks.provider.getList.mockResolvedValue({ data: [] })
  })
  afterEach(() => vi.useRealTimers())

  it('debounces all three resource searches by 250ms and captures library selection', async () => {
    const history = createMemoryHistory({ initialEntries: ['/search?q=night'] })
    render(
      <Router history={history}>
        <Search />
      </Router>,
    )
    await act(async () => {
      vi.advanceTimersByTime(249)
    })
    expect(mocks.provider.getList).not.toHaveBeenCalled()
    await act(async () => {
      vi.advanceTimersByTime(1)
    })
    expect(mocks.provider.getList).toHaveBeenCalledTimes(3)
    for (const [resource, field] of [
      ['album', 'name'],
      ['artist', 'name'],
      ['song', 'title'],
    ]) {
      expect(mocks.provider.getList).toHaveBeenCalledWith(resource, {
        pagination: { page: 1, perPage: 12 },
        sort: { field, order: 'ASC' },
        filter: { [field]: 'night', library_id: ['one'] },
      })
    }
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
  })

  it('opens search from the compact field without requiring Enter and keeps the query on return', async () => {
    const history = createMemoryHistory({ initialEntries: ['/'] })
    render(
      <Router history={history}>
        <SearchField compact />
      </Router>,
    )
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Miles' },
    })
    expect(history.location.pathname).toBe('/')
    await act(async () => {
      vi.advanceTimersByTime(250)
    })
    expect(history.location.pathname).toBe('/search')
    expect(history.location.search).toBe('?q=Miles')
    act(() => history.push('/album/one/show'))
    act(() => history.goBack())
    expect(screen.getByRole('textbox')).toHaveValue('Miles')
  })

  it('offers full result routes for songs, albums and artists', async () => {
    mocks.provider.getList.mockImplementation((resource) =>
      Promise.resolve({
        data:
          resource === 'artist'
            ? [{ id: 'artist-1', name: 'Miles Davis' }]
            : resource === 'song'
              ? [{ id: 'song-1', title: 'Miles' }]
              : [],
      }),
    )
    const history = createMemoryHistory({ initialEntries: ['/search?q=Miles'] })
    render(
      <Router history={history}>
        <Search />
      </Router>,
    )
    await act(async () => {
      vi.advanceTimersByTime(250)
    })
    expect(screen.getByRole('link', { name: 'Все треки' })).toHaveAttribute(
      'href',
      '/song?sort=title&order=ASC&filter=' +
        encodeURIComponent(JSON.stringify({ title: 'Miles' })),
    )
    expect(
      screen.getByRole('link', { name: 'Все исполнители' }),
    ).toHaveAttribute(
      'href',
      '/artist?sort=name&order=ASC&filter=' +
        encodeURIComponent(JSON.stringify({ name: 'Miles' })),
    )
  })
})
