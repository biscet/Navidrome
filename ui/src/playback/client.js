// WebSocket transport for the playback device bridge. Framework-agnostic:
// it manages the socket, ticket exchange, heartbeat, reconnect with backoff,
// and a small promise-based command API. React wiring lives in usePlaybackBridge.
import config from '../config'
import { baseUrl } from '../utils'
import { PROTOCOL_VERSION, TYPES } from './protocol'

// Derive a human-readable device name from the user agent, e.g.
// "macOS · Chrome", "iPhone · Safari".
export const deviceName = (ua = navigator.userAgent) => {
  let os = 'Браузер'
  if (/iPhone|iPad|iPod/i.test(ua)) os = 'iPhone'
  else if (/Android/i.test(ua)) os = 'Android'
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS'
  else if (/Windows/i.test(ua)) os = 'Windows'
  else if (/Linux/i.test(ua)) os = 'Linux'

  let browser = ''
  if (/Edg\//.test(ua)) browser = 'Edge'
  else if (/OPR\//.test(ua)) browser = 'Opera'
  else if (/Chrome\//.test(ua)) browser = 'Chrome'
  else if (/Safari\//.test(ua)) browser = 'Safari'
  else if (/Firefox\//.test(ua)) browser = 'Firefox'
  return browser ? `${os} · ${browser}` : os
}

const RECONNECT_BASE_MS = 1000
const RECONNECT_MAX_MS = 15000
const TICKET_TIMEOUT_MS = 4000

// Builds the WebSocket URL from the current location and base path.
const wsUrl = (ticket) => {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  const base = config.baseURL || ''
  const host = window.location.host
  const path = base ? `/${base.replace(/^\//, '')}` : ''
  return `${proto}//${host}${path}/api/playback/ws?ticket=${encodeURIComponent(ticket)}`
}

class PlaybackClient {
  constructor() {
    this.ws = null
    this.connected = false
    this.ticketRequest = null
    this.selfId = null
    this.name = deviceName()
    this.closedByUser = false
    this.reconnectAttempts = 0
    this.pingTimer = null
    this.stateTimer = null
    this.reconnectTimer = null
    this.stateReporter = null // () => state|undefined, set by the app
    this.commandHandlers = null // { [commandName]: (args) => void }, set by the app
    this.pending = new Map() // commandId -> { resolve, reject, timer }
    this.listeners = {
      open: [],
      close: [],
      self: [],
      devices: [],
      state: [],
      command: [],
    }
  }

  on(event, fn) {
    if (this.listeners[event]) this.listeners[event].push(fn)
    return () => {
      this.listeners[event] = this.listeners[event].filter((f) => f !== fn)
    }
  }

  emit(event, ...args) {
    for (const fn of this.listeners[event]) {
      try {
        fn(...args)
      } catch (e) {
        // eslint-disable-next-line no-console
        console.error('playback listener error', e)
      }
    }
  }

  setReporter(fn) {
    this.stateReporter = fn
  }

  setCommandHandlers(handlers) {
    this.commandHandlers = handlers
  }

  async fetchTicket(signal) {
    const token = localStorage.getItem('token')
    const res = await fetch(baseUrl('/api/playback/ticket'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-ND-Authorization': `Bearer ${token}`,
      },
      body: JSON.stringify({}),
      signal,
    })
    if (!res.ok) throw new Error(`ticket ${res.status}`)
    const data = await res.json()
    if (!data.ticket) throw new Error('no ticket')
    return data.ticket
  }

  async connect() {
    if (this.ws || this.ticketRequest || this.reconnectTimer) return
    if (!localStorage.getItem('is-authenticated')) return
    this.closedByUser = false
    const request = new AbortController()
    this.ticketRequest = request
    const timeout = setTimeout(() => request.abort(), TICKET_TIMEOUT_MS)
    try {
      const ticket = await this.fetchTicket(request.signal)
      if (this.ticketRequest !== request) return
      const ws = new WebSocket(wsUrl(ticket))
      this.ws = ws
      ws.onopen = () => this.onOpen()
      ws.onmessage = (e) => this.onMessage(e)
      ws.onclose = () => this.onClose()
    } catch (e) {
      if (this.ticketRequest !== request) return
      // eslint-disable-next-line no-console
      console.log('playback connect error', e)
      this.scheduleReconnect()
    } finally {
      clearTimeout(timeout)
      if (this.ticketRequest === request) this.ticketRequest = null
    }
  }

  onOpen() {
    this.connected = true
    this.reconnectAttempts = 0
    // Register with the device name (server sets the id via "hello").
    this.send({ v: PROTOCOL_VERSION, t: TYPES.REGISTER, name: this.name })
    this.startTimers()
    this.reportState()
    this.emit('open')
  }

  onClose() {
    const wasConnected = this.connected
    this.connected = false
    this.selfId = null
    this.stopTimers()
    this.failAllPending('disconnected')
    this.ws = null
    if (wasConnected) this.emit('close')
    if (!this.closedByUser) this.scheduleReconnect()
  }

  scheduleReconnect() {
    if (this.closedByUser || this.reconnectTimer) return
    const delay = Math.min(
      RECONNECT_MAX_MS,
      RECONNECT_BASE_MS * 2 ** this.reconnectAttempts,
    )
    this.reconnectAttempts += 1
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.connect()
    }, delay + Math.random() * 250)
  }

  disconnect() {
    this.closedByUser = true
    this.ticketRequest?.abort()
    this.ticketRequest = null
    this.stopTimers()
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    const ws = this.ws
    this.ws = null
    if (ws) {
      ws.onopen = null
      ws.onmessage = null
      ws.onclose = null
      ws.close()
    }
    this.onClose()
  }

  startTimers() {
    this.stopTimers()
    this.pingTimer = setInterval(() => this.send({ v: PROTOCOL_VERSION, t: TYPES.PING }), 20000)
    this.stateTimer = setInterval(() => this.reportState(), 1000)
  }

  stopTimers() {
    if (this.pingTimer) clearInterval(this.pingTimer)
    if (this.stateTimer) clearInterval(this.stateTimer)
    this.pingTimer = null
    this.stateTimer = null
  }

  send(obj) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(obj))
    }
  }

  reportState() {
    if (!this.connected || !this.stateReporter) return
    const state = this.stateReporter()
    if (!state) return
    this.send({ v: PROTOCOL_VERSION, t: TYPES.STATE, state })
  }

  onMessage(e) {
    let env
    try {
      env = JSON.parse(e.data)
    } catch {
      return
    }
    switch (env.t) {
      case TYPES.HELLO:
        this.selfId = env.deviceId
        this.emit('self', env.deviceId, this.name)
        break
      case TYPES.DEVICES:
        this.emit('devices', parseRaw(env.devices), env.activeDeviceId, env.activeDeviceOnline, env.rev)
        break
      case TYPES.SNAPSHOT: {
        const deviceId = env.deviceId || env.activeDeviceId
        this.emit('state', deviceId ? parseRaw(env.state) : null, deviceId, env.rev, env.ts || Date.now())
        break
      }
      case TYPES.STATE:
        this.emit('state', parseRaw(env.state), env.deviceId, env.rev, env.ts || Date.now())
        break
      case TYPES.COMMAND:
        this.emit('command', env)
        break
      case TYPES.ACK: {
        const p = this.pending.get(env.commandId)
        if (p) {
          this.pending.delete(env.commandId)
          clearTimeout(p.timer)
          if (env.ok) p.resolve()
          else p.reject(new Error(env.error || 'command_failed'))
        }
        break
      }
      case TYPES.PONG:
        break
      default:
        break
    }
  }

  // Send a command to a target device and resolve when it acknowledges.
  sendCommand(name, args, toDeviceId) {
    return new Promise((resolve, reject) => {
      if (!this.connected || !toDeviceId) {
        reject(new Error('not_connected'))
        return
      }
      const commandId = `c-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      const timer = setTimeout(() => {
        this.pending.delete(commandId)
        reject(new Error('timeout'))
      }, 8000)
      this.pending.set(commandId, { resolve, reject, timer })
      this.send({
        v: PROTOCOL_VERSION,
        t: TYPES.COMMAND,
        commandId,
        to: toDeviceId,
        args: { name, ...args },
      })
    })
  }

  // Apply an incoming command to the local player, then ack the sender.
  async handleCommand(env) {
    const ws = this.ws
    const args = parseRaw(env.args) || {}
    const name = args.name
    let ok = true
    let error = ''
    try {
      if (this.commandHandlers && this.commandHandlers[name]) {
        await this.commandHandlers[name](args)
      } else {
        ok = false
        error = 'unknown_command'
      }
    } catch (e) {
      ok = false
      error = 'handler_error'
    }
    if (this.ws !== ws) return
    this.send({
      v: PROTOCOL_VERSION,
      t: TYPES.ACK,
      commandId: env.commandId,
      to: env.from,
      ok,
      error,
    })
  }

  failAllPending(reason) {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(new Error(reason))
    }
    this.pending.clear()
  }
}

function parseRaw(raw) {
  if (raw == null) return null
  if (typeof raw === 'object') return raw
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

export const playbackClient = new PlaybackClient()
