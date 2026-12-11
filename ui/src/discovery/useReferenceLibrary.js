import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'

const pageSize = 8
const cacheLimit = 12
const emptySongs = []
const loadError = 'Не удалось загрузить песни из медиатеки.'

// Keep the displayed page intact until its replacement is ready. The requested
// page and displayed page are separate so old rows are never labelled as new.
export default function useReferenceLibrary({ provider, libraries, selected }) {
  const libraryKey = JSON.stringify(libraries)
  const [state, setState] = useState(() => ({
    libraryKey,
    query: '',
    page: 1,
    debounce: false,
    attempt: 0,
    snapshot: null,
    settled: null,
  }))
  const cache = useRef({ provider, pages: new Map() })
  if (cache.current.provider !== provider)
    cache.current = { provider, pages: new Map() }

  const libraryChanged = state.libraryKey !== libraryKey
  const page = libraryChanged ? 1 : state.page
  const attempt = libraryChanged ? state.attempt + 1 : state.attempt
  const debounce = !libraryChanged && state.debounce
  const query = state.query
  const requestKey = JSON.stringify([libraryKey, query.trim(), page])
  const token = JSON.stringify([requestKey, attempt])
  const paused = !!selected
  const settled =
    state.settled?.provider === provider && state.settled.token === token
      ? state.settled
      : null
  const settledError = settled?.error || ''
  const cached = cache.current.pages.get(requestKey)

  // Deriving page/loading below already prevents one stale render on a library
  // switch; this also resets the controls before the browser paints.
  useLayoutEffect(() => {
    if (!libraryChanged) return
    setState((previous) => ({
      ...previous,
      libraryKey,
      page: 1,
      attempt: previous.attempt + 1,
      debounce: false,
    }))
  }, [libraryChanged, libraryKey])

  useLayoutEffect(() => {
    if (cached && state.snapshot !== cached)
      setState((previous) => ({ ...previous, snapshot: cached }))
  }, [cached, state.snapshot])

  const setQuery = useCallback(
    (value) => {
      setState((previous) => ({
        ...previous,
        libraryKey,
        query: typeof value === 'function' ? value(previous.query) : value,
        page: 1,
        attempt: previous.attempt + 1,
        debounce: true,
      }))
    },
    [libraryKey],
  )

  const setPage = useCallback(
    (value) => {
      setState((previous) => {
        const current = previous.libraryKey === libraryKey ? previous.page : 1
        const next = typeof value === 'function' ? value(current) : value
        return {
          ...previous,
          libraryKey,
          page: Math.max(1, next),
          attempt: previous.attempt + 1,
          debounce: false,
        }
      })
    },
    [libraryKey],
  )

  const retry = useCallback(() => {
    cache.current.pages.delete(requestKey)
    setState((previous) => ({
      ...previous,
      libraryKey,
      page,
      attempt: attempt + 1,
      debounce: false,
    }))
  }, [requestKey, libraryKey, page, attempt])

  useEffect(() => {
    if (paused || settledError || cache.current.pages.has(requestKey))
      return undefined
    let active = true
    const [scope, title, requestedPage] = JSON.parse(requestKey)
    const requestedLibraries = JSON.parse(scope)
    const load = async () => {
      try {
        const { data, total: count } = await provider.getList('song', {
          pagination: { page: requestedPage, perPage: pageSize },
          sort: { field: 'title', order: 'ASC' },
          filter: {
            ...(title ? { title } : {}),
            ...(requestedLibraries.length
              ? { library_id: requestedLibraries }
              : {}),
          },
        })
        if (!active) return
        const snapshot = {
          provider,
          key: requestKey,
          libraryKey: scope,
          songs: data.filter((song) => !song.missing),
          page: requestedPage,
          total: Number.isFinite(count) ? count : null,
          hasMore: Number.isFinite(count)
            ? requestedPage * pageSize < count
            : data.length === pageSize,
        }
        const pages = cache.current.pages
        pages.delete(requestKey)
        pages.set(requestKey, snapshot)
        while (pages.size > cacheLimit) pages.delete(pages.keys().next().value)
        setState((previous) => ({
          ...previous,
          snapshot,
          settled: { token, provider, error: '' },
        }))
      } catch {
        if (active)
          setState((previous) => ({
            ...previous,
            settled: { token, provider, error: loadError },
          }))
      }
    }
    const timer = debounce ? window.setTimeout(load, 250) : null
    if (!debounce) load()
    return () => {
      active = false
      if (timer !== null) window.clearTimeout(timer)
    }
  }, [provider, requestKey, token, paused, debounce, settledError])

  const previous = state.snapshot
  const snapshot =
    cached ||
    (previous?.provider === provider && previous.libraryKey === libraryKey
      ? previous
      : null)
  const error = cached ? '' : settled?.error || ''
  const loading = !paused && !cached && !settled

  return {
    query,
    setQuery,
    page,
    setPage,
    songs: snapshot?.songs || emptySongs,
    total: snapshot?.total ?? null,
    hasMore: snapshot?.hasMore || false,
    displayedPage: snapshot?.page || page,
    loadedKey: snapshot?.key || null,
    loading,
    error,
    stale: snapshot?.key !== requestKey || !!error,
    retry,
  }
}
