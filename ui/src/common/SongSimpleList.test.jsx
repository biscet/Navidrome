import React from 'react'
import { render, fireEvent, screen } from '@testing-library/react'
import { SongSimpleList } from './SongSimpleList'

const mocks = vi.hoisted(() => ({
  play: vi.fn(),
  select: vi.fn(),
  toggle: vi.fn(),
}))
vi.mock('./useSourcePlayback', () => ({ useSourcePlayback: () => mocks.play }))
vi.mock('./index', () => ({
  DurationField: () => null,
  SongContextMenu: () => null,
  RatingField: () => null,
}))
vi.mock('../config', () => ({ default: {} }))
vi.mock('react-admin', () => ({
  sanitizeListRestProps: () => ({}),
  useListContext: () => ({ resource: 'song', onSelect: mocks.select }),
}))

describe('mobile song selection across viewport changes', () => {
  beforeEach(() => vi.clearAllMocks())
  const props = {
    data: {
      one: { id: 'one', title: 'One' },
      two: { id: 'two', title: 'Two' },
    },
    ids: ['one', 'two'],
    total: 2,
    selectedIds: ['one'],
    onToggleItem: mocks.toggle,
  }

  it('keeps an inherited desktop selection in selection mode and permits finishing it', () => {
    render(<SongSimpleList {...props} hasBulkActions />)
    expect(screen.getByLabelText('Выбрать One')).toBeChecked()
    fireEvent.click(screen.getByText('Two'))
    expect(mocks.toggle).toHaveBeenCalledWith('two')
    expect(mocks.play).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Готово' }))
    expect(mocks.select).toHaveBeenCalledWith([])
  })

  it('does not expose selection controls on a readonly list, even with stale selected ids', () => {
    render(<SongSimpleList {...props} hasBulkActions={false} />)
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
    fireEvent.click(screen.getByText('Two'))
    expect(mocks.play).toHaveBeenCalledWith('two')
    expect(mocks.toggle).not.toHaveBeenCalled()
  })
})
