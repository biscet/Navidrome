import useDiscovery from '../discovery/useDiscovery'
import './discoveryActivity.css'

export default function DiscoveryActivity() {
  const state = useDiscovery()?.job?.state
  const busy = state === 'queued' || state === 'running'
  if (!busy && state !== 'done') return null

  const label = busy ? 'Исследование выполняется' : 'Исследование завершено'

  return (
    <span
      className={`music-discovery-activity ${busy ? 'is-running' : 'is-done'}`}
      role="status"
      aria-label={label}
      title={label}
    />
  )
}
