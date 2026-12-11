import React from 'react'
import { render, fireEvent, screen } from '@testing-library/react'
import { SongDatagridRow } from './SongDatagrid'

const dragOptions = vi.hoisted(() => [])
vi.mock('react-dnd', () => ({
  useDrag: (factory) => {
    dragOptions.push(factory())
    return [{}, () => {}]
  },
}))
vi.mock('../common', () => ({ AlbumContextMenu: () => null }))
vi.mock('./useSourcePlayback', () => ({ useSourcePlayback: () => vi.fn() }))
vi.mock('react-admin', async (importOriginal) => {
  const original = await importOriginal()
  const { forwardRef } = await import('react')
  return {
    ...original,
    PureDatagridRow: forwardRef(function TestRow(
      { record, onClick, onDoubleClick, onKeyDown, tabIndex, selected },
      ref,
    ) {
      return (
        <tr
          ref={ref}
          onClick={onClick}
          onDoubleClick={onDoubleClick}
          onKeyDown={onKeyDown}
          tabIndex={tabIndex}
          aria-selected={selected}
        >
          <td>
            <span>{record.title}</span>
            <button>Меню</button>
            <a href="/album">Альбом</a>
          </td>
        </tr>
      )
    }),
  }
})

describe('song row activation', () => {
  const click = vi.fn()
  const play = vi.fn()
  const renderRow = (record = { id: 'one', title: 'Song' }) =>
    render(
      <table>
        <tbody>
          <SongDatagridRow
            record={record}
            firstTracksOfDiscs={new Set()}
            onSongClick={click}
            onSongPlay={play}
            selectedDragIds={['one', 'two']}
            selected
          />
        </tbody>
      </table>,
    )
  beforeEach(() => {
    vi.clearAllMocks()
    dragOptions.length = 0
  })

  it('selects on click and plays on double click or Enter, without treating nested controls as playback', () => {
    renderRow()
    fireEvent.click(screen.getByText('Song'))
    expect(click).toHaveBeenCalledWith('one', expect.anything())
    expect(play).not.toHaveBeenCalled()
    fireEvent.doubleClick(screen.getByText('Song'))
    fireEvent.keyDown(screen.getByRole('row'), { key: 'Enter' })
    expect(play).toHaveBeenCalledTimes(2)
    fireEvent.doubleClick(screen.getByRole('button'))
    fireEvent.keyDown(screen.getByRole('link'), { key: 'Enter' })
    expect(play).toHaveBeenCalledTimes(2)
  })

  it('drags the selected tracks and suppresses the click immediately after dropping', () => {
    renderRow()
    const songDrag = dragOptions.at(-1)
    expect(songDrag.item()).toEqual({ ids: ['one', 'two'] })
    fireEvent.click(screen.getByText('Song'))
    songDrag.end()
    fireEvent.click(screen.getByText('Song'))
    fireEvent.doubleClick(screen.getByText('Song'))
    expect(click).not.toHaveBeenCalled()
    expect(play).not.toHaveBeenCalled()
  })

  it('does not select or play a missing file', () => {
    renderRow({ id: 'one', title: 'Missing', missing: true })
    fireEvent.click(screen.getByText('Missing'))
    fireEvent.doubleClick(screen.getByText('Missing'))
    fireEvent.keyDown(screen.getByRole('row'), { key: 'Enter' })
    expect(click).not.toHaveBeenCalled()
    expect(play).not.toHaveBeenCalled()
  })

  it('keeps Space selection from bubbling into the global playback shortcut', () => {
    const globalKey = vi.fn()
    document.addEventListener('keydown', globalKey)
    renderRow()
    fireEvent.keyDown(screen.getByRole('row'), { key: ' ' })
    expect(click).toHaveBeenCalledWith(
      'one',
      expect.objectContaining({ ctrlKey: true }),
    )
    expect(globalKey).not.toHaveBeenCalled()
    document.removeEventListener('keydown', globalKey)
  })
})
