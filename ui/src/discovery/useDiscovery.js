import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react'
import { discoveryRequest } from './api'
import { defaultSearchOptions } from './searchOptions'
import useFeedback from './useFeedback'

const idle = { state: 'idle', results: [], warnings: [] }
const terminal = new Set(['done', 'error', 'cancelled'])
const DiscoveryContext = createContext(null)
const initialDraft = () => ({
  tab: 'search',
  mode: 'text',
  text: '',
  model: 'hybrid',
  textModel: 'clap',
  depth: 'balanced',
  options: { ...defaultSearchOptions },
  reference: null,
  fragmentEnabled: false,
  fragment: null,
  catalogQuery: '',
  sound: { mood: '', tempo: '', instrument: '', vocals: '' },
  view: 'grid',
})

// Keep the inputs that identify a search, without retaining its credentials.
export const searchInput = (request) => ({
  mode: request.mode,
  model: request.model,
  depth: request.depth || 'balanced',
  libraryIds: [...(request.libraryIds || [])].map(String).sort(),
  preferences: {
    genre: request.preferences?.genre || request.catalogQuery || '',
    mood: request.preferences?.mood || '',
    tempo: request.preferences?.tempo || '',
    instrument: request.preferences?.instrument || '',
    vocals: request.preferences?.vocals || '',
  },
  options: {
    excludeKnown:
      request.options?.excludeKnown ?? defaultSearchOptions.excludeKnown,
    excludeSeen:
      request.options?.excludeSeen ?? defaultSearchOptions.excludeSeen,
    diversity: request.options?.diversity || defaultSearchOptions.diversity,
  },
  ...(request.mode === 'track'
    ? {
        referenceId: request.referenceId,
        ...(request.fragment
          ? {
              fragment: {
                startSeconds: request.fragment.startSeconds,
                endSeconds: request.fragment.endSeconds,
              },
            }
          : {}),
      }
    : { text: request.text || '' }),
  ...(request.catalogQuery ? { catalogQuery: request.catalogQuery } : {}),
})
export const searchKey = (request) => JSON.stringify(searchInput(request))

const pause = (signal) =>
  new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, 1000)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
  })

function useDiscoveryController() {
  const [status, setStatus] = useState(null)
  const [statusError, setStatusError] = useState('')
  const [retry, setRetry] = useState(0)
  const [job, setJob] = useState(idle)
  const [draft, setDraft] = useState(initialDraft)
  const feedback = useFeedback()
  const operation = useRef(null)
  const revision = useRef(0)
  const mounted = useRef(true)

  useEffect(() => {
    const controller = new AbortController()
    setStatus(null)
    setStatusError('')
    discoveryRequest('/status', { signal: controller.signal })
      .then((next) => {
        if (!controller.signal.aborted) setStatus(next)
      })
      .catch((error) => {
        if (!controller.signal.aborted) setStatusError(error.message)
      })
    return () => controller.abort()
  }, [retry])

  const stop = useCallback(() => {
    const current = operation.current
    if (!current) return
    operation.current = null
    current.cancelled = true
    current.controller.abort()
    if (current.id)
      return discoveryRequest(`/jobs/${encodeURIComponent(current.id)}`, {
        method: 'DELETE',
        keepalive: true,
      })
  }, [])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      // Leaving the application releases polling, never the server's work.
      operation.current?.controller.abort()
    }
  }, [])

  const start = useCallback(async (request) => {
    if (operation.current) return
    revision.current += 1
    const current = {
      id: null,
      cancelled: false,
      controller: new AbortController(),
      input: searchInput(request),
    }
    operation.current = current
    setJob({
      ...idle,
      input: current.input,
      state: 'queued',
      stage: 'Отправляем запрос…',
    })
    try {
      // Explicit cancellation can happen before the server assigns an id.
      const created = await discoveryRequest('/jobs', {
        method: 'POST',
        body: JSON.stringify(request),
      })
      if (!created.id)
        throw new Error('Сервис не вернул номер поиска. Повторите запрос.')
      current.id = created.id
      if (current.cancelled) {
        await discoveryRequest(`/jobs/${encodeURIComponent(created.id)}`, {
          method: 'DELETE',
          keepalive: true,
        })
        return
      }
      if (!mounted.current) return
      while (!current.cancelled) {
        let next
        try {
          next = await discoveryRequest(
            `/jobs/${encodeURIComponent(created.id)}`,
            { signal: current.controller.signal },
          )
        } catch (error) {
          if (current.cancelled || !mounted.current) return
          if ([401, 403, 404, 410].includes(error.status)) throw error
          // A connection failure says nothing about the running job. Keep its
          // id and retry, including when a background browser tab wakes up.
          setJob((previous) => ({
            ...previous,
            stage: 'Восстанавливаем связь с поиском…',
          }))
          await pause(current.controller.signal)
          continue
        }
        if (current.cancelled || !mounted.current) return
        if (
          (current.input.fragment && !next.input?.fragment) ||
          (next.input && searchKey(next.input) !== searchKey(current.input)) ||
          (next.model && next.model !== current.input.model) ||
          (current.input.mode === 'track' &&
            ((next.reference &&
              next.reference.id !== current.input.referenceId) ||
              (next.state === 'done' && !next.reference?.id)))
        )
          throw new Error(
            'Сервис вернул результаты для другого запроса или не подтвердил выбранный трек. Повторите поиск.',
          )
        setJob({ ...idle, ...next, input: current.input })
        if (terminal.has(next.state)) {
          operation.current = null
          if (next.state === 'done')
            discoveryRequest('/status', { signal: current.controller.signal })
              .then((value) => {
                if (mounted.current && !current.cancelled) setStatus(value)
              })
              .catch(() => {})
          return
        }
        await pause(current.controller.signal)
      }
    } catch (error) {
      if (!current.cancelled && mounted.current) {
        operation.current = null
        setJob({
          ...idle,
          input: current.input,
          state: 'error',
          error: error.message,
        })
      }
    }
  }, [])

  const cancel = useCallback(async () => {
    const cancellation = ++revision.current
    setJob({ ...idle, state: 'cancelled' })
    try {
      await stop()
    } catch {
      if (mounted.current && revision.current === cancellation)
        setJob({
          ...idle,
          state: 'cancelled',
          warnings: [
            'Поиск остановлен в приложении. Сервер не подтвердил отмену; задача может ещё выполняться.',
          ],
        })
    }
  }, [stop])

  const reset = useCallback(() => {
    if (operation.current) return
    revision.current += 1
    setJob(idle)
  }, [])

  return {
    status,
    statusError,
    refreshStatus: () => setRetry((value) => value + 1),
    job,
    busy: ['queued', 'running'].includes(job.state),
    start,
    cancel,
    reset,
    draft,
    setDraft,
    feedback,
  }
}

// One controller belongs to the authenticated shell; routes only consume it.
export function DiscoveryProvider({ children }) {
  const value = useDiscoveryController()
  return createElement(DiscoveryContext.Provider, { value }, children)
}

export default function useDiscovery() {
  return useContext(DiscoveryContext)
}

export function useDiscoveryField(name) {
  const { draft, setDraft } = useDiscovery()
  const setValue = useCallback(
    (value) =>
      setDraft((previous) => ({
        ...previous,
        [name]: typeof value === 'function' ? value(previous[name]) : value,
      })),
    [name, setDraft],
  )
  return [draft[name], setValue]
}
