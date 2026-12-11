// Wire protocol constants for the playback device bridge (must match
// core/playback/protocol.go).
export const PROTOCOL_VERSION = 1
export const MAX_QUEUE_ITEMS = 300

export const TYPES = {
  REGISTER: 'register',
  PING: 'ping',
  STATE: 'state',
  COMMAND: 'cmd',
  ACK: 'ack',
  HELLO: 'hello',
  SNAPSHOT: 'snapshot',
  DEVICES: 'devices',
  PONG: 'pong',
}

export const STATUS = {
  PLAYING: 'playing',
  PAUSED: 'paused',
  STOPPED: 'stopped',
  BUFFERING: 'buffering',
  ERROR: 'error',
}

export const COMMANDS = {
  PLAY: 'play',
  PAUSE: 'pause',
  NEXT: 'next',
  PREVIOUS: 'previous',
  SEEK: 'seek',
  PLAY_TRACK: 'playTrack',
  PLAY_TRACKS: 'playTracks',
  VOLUME: 'volume',
  SET_SHUFFLE: 'setShuffle',
  SET_REPEAT: 'setRepeat',
  REMOVE_TRACK: 'removeTrack',
  MOVE_TRACK: 'moveTrack',
  CLEAR_QUEUE: 'clearQueue',
  TAKEOVER: 'takeover',
}

export const HEARTBEAT_MS = 20000
export const POSITION_TICK_MS = 1000
// How often a local player is considered fresh enough to interpolate from.
export const STALE_STATE_MS = 5000
