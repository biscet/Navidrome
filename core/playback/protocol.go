// Package playback implements a Spotify-Connect-like device bridge:
// browsers of the same user share a WebSocket hub that relays playback
// state and commands between them.
package playback

import (
	"encoding/json"
	"fmt"
	"time"
)

// ProtocolVersion is the version of the wire protocol spoken on the
// /api/playback/ws endpoint. Bump it whenever the message shape changes
// in a non-compatible way.
const ProtocolVersion = 1

// Limits for incoming messages.
const (
	// MaxMessageBytes is the maximum size of a single WebSocket text frame.
	// Queue states carry full song objects, so this must fit a few hundred
	// of them.
	MaxMessageBytes = 2 * 1024 * 1024
	// MaxQueueItems is the maximum number of queue entries in a state.
	MaxQueueItems = 300
	// MaxNameLen is the maximum length of a device name.
	MaxNameLen = 80
	// RegisterTimeout is how long a new connection has to send "register".
	RegisterTimeout = 5 * time.Second
	// HeartbeatInterval is how often clients are expected to send "ping".
	HeartbeatInterval = 20 * time.Second
	// CommandDedupTTL is how long a commandId is remembered to drop replays.
	CommandDedupTTL = 5 * time.Minute
	// maxCommandsPerSecond is the per-device message rate limit.
	maxMessagesPerSecond = 30
	// burstSize is the burst allowed above the sustained rate.
	burstSize = 10
)

// Timeouts as variables so tests can shorten them.
var (
	// StaleTimeout is how long without any message a device is kept.
	StaleTimeout = 75 * time.Second
	// SweepInterval is how often stale devices are removed.
	SweepInterval = 15 * time.Second
	// CommandTimeout is how long a command waits for a target ack.
	CommandTimeout = 6 * time.Second
)

// Message types.
const (
	// Client -> server
	TypeRegister = "register"
	TypePing     = "ping"
	TypeState    = "state"
	TypeCommand  = "cmd"
	TypeAck      = "ack"

	// Server -> client
	TypeHello    = "hello"
	TypeSnapshot = "snapshot"
	TypeDevices  = "devices"
	TypePong     = "pong"
)

// Playback statuses reported by a device.
const (
	StatusPlaying  = "playing"
	StatusPaused   = "paused"
	StatusStopped  = "stopped"
	StatusBuffering = "buffering"
	StatusError    = "error"
)

// Command names.
const (
	CmdPlay       = "play"
	CmdPause      = "pause"
	CmdNext       = "next"
	CmdPrevious   = "previous"
	CmdSeek       = "seek"
	CmdPlayTrack  = "playTrack"
	CmdPlayTracks = "playTracks"
	CmdSyncQueue  = "syncQueue"
	CmdVolume     = "volume"
	CmdShuffle    = "setShuffle"
	CmdRepeat     = "setRepeat"
	CmdRemove     = "removeTrack"
	CmdMove       = "moveTrack"
	CmdClear      = "clearQueue"
	CmdTakeover   = "takeover"
)

// Envelope is the single JSON shape used for every message in both
// directions. Unused fields are omitted.
type Envelope struct {
	V         int             `json:"v"`
	Type      string          `json:"t"`
	CommandID string          `json:"commandId,omitempty"`
	From      string          `json:"from,omitempty"`
	To        string          `json:"to,omitempty"`
	DeviceID  string          `json:"deviceId,omitempty"`
	Name      string          `json:"name,omitempty"`
	Args      json.RawMessage `json:"args,omitempty"`
	State     json.RawMessage `json:"state,omitempty"`
	Devices   json.RawMessage `json:"devices,omitempty"`
	ActiveID  string          `json:"activeDeviceId,omitempty"`
	ActiveOn  *bool           `json:"activeDeviceOnline,omitempty"`
	Rev       *uint64         `json:"rev,omitempty"`
	Ok        *bool           `json:"ok,omitempty"`
	Error     string          `json:"error,omitempty"`
	TS        int64           `json:"ts,omitempty"`
}

// TrackInfo describes one track in the state.
type TrackInfo struct {
	TrackID  string  `json:"trackId"`
	Title    string  `json:"title"`
	Artist   string  `json:"artist"`
	Album    string  `json:"album,omitempty"`
	Cover    string  `json:"cover,omitempty"`
	Duration float64 `json:"duration,omitempty"`
	IsRadio  bool    `json:"isRadio,omitempty"`
}

// State is the authoritative playback state of the active device.
type State struct {
	Status          string      `json:"status"`
	Position        float64     `json:"position"`
	Duration        float64     `json:"duration"`
	Track           *TrackInfo  `json:"track"`
	Queue           []TrackInfo `json:"queue"`
	QueueIndex      int         `json:"queueIndex"`
	Shuffle         bool        `json:"shuffle"`
	Repeat          string      `json:"repeat"`
	Volume          float64     `json:"volume"`
	VolumeSupported bool        `json:"volumeSupported"`
	// PositionAt is the server time (unix millis) when this state was
	// received. Clients interpolate from it; device clocks are never used.
	PositionAt int64 `json:"positionAt"`
}

// DeviceInfo is what peers see for each connected device.
type DeviceInfo struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// validateState checks a client-provided state and returns a normalized copy.
func validateState(raw json.RawMessage) (*State, error) {
	var st State
	if err := json.Unmarshal(raw, &st); err != nil {
		return nil, fmt.Errorf("invalid state: %w", err)
	}
	switch st.Status {
	case StatusPlaying, StatusPaused, StatusStopped, StatusBuffering, StatusError:
	default:
		return nil, fmt.Errorf("invalid status %q", st.Status)
	}
	if st.Position < 0 {
		return nil, fmt.Errorf("negative position")
	}
	if st.Duration < 0 {
		return nil, fmt.Errorf("negative duration")
	}
	if st.Volume < 0 || st.Volume > 1 {
		return nil, fmt.Errorf("volume out of range")
	}
	switch st.Repeat {
	case "off", "all", "one", "":
	default:
		return nil, fmt.Errorf("invalid repeat mode %q", st.Repeat)
	}
	if st.Repeat == "" {
		st.Repeat = "off"
	}
	if st.Track != nil {
		if st.Track.TrackID == "" && !st.Track.IsRadio {
			return nil, fmt.Errorf("track without id")
		}
	}
	if len(st.Queue) > MaxQueueItems {
		return nil, fmt.Errorf("queue too long")
	}
	if st.QueueIndex < 0 || (len(st.Queue) > 0 && st.QueueIndex >= len(st.Queue)) {
		return nil, fmt.Errorf("queue index out of range")
	}
	for i, q := range st.Queue {
		if q.TrackID == "" && !q.IsRadio {
			return nil, fmt.Errorf("queue item %d without id", i)
		}
	}
	return &st, nil
}

// validCommand reports whether the command name is known.
func validCommand(name string) bool {
	switch name {
	case CmdPlay, CmdPause, CmdNext, CmdPrevious, CmdSeek, CmdPlayTrack,
		CmdPlayTracks, CmdSyncQueue, CmdVolume, CmdShuffle, CmdRepeat,
		CmdRemove, CmdMove, CmdClear, CmdTakeover:
		return true
	}
	return false
}
