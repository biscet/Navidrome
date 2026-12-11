import { baseUrl } from '../utils/urls'

export const discoveryHeaders = () => ({
  'X-ND-Authorization': `Bearer ${localStorage.getItem('token') || ''}`,
})

export async function discoveryRequest(path, options = {}) {
  const response = await fetch(baseUrl(`/api/discovery${path}`), {
    ...options,
    headers: {
      ...discoveryHeaders(),
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
  })
  if (!response.ok) {
    let detail
    try {
      detail = await response.json()
    } catch {
      // A proxy error can return HTML instead of JSON.
    }
    const error = new Error(
      detail?.error ||
        (response.status === 401 || response.status === 403
          ? 'Сессия истекла. Войдите в Navidrome ещё раз.'
          : 'Сервис поиска недоступен. Повторите запрос чуть позже.'),
    )
    error.status = response.status
    throw error
  }
  return response.status === 204 ? {} : response.json()
}

export const subsonicCredentials = () => ({
  u: localStorage.getItem('username'),
  t: localStorage.getItem('subsonic-token'),
  s: localStorage.getItem('subsonic-salt'),
})

// Never send the session header to an external preview origin.
export function previewEndpoint(path) {
  if (typeof path !== 'string') throw new Error('Превью недоступно.')
  const expected = new URL(baseUrl('/api/discovery/preview/'), location.href)
  const resolved = new URL(path, location.href)
  if (
    resolved.origin !== expected.origin ||
    !resolved.pathname.startsWith(expected.pathname) ||
    resolved.username ||
    resolved.password
  )
    throw new Error('Превью недоступно.')
  return resolved.href
}

export async function previewBlob(path, signal) {
  const response = await fetch(previewEndpoint(path), {
    headers: discoveryHeaders(),
    signal,
  })
  if (!response.ok) throw new Error('Не удалось загрузить превью.')
  const limit = 8 * 1024 * 1024
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw new Error('Превью слишком большое. Откройте трек на сайте источника.')
  }
  if (!response.body?.getReader) {
    const blob = await response.blob()
    if (blob.size > limit) throw new Error('Превью слишком большое.')
    return blob
  }
  const reader = response.body.getReader()
  const chunks = []
  let size = 0
  try {
    let part = await reader.read()
    while (!part.done) {
      const { value } = part
      size += value.byteLength
      if (size > limit) {
        await reader.cancel()
        throw new Error(
          'Превью слишком большое. Откройте трек на сайте источника.',
        )
      }
      chunks.push(value)
      part = await reader.read()
    }
  } finally {
    reader.releaseLock()
  }
  return new Blob(chunks, {
    type: response.headers.get('content-type') || 'audio/mpeg',
  })
}

export function externalLink(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:'
      ? url.href
      : null
  } catch {
    return null
  }
}
