import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { discoveryRequest } from './api'
import useDiscovery, {
  DiscoveryProvider,
  searchInput,
  searchKey,
} from './useDiscovery'

vi.mock('./api', () => ({ discoveryRequest: vi.fn() }))

const input = {
  mode: 'text',
  model: 'clap',
  text: 'warm piano',
  libraryIds: ['library-one'],
}
const running = {
  id: 'job-one',
  state: 'running',
  stage: 'Сравниваем фрагменты',
  processed: 2,
  total: 8,
}
const done = {
  id: 'job-one',
  state: 'done',
  results: [{ id: 'found-one', title: 'Night passage' }],
}

function NavigationStatus() {
  const { busy, job } = useDiscovery()
  return (
    <output data-testid="navigation-status" data-busy={busy}>
      {job.state}
    </output>
  )
}

function SearchRoute() {
  const { start, cancel, reset, job, draft, setDraft } = useDiscovery()
  return (
    <section aria-label="Discovery">
      <input
        aria-label="Description"
        value={draft.text || ''}
        onChange={(event) => {
          const text = event.target.value
          setDraft((previous) => ({ ...previous, text }))
        }}
      />
      <button onClick={() => start(input)}>Start</button>
      <button onClick={cancel}>Cancel</button>
      <button onClick={() => reset()}>Reset</button>
      <span>{job.stage}</span>
      {job.results?.map((result) => (
        <p key={result.id}>{result.title}</p>
      ))}
    </section>
  )
}

function Shell({ searchVisible = true }) {
  return (
    <DiscoveryProvider>
      <NavigationStatus />
      {searchVisible ? <SearchRoute /> : <section>Library</section>}
    </DiscoveryProvider>
  )
}

const flush = async () => {
  await act(async () => {})
}
const advance = async (ms = 1000) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}
const start = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Start' }))
  await flush()
}
const deletions = () =>
  discoveryRequest.mock.calls.filter(
    ([, options]) => options?.method === 'DELETE',
  )
const posts = () =>
  discoveryRequest.mock.calls.filter(
    ([, options]) => options?.method === 'POST',
  )

