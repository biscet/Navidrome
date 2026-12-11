import { describe, expect, it } from 'vitest'
import {
  devicesReducer,
  initialState,
  PBC_CONNECTED,
  PBC_DEVICES,
  PBC_DISCONNECTED,
  PBC_ACTIVE_STOPPED,
  PBC_SELECT_REMOTE,
  PBC_SELECT_LOCAL,
  PBC_SELF,
  PBC_STATE,
  activeState,
  remoteState,
} from './reducer'

describe('devicesReducer', () => {
  it('starts disconnected with no devices', () => {
    const state = devicesReducer(undefined, { type: '@@init' })
    expect(state.connected).toBe(false)
    expect(state.devices).toEqual([])
  })

  it('tracks connection and self identity', () => {
    let s = devicesReducer(initialState, { type: PBC_CONNECTED })
    expect(s.connected).toBe(true)
    s = devicesReducer(s, { type: PBC_SELF, id: 'me', name: 'macOS · Chrome' })
    expect(s.selfId).toBe('me')
    expect(s.selfName).toBe('macOS · Chrome')
  })

  it('stores the device list and active pointer', () => {
    const s = devicesReducer(initialState, {
      type: PBC_DEVICES,
      devices: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }],
      activeDeviceId: 'a',
      activeOnline: true,
      rev: 3,
    })
    expect(s.devices).toHaveLength(2)
    expect(s.activeDeviceId).toBe('a')
    expect(s.activeOnline).toBe(true)
    expect(s.rev).toBe(3)
  })

  it('merges a device state keyed by id with the arrival time', () => {
    const withDevices = devicesReducer(initialState, {
      type: PBC_DEVICES,
      devices: [{ id: 'a', name: 'A' }],
      activeDeviceId: 'a',
      activeOnline: true,
      rev: 1,
    })
    const s = devicesReducer(withDevices, {
      type: PBC_STATE,
      state: { status: 'playing', position: 10, track: { trackId: 't' } },
      deviceId: 'a',
      rev: 2,
      at: 1234,
    })
    expect(s.states.a.status).toBe('playing')
    expect(s.states.a.positionAt).toBe(1234)
    expect(activeState(s).position).toBe(10)
  })

  it('deselects a remote device that disappears from the list', () => {
    let s = devicesReducer(initialState, {
      type: PBC_DEVICES,
      devices: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }],
      activeDeviceId: 'a',
      activeOnline: true,
    })
    s = devicesReducer(s, { type: PBC_SELECT_REMOTE, deviceId: 'b' })
    expect(s.remoteDeviceId).toBe('b')
    // b leaves.
    s = devicesReducer(s, {
      type: PBC_DEVICES,
      devices: [{ id: 'a', name: 'A' }],
      activeDeviceId: 'a',
      activeOnline: true,
    })
    expect(s.remoteDeviceId).toBeNull()
  })

  it('selects and clears the local device', () => {
    let s = devicesReducer(initialState, { type: PBC_SELECT_REMOTE, deviceId: 'a' })
    expect(remoteState(s)).toBeNull()
    s = devicesReducer(s, { type: PBC_SELECT_LOCAL })
    expect(s.remoteDeviceId).toBeNull()
  })

  it('marks the active device stopped and clears the pointer', () => {
    let s = devicesReducer(initialState, {
      type: PBC_DEVICES,
      devices: [{ id: 'a', name: 'A' }],
      activeDeviceId: 'a',
      activeOnline: true,
    })
    s = devicesReducer(s, {
      type: PBC_STATE,
      state: { status: 'playing' },
      deviceId: 'a',
    })
    s = devicesReducer(s, { type: PBC_ACTIVE_STOPPED })
    expect(s.activeDeviceId).toBeNull()
    expect(s.states.a.status).toBe('stopped')
  })

  it('resets volatile fields on disconnect but keeps identity', () => {
    let s = devicesReducer(initialState, { type: PBC_CONNECTED })
    s = devicesReducer(s, { type: PBC_SELF, id: 'me', name: 'X' })
    s = devicesReducer(s, {
      type: PBC_DEVICES,
      devices: [{ id: 'a', name: 'A' }],
      activeDeviceId: 'a',
    })
    s = devicesReducer(s, { type: PBC_DISCONNECTED })
    expect(s.connected).toBe(false)
    expect(s.devices).toEqual([])
    expect(s.selfId).toBe('me')
    expect(s.selfName).toBe('X')
  })
})
