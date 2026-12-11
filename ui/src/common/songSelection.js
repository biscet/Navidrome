export const isSongRowAction = (event) =>
  !!event.target?.closest?.(
    'a, button, input, [role="button"], [role="menuitem"], [data-song-action]',
  )

export const selectSongRows = ({
  ids,
  selectedIds,
  id,
  anchor,
  shiftKey,
  metaKey,
  ctrlKey,
}) => {
  const additive = metaKey || ctrlKey
  if (shiftKey && ids.includes(anchor)) {
    const start = ids.indexOf(anchor)
    const end = ids.indexOf(id)
    const range = ids.slice(Math.min(start, end), Math.max(start, end) + 1)
    return additive ? [...new Set([...selectedIds, ...range])] : range
  }
  if (additive) {
    return selectedIds.includes(id)
      ? selectedIds.filter((value) => value !== id)
      : [...selectedIds, id]
  }
  return [id]
}
