// Redux slice for the playback device bridge (Spotify-Connect-like).
export const PBC_CONNECTED = 'PBC_CONNECTED'
export const PBC_DISCONNECTED = 'PBC_DISCONNECTED'
export const PBC_SELF = 'PBC_SELF'
export const PBC_DEVICES = 'PBC_DEVICES'
export const PBC_STATE = 'PBC_STATE'
export const PBC_ACTIVE_STOPPED = 'PBC_ACTIVE_STOPPED'
export const PBC_SELECT_REMOTE = 'PBC_SELECT_REMOTE'
export const PBC_SELECT_LOCAL = 'PBC_SELECT_LOCAL'

export const initialState = {
  connected: false,
  selfId: null,
  selfName: '',
  devices: [],
  activeDeviceId: null,
  activeOnline: false,
  // state of each device, keyed by device id; only the active one is shown.
  states: {},
  rev: 0,
  // the device this UI controls when not controlling locally.
  remoteDeviceId: null,
}

export const devicesReducer = (state = initialState, action = {}) => {
  switch (action.type) {
    case PBC_CONNECTED:
      return { ...state, connected: true }
    case PBC_DISCONNECTED:
      return {
        ...initialState,
        selfId: state.selfId,
        selfName: state.selfName,
      }
    case PBC_SELF:
      return { ...state, selfId: action.id, selfName: action.name }
    case PBC_DEVICES: {
      const devices = action.devices || []
      // Deselect a remote device that no longer exists.
      const remoteStillHere =
        state.remoteDeviceId &&
        devices.some((d) => d.id === state.remoteDeviceId)
      return {
        ...state,
        devices,
        activeDeviceId: action.activeDeviceId || null,
        activeOnline: !!action.activeOnline,
        rev: action.rev ?? state.rev,
        remoteDeviceId: remoteStillHere ? state.remoteDeviceId : null,
      }
    }
    case PBC_STATE: {
      const states = { ...state.states }
      if (action.deviceId) {
        states[action.deviceId] = {
          ...(states[action.deviceId] || {}),
          ...action.state,
          positionAt: action.at,
        }
      }
      return { ...state, states, rev: action.rev ?? state.rev }
    }
    case PBC_ACTIVE_STOPPED: {
      const states = { ...state.states }
      if (state.activeDeviceId) {
        states[state.activeDeviceId] = { ...states[state.activeDeviceId], status: 'stopped' }
      }
      return { ...state, states, activeDeviceId: null, activeOnline: false }
    }
    case PBC_SELECT_REMOTE:
      return { ...state, remoteDeviceId: action.deviceId || null }
    case PBC_SELECT_LOCAL:
      return { ...state, remoteDeviceId: null }
    default:
      return state
  }
}

// The state of the active device, or null.
export const activeState = (state) =>
  state.activeDeviceId ? state.states[state.activeDeviceId] || null : null

// The state of the selected remote device (the one we control), or null.
export const remoteState = (state) =>
  state.remoteDeviceId ? state.states[state.remoteDeviceId] || null : null
