import { useCallback, useEffect, useRef, useState } from 'react'
import { discoveryRequest } from './api'

export default function useFeedback() {
  const [entries, setEntries] = useState({})
  const [revision, setRevision] = useState(0)
  const pending = useRef(new Set())
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const submit = useCallback(async (trackId, rating, jobId) => {
    if (pending.current.has(trackId)) return false
    pending.current.add(trackId)
    setEntries((previous) => ({
      ...previous,
      [trackId]: { ...previous[trackId], pending: true, error: '' },
    }))
    try {
      const saved = await discoveryRequest('/feedback', {
        method: 'POST',
        body: JSON.stringify({ trackId, rating, ...(jobId ? { jobId } : {}) }),
      })
      if (!saved.ok || saved.rating !== rating)
        throw new Error('Оценка не сохранена. Попробуйте ещё раз.')
      if (mounted.current) {
        setEntries((previous) => ({
          ...previous,
          [trackId]: { rating: saved.rating, pending: false, error: '' },
        }))
        setRevision((previous) => previous + 1)
      }
      return true
    } catch (error) {
      if (mounted.current)
        setEntries((previous) => ({
          ...previous,
          [trackId]: {
            ...previous[trackId],
            pending: false,
            error: error.message,
          },
        }))
      return false
    } finally {
      pending.current.delete(trackId)
    }
  }, [])

  return { entries, submit, revision }
}
