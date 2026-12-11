import { LuCheck, LuListChecks } from 'react-icons/lu'

export function SongSelectionBar({
  selecting,
  selectedIds,
  ids,
  data,
  onSelect,
  onStart,
  onFinish,
  total,
}) {
  const available = ids.filter((id) => !data[id]?.missing)
  const allSelected =
    available.length > 0 && available.every((id) => selectedIds.includes(id))
  return (
    <div className={`music-selection-bar ${selecting ? 'is-selecting' : ''}`}>
      <span aria-live="polite">
        {selecting
          ? `Выбрано: ${selectedIds.length}`
          : `${(total ?? ids.length).toLocaleString('ru-RU')} треков`}
      </span>
      <div>
        {selecting ? (
          <>
            <button
              onClick={() =>
                onSelect(
                  allSelected
                    ? selectedIds.filter((id) => !available.includes(id))
                    : [...new Set([...selectedIds, ...available])],
                )
              }
              disabled={!available.length}
            >
              <LuListChecks />
              {allSelected ? 'Снять выбор страницы' : 'Выбрать страницу'}
            </button>
            <button className="music-selection-done" onClick={onFinish}>
              <LuCheck />
              Готово
            </button>
          </>
        ) : (
          <button onClick={onStart}>
            <LuListChecks />
            Выбрать
          </button>
        )}
      </div>
    </div>
  )
}
