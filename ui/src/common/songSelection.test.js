import { isSongRowAction, selectSongRows } from './songSelection'

describe('song selection', () => {
  const base = { ids: ['a', 'b', 'c', 'd'], selectedIds: ['a'], anchor: 'a' }
  it('replaces a selection on plain click, toggles with Cmd/Ctrl, and extends with Shift', () => {
    expect(selectSongRows({ ...base, id: 'c' })).toEqual(['c'])
    expect(selectSongRows({ ...base, id: 'c', metaKey: true })).toEqual([
      'a',
      'c',
    ])
    expect(selectSongRows({ ...base, id: 'a', ctrlKey: true })).toEqual([])
    expect(selectSongRows({ ...base, id: 'c', shiftKey: true })).toEqual([
      'a',
      'b',
      'c',
    ])
    expect(
      selectSongRows({
        ...base,
        selectedIds: ['d'],
        id: 'b',
        shiftKey: true,
        ctrlKey: true,
      }),
    ).toEqual(['d', 'a', 'b'])
  })

  it('does not turn nested buttons, menus, checkboxes or links into a row action', () => {
    for (const html of [
      '<button><svg></svg></button>',
      '<a href="/album"><span>Album</span></a>',
      '<input type="checkbox">',
      '<span role="menuitem"><span>Queue</span></span>',
    ]) {
      const container = document.createElement('div')
      container.innerHTML = html
      expect(
        isSongRowAction({
          target: container.querySelector('svg, input, span'),
        }),
      ).toBe(true)
    }
    const title = document.createElement('span')
    expect(isSongRowAction({ target: title })).toBe(false)
  })
})
