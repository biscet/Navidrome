// React wiring for the playback device bridge. Connects the singleton
// playbackClient to the auth session, the local player (via the transport
// passed in from PlaybackProvider) and the redux store. Must be rendered
// inside <Provider> and given the local transport as `local`.
import { useEffect, useRef } from 'react'
import { useDispatch, useSelector } from 'react-redux'
import { playbackClient } from './client'
import { COMMANDS } from './protocol'
import {
  PBC_CONNECTED,
  PBC_DISCONNECTED,
  PBC_SELF,
  PBC_DEVICES,
  PBC_STATE,
  PBC_ACTIVE_STOPPED,
} from './reducer'
import { buildState, createCommandApplier } from './localPlayer'
import { fetchTracks } from './fetchTracks'

export function usePlaybackBridge(local, session) {
  const dispatch = useDispatch()
  const connected = useSelector((root) => root.playbackBridge?.connected)

  // Always read the freshest local transport (it changes every render).
  const localRef = useRef(local)
  localRef.current = local

  // Wire the socket listeners exactly once.
  useEffect(() => {
    const applier = createCommandApplier({
      getTransport: () => localRef.current,
      dispatch,
      fetchTracks,
    })
    const handlers = {}
    for (const name of Object.values(COMMANDS)) {
      handlers[name] = (args) => applier(name, args)
    }
    playbackClient.setCommandHandlers(handlers)
    playbackClient.setReporter(() =>
      buildState({
        state: localRef.current?.state,
        media: localRef.current?.media,
        current: localRef.current?.current,
      }),
    )

    const offs = [
      playbackClient.on('open', () => dispatch({ type: PBC_CONNECTED })),
      playbackClient.on('close', () => dispatch({ type: PBC_DISCONNECTED })),
      playbackClient.on('self', (id, name) =>
        dispatch({ type: PBC_SELF, id, name }),
      ),
      playbackClient.on('devices', (devices, activeDeviceId, activeOnline, rev) =>
        dispatch({
          type: PBC_DEVICES,
          devices,
          activeDeviceId,
          activeOnline,
          rev,
        }),
      ),
      playbackClient.on('state', (state, deviceId, rev, at) =>
        dispatch(
          state
            ? { type: PBC_STATE, state, deviceId, rev, at }
            : { type: PBC_ACTIVE_STOPPED, rev },
        ),
      ),
      playbackClient.on('command', (env) => playbackClient.handleCommand(env)),
    ]
    return () => offs.forEach((off) => off())
  }, [dispatch])

  // A background tab may still be playing. Only tear down the connection
  // when the page leaves or the account changes, and restore it from bfcache.
  useEffect(() => {
    if (!session) return
    const connect = () => playbackClient.connect()
    const disconnect = () => playbackClient.disconnect()
    const onVisible = () => {
      if (document.visibilityState === 'visible') connect()
    }
    connect()
    window.addEventListener('pagehide', disconnect)
    window.addEventListener('pageshow', connect)
    window.addEventListener('online', connect)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('pagehide', disconnect)
      window.removeEventListener('pageshow', connect)
      window.removeEventListener('online', connect)
      document.removeEventListener('visibilitychange', onVisible)
      disconnect()
    }
  }, [session])

  useEffect(() => {
    playbackClient.reportState()
  }, [local.media.paused, local.media.waiting, local.media.error, local.current?.uuid])

  return connected
}