beforeEach(() => {
  vi.useFakeTimers()
  discoveryRequest.mockReset()
  discoveryRequest.mockImplementation(async (path, options = {}) => {
    if (path === '/status') return { worker: { ready: true } }
    if (options.method === 'POST') return { id: 'job-one' }
    if (options.method === 'DELETE') return { state: 'cancelled' }
    return running
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  localStorage.clear()
})

it('keeps polling while the route is absent and restores its draft and completed results', async () => {
  let completed = false
  const originalRequest = discoveryRequest.getMockImplementation()
  discoveryRequest.mockImplementation((path, options) =>
    path === '/jobs/job-one' && !options?.method
      ? Promise.resolve(completed ? done : running)
      : originalRequest(path, options),
  )
  const view = render(<Shell />)
  fireEvent.change(screen.getByRole('textbox', { name: 'Description' }), {
    target: { value: 'warm piano' },
  })
  await start()
  expect(screen.getByTestId('navigation-status')).toHaveAttribute(
    'data-busy',
    'true',
  )

  view.rerender(<Shell searchVisible={false} />)
  await advance()
  expect(screen.getByTestId('navigation-status')).toHaveTextContent('running')
  completed = true
  await advance()
  expect(screen.getByTestId('navigation-status')).toHaveTextContent('done')
  expect(screen.getByTestId('navigation-status')).toHaveAttribute(
    'data-busy',
    'false',
  )

  view.rerender(<Shell />)
  expect(screen.getByRole('textbox', { name: 'Description' })).toHaveValue(
    'warm piano',
  )
  expect(screen.getByText('Night passage')).toBeVisible()
  expect(posts()).toHaveLength(1)
  expect(deletions()).toHaveLength(0)
})

it('continues a creation response that arrives after navigation and restores progress on return', async () => {
  let finishCreate
  const originalRequest = discoveryRequest.getMockImplementation()
  discoveryRequest.mockImplementation((path, options) =>
    options?.method === 'POST'
      ? new Promise((resolve) => {
          finishCreate = resolve
        })
      : originalRequest(path, options),
  )
  const view = render(<Shell />)
  await start()
  view.rerender(<Shell searchVisible={false} />)
  await act(async () => {
    finishCreate({ id: 'job-one' })
  })
  view.rerender(<Shell />)

  expect(screen.getByText('Сравниваем фрагменты')).toBeVisible()
  expect(screen.getByTestId('navigation-status')).toHaveAttribute(
    'data-busy',
    'true',
  )
  expect(posts()).toHaveLength(1)
  expect(deletions()).toHaveLength(0)
})

it('recovers a transient polling failure without cancelling the server job or starting another', async () => {
  let polls = 0
  const originalRequest = discoveryRequest.getMockImplementation()
  discoveryRequest.mockImplementation((path, options) => {
    if (path === '/jobs/job-one' && !options?.method) {
      polls += 1
      if (polls === 2) return Promise.reject(new TypeError('Failed to fetch'))
      return Promise.resolve(polls > 2 ? done : running)
    }
    return originalRequest(path, options)
  })
  render(<Shell />)
  await start()
  await advance()
  expect(screen.getByTestId('navigation-status')).toHaveAttribute(
    'data-busy',
    'true',
  )
  expect(deletions()).toHaveLength(0)
  await advance()

  expect(screen.getByText('Night passage')).toBeVisible()
  expect(posts()).toHaveLength(1)
  expect(deletions()).toHaveLength(0)
})

it.each([401, 403, 404, 410])(
  'does not delete a remote job when polling fails with HTTP %s',
  async (status) => {
    const originalRequest = discoveryRequest.getMockImplementation()
    discoveryRequest.mockImplementation((path, options) =>
      path === '/jobs/job-one' && !options?.method
        ? Promise.reject(
            Object.assign(new Error('Search unavailable'), { status }),
          )
        : originalRequest(path, options),
    )
    render(<Shell />)
    await start()
    expect(screen.getByTestId('navigation-status')).toHaveTextContent('error')
    await advance(3000)
    expect(deletions()).toHaveLength(0)
  },
)

it('rejects results for another request without cancelling the remote job', async () => {
  const originalRequest = discoveryRequest.getMockImplementation()
  discoveryRequest.mockImplementation((path, options) =>
    path === '/jobs/job-one' && !options?.method
      ? Promise.resolve({
          ...done,
          input: { ...input, text: 'another search' },
        })
      : originalRequest(path, options),
  )
  render(<Shell />)
  await start()

  expect(screen.getByTestId('navigation-status')).toHaveTextContent('error')
  expect(screen.queryByText('Night passage')).not.toBeInTheDocument()
  expect(deletions()).toHaveLength(0)
})

it('cancels a late creation only after the explicit cancel action', async () => {
  let finishCreate
  const originalRequest = discoveryRequest.getMockImplementation()
  discoveryRequest.mockImplementation((path, options) =>
    options?.method === 'POST'
      ? new Promise((resolve) => {
          finishCreate = resolve
        })
      : originalRequest(path, options),
  )
  render(<Shell />)
  await start()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  await act(async () => {
    finishCreate({ id: 'job-one' })
  })

  expect(screen.getByTestId('navigation-status')).toHaveTextContent('cancelled')
  expect(deletions()).toEqual([
    ['/jobs/job-one', expect.objectContaining({ method: 'DELETE' })],
  ])
})

it('ignores a stale poll after explicit cancellation and a replacement search', async () => {
  let finishOldPoll
  let created = 0
  const originalRequest = discoveryRequest.getMockImplementation()
  discoveryRequest.mockImplementation((path, options) => {
    if (options?.method === 'POST')
      return Promise.resolve({ id: ++created === 1 ? 'old' : 'new' })
    if (path === '/jobs/old' && !options?.method)
      return new Promise((resolve) => {
        finishOldPoll = resolve
      })
    if (path === '/jobs/new') return Promise.resolve({ ...done, id: 'new' })
    return originalRequest(path, options)
  })
  render(<Shell />)
  await start()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  await flush()
  await start()
  await act(async () => {
    finishOldPoll({
      ...done,
      results: [{ id: 'stale', title: 'Stale result' }],
    })
  })

  expect(screen.getByText('Night passage')).toBeVisible()
  expect(screen.queryByText('Stale result')).not.toBeInTheDocument()
  expect(deletions()).toEqual([
    ['/jobs/old', expect.objectContaining({ method: 'DELETE' })],
  ])
})

it.each(['creating', 'polling'])(
  'disposes local %s without deleting remote work',
  async (phase) => {
    let finishCreate
    const originalRequest = discoveryRequest.getMockImplementation()
    if (phase === 'creating')
      discoveryRequest.mockImplementation((path, options) =>
        options?.method === 'POST'
          ? new Promise((resolve) => {
              finishCreate = resolve
            })
          : originalRequest(path, options),
      )
    const view = render(<Shell />)
    await start()
    view.unmount()
    if (finishCreate)
      await act(async () => {
        finishCreate({ id: 'job-one' })
      })
    const requestsAfterDisposal = discoveryRequest.mock.calls.length
    await advance(3000)

    expect(discoveryRequest.mock.calls).toHaveLength(requestsAfterDisposal)
    expect(deletions()).toHaveLength(0)
  },
)

it('keeps the active job through tab visibility changes and token renewal', async () => {
  localStorage.setItem('token', 'first-token')
  const view = render(<Shell />)
  await start()
  fireEvent(document, new Event('visibilitychange'))
  localStorage.setItem('token', 'renewed-token')
  view.rerender(<Shell />)
  await advance()

  expect(screen.getByTestId('navigation-status')).toHaveAttribute(
    'data-busy',
    'true',
  )
  expect(posts()).toHaveLength(1)
  expect(deletions()).toHaveLength(0)
})

it('does not clear or cancel an active search when reset is called', async () => {
  render(<Shell />)
  await start()
  fireEvent.click(screen.getByRole('button', { name: 'Reset' }))
  await advance()

  expect(screen.getByTestId('navigation-status')).toHaveTextContent('running')
  expect(screen.getByTestId('navigation-status')).toHaveAttribute(
    'data-busy',
    'true',
  )
  expect(screen.getByText('Сравниваем фрагменты')).toBeVisible()
  expect(posts()).toHaveLength(1)
  expect(deletions()).toHaveLength(0)
})

it('detaches the exact fragment from a mutable request and includes it in search identity', () => {
  const request = {
    mode: 'track',
    model: 'hybrid',
    referenceId: 'source',
    fragment: { startSeconds: 80.25, endSeconds: 105.5 },
  }
  const snapshot = searchInput(request)
  const key = searchKey(request)
  request.fragment.startSeconds = 20
  expect(snapshot.fragment).toEqual({ startSeconds: 80.25, endSeconds: 105.5 })
  expect(searchKey(request)).not.toBe(key)
  expect(searchKey({ ...request, fragment: undefined })).not.toBe(key)
  expect(searchInput({ ...request, mode: 'text' })).not.toHaveProperty(
    'fragment',
  )
})

it.each(['missing', 'different'])(
  'rejects a server response with %s fragment confirmation',
  async (confirmation) => {
    const request = {
      mode: 'track',
      model: 'clap',
      referenceId: 'source',
      fragment: { startSeconds: 80, endSeconds: 105 },
    }
    function FragmentRoute() {
      const { start, job } = useDiscovery()
      return (
        <>
          <button onClick={() => start(request)}>Fragment search</button>
          <output>{job.state}</output>
        </>
      )
    }
    const fallback = discoveryRequest.getMockImplementation()
    discoveryRequest.mockImplementation((path, options) =>
      path === '/jobs/job-one' && !options?.method
        ? Promise.resolve({
            ...done,
            reference: { id: 'source' },
            ...(confirmation === 'different'
              ? {
                  input: {
                    ...request,
                    fragment: { startSeconds: 20, endSeconds: 45 },
                  },
                }
              : {}),
          })
        : fallback(path, options),
    )
    render(
      <DiscoveryProvider>
        <FragmentRoute />
      </DiscoveryProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Fragment search' }))
    await flush()
    expect(screen.getByRole('status')).toHaveTextContent('error')
  },
)
