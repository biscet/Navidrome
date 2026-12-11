package playback

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
	"github.com/navidrome/navidrome/log"
	"github.com/navidrome/navidrome/model/id"
)

// device is a single connected browser instance of a user.
type device struct {
	id     string
	name   string
	userID string
	conn   *websocket.Conn
	// writeCh serializes writes from all goroutines to a single pump.
	writeCh chan []byte

	mu       sync.Mutex
	lastSeen time.Time
	state    *State
	rev      uint64

	rateMu     sync.Mutex
	rateTokens float64
	rateAt     time.Time
}

func (d *device) markSeen() {
	d.mu.Lock()
	d.lastSeen = time.Now()
	d.mu.Unlock()
}

func (d *device) lastSeenAt() time.Time {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.lastSeen
}

// allowMessage implements a small token bucket: burstSize upfront, then
// maxMessagesPerSecond sustained.
func (d *device) allowMessage() bool {
	d.rateMu.Lock()
	defer d.rateMu.Unlock()
	now := time.Now()
	d.rateTokens += now.Sub(d.rateAt).Seconds() * maxMessagesPerSecond
	if d.rateTokens > burstSize {
		d.rateTokens = burstSize
	}
	d.rateAt = now
	if d.rateTokens < 1 {
		return false
	}
	d.rateTokens--
	return true
}

// enqueue queues a frame for the write pump, dropping it when the buffer
// is full so one slow peer cannot block the hub.
// ID returns the device id.
func (d *device) ID() string { return d.id }

// Name returns the device display name.
func (d *device) Name() string {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.name
}

// SetName updates the device display name (sent in the register message).
func (d *device) SetName(name string) {
	if name == "" {
		return
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	d.name = name
	if len(name) > MaxNameLen {
		d.name = name[:MaxNameLen]
	}
}

func (d *device) enqueue(frame []byte) bool {
	select {
	case d.writeCh <- frame:
		return true
	default:
		log.Trace("Playback device buffer full, dropping frame", "device", d.id)
		return false
	}
}

// Hub keeps all playback devices in memory, grouped by user. All state is
// volatile: it lives while the browser is open, which matches the
// "connected device" model.
type Hub struct {
	mu    sync.RWMutex
	users map[string]map[string]*device
	revs  map[string]uint64
	// activeByUser remembers the active (playing) device per user. It is
	// sticky: a device claims it when it starts playing and keeps it through
	// pause, so an observing browser with a restored queue never hijacks it.
	activeByUser map[string]string
	// seenCommand tracks recent commandIds per user to drop replays.
	seenCommand map[string]map[string]time.Time
	// acked tracks which forwarded commands got an ack from the target.
	acked map[string]map[string]bool

	stop    chan struct{}
	stopped sync.Once
}

func NewHub() *Hub {
	h := &Hub{
		users:        map[string]map[string]*device{},
		revs:         map[string]uint64{},
		activeByUser: map[string]string{},
		seenCommand:  map[string]map[string]time.Time{},
		acked:        map[string]map[string]bool{},
		stop:         make(chan struct{}),
	}
	go h.sweepLoop(SweepInterval)
	return h
}

func (h *Hub) Stop() {
	h.stopped.Do(func() { close(h.stop) })
}

// sweepLoop periodically removes devices that stopped sending messages
// (network drop, laptop sleep, mobile browser suspension).
func (h *Hub) sweepLoop(interval time.Duration) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-h.stop:
			return
		case <-ticker.C:
			h.sweep()
		}
	}
}

// sweep removes devices that stopped sending messages.
func (h *Hub) sweep() {
	now := time.Now()
	h.mu.Lock()
	var stale [][2]string
	for userID, devs := range h.users {
		for devID, dev := range devs {
			if now.Sub(dev.lastSeenAt()) > StaleTimeout {
				stale = append(stale, [2]string{userID, devID})
			}
		}
	}
	h.mu.Unlock()
	for _, pair := range stale {
		log.Info("Playback device timed out", "user", pair[0], "device", pair[1])
		h.removeDevice(pair[0], pair[1])
	}
}

// AddDevice registers a freshly upgraded WebSocket connection. It sends the
// new device its identity, the current device list and a state snapshot.
func (h *Hub) AddDevice(ctx context.Context, userID, name string, conn *websocket.Conn) (*device, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		name = "Browser"
	}
	if len(name) > MaxNameLen {
		name = name[:MaxNameLen]
	}
	dev := &device{
		id:         id.NewRandom(),
		name:       name,
		userID:     userID,
		conn:       conn,
		writeCh:    make(chan []byte, 32),
		rateTokens: burstSize,
		rateAt:     time.Now(),
	}
	dev.markSeen()

	h.mu.Lock()
	devs := h.users[userID]
	if devs == nil {
		devs = map[string]*device{}
		h.users[userID] = devs
	}
	devs[dev.id] = dev
	peerCount := len(devs)
	snapshot := h.snapshotLocked(userID)
	h.mu.Unlock()

	log.Debug(ctx, "Playback device connected", "user", userID, "device", dev.id, "name", name, "peers", peerCount)

	if conn != nil {
		idleTimeout := StaleTimeout
		conn.SetPongHandler(func(string) error {
			dev.markSeen()
			return conn.SetReadDeadline(time.Now().Add(idleTimeout))
		})
		go h.writePump(dev, min(HeartbeatInterval, idleTimeout/3))
	}

	_ = dev.enqueue(mustMarshal(Envelope{V: ProtocolVersion, Type: TypeHello, DeviceID: dev.id}))
	_ = dev.enqueue(mustMarshal(Envelope{
		V: ProtocolVersion, Type: TypeDevices,
		Devices: snapshot.devices, ActiveID: snapshot.activeID,
		ActiveOn: boolPtr(snapshot.activeOnline), Rev: u64Ptr(snapshot.rev), TS: nowMillis(),
	}))
	if snapshot.state != nil {
		_ = dev.enqueue(mustMarshal(Envelope{
			V: ProtocolVersion, Type: TypeSnapshot,
			DeviceID: snapshot.activeID, ActiveID: snapshot.activeID, State: snapshot.stateJSON,
			Rev: u64Ptr(snapshot.rev), TS: nowMillis(),
		}))
	}

	h.broadcastDevices(userID, dev.id)
	return dev, nil
}

// RemoveDevice unregisters a device and notifies the remaining peers.
func (h *Hub) RemoveDevice(userID, devID string) {
	h.removeDevice(userID, devID)
}

func (h *Hub) removeDevice(userID, devID string) {
	h.mu.Lock()
	devs := h.users[userID]
	dev, ok := devs[devID]
	if ok {
		delete(devs, devID)
	}
	wasActive := h.activeByUser[userID] == devID
	if wasActive {
		delete(h.activeByUser, userID)
	}
	if len(devs) == 0 {
		delete(h.users, userID)
		delete(h.revs, userID)
	}
	peerCount := len(devs)
	h.mu.Unlock()

	if !ok {
		return
	}
	log.Info("Playback device disconnected", "user", userID, "device", devID, "name", dev.Name())
	if dev.conn != nil {
		_ = dev.conn.Close()
	}
	if peerCount == 0 {
		return
	}

	h.mu.Lock()
	snapshot := h.snapshotLocked(userID)
	h.mu.Unlock()
	h.broadcastToPeers(userID, devID, mustMarshal(Envelope{
		V: ProtocolVersion, Type: TypeDevices,
		Devices: snapshot.devices, ActiveID: snapshot.activeID,
		ActiveOn: boolPtr(snapshot.activeOnline), Rev: u64Ptr(snapshot.rev), TS: nowMillis(),
	}))
	if wasActive {
		// The playing browser left: report playback stopped.
		h.broadcastToPeers(userID, devID, mustMarshal(Envelope{
			V: ProtocolVersion, Type: TypeSnapshot,
			ActiveID: "", State: mustMarshal(State{Status: StatusStopped}),
			Rev: u64Ptr(snapshot.rev), TS: nowMillis(),
		}))
	}
}

// HandleMessage processes one inbound message from a device.
func (h *Hub) HandleMessage(dev *device, raw []byte) {
	if !dev.allowMessage() {
		log.Warn("Playback device rate limited", "user", dev.userID, "device", dev.id)
		ackTo(dev, "", false, "rate_limited")
		return
	}
	var env Envelope
	if err := json.Unmarshal(raw, &env); err != nil {
		ackTo(dev, "", false, "invalid_message")
		return
	}
	if env.V != ProtocolVersion {
		ackTo(dev, env.CommandID, false, fmt.Sprintf("unsupported_protocol_v%d", env.V))
		return
	}
	switch env.Type {
	case TypePing:
		dev.markSeen()
		_ = dev.enqueue(mustMarshal(Envelope{V: ProtocolVersion, Type: TypePong, TS: nowMillis()}))
	case TypeState:
		h.handleState(dev, env)
	case TypeCommand:
		h.handleCommand(dev, env)
	case TypeAck:
		h.handleAck(dev, env)
	default:
		ackTo(dev, env.CommandID, false, "unknown_type")
	}
}

func (h *Hub) handleState(dev *device, env Envelope) {
	st, err := validateState(env.State)
	if err != nil {
		log.Debug("Rejecting invalid playback state", "user", dev.userID, "device", dev.id, err)
		return
	}
	st.PositionAt = nowMillis()
	dev.markSeen()

	// Claim the active slot when this device is playing (or buffering);
	// release it when it stops. Paused/error keep the sticky assignment so an
	// observing browser cannot steal the "now playing on …" pointer.
	claim := st.Status == StatusPlaying || st.Status == StatusBuffering
	release := st.Status == StatusStopped

	h.mu.Lock()
	dev.mu.Lock()
	dev.state = st
	dev.mu.Unlock()
	if claim {
		h.activeByUser[dev.userID] = dev.id
	}
	if release && h.activeByUser[dev.userID] == dev.id {
		delete(h.activeByUser, dev.userID)
	}
	rev := h.bumpRevLocked(dev.userID)
	dev.mu.Lock()
	dev.rev = rev
	dev.mu.Unlock()
	h.mu.Unlock()

	log.Debug("Playback state updated", "user", dev.userID, "device", dev.id, "status", st.Status, "rev", rev)

	h.broadcastToPeers(dev.userID, dev.id, mustMarshal(Envelope{
		V: ProtocolVersion, Type: TypeState,
		DeviceID: dev.id, State: mustMarshal(st), Rev: &rev, TS: st.PositionAt,
	}))
	h.broadcastDevices(dev.userID, dev.id)
}

// handleCommand forwards a command to the target device after validating
// that the target belongs to the same user and the command is not a replay.
func (h *Hub) handleCommand(sender *device, env Envelope) {
	sender.markSeen()
	commandName := commandNameOf(env.Args)
	if !validCommand(commandName) {
		ackTo(sender, env.CommandID, false, "unknown_command")
		return
	}
	if env.CommandID == "" {
		ackTo(sender, "", false, "missing_command_id")
		return
	}
	if env.To == "" {
		ackTo(sender, env.CommandID, false, "missing_target")
		return
	}

	h.mu.Lock()
	devs := h.users[sender.userID]
	target, ok := devs[env.To]
	var replay bool
	if ok {
		replay = h.seenCommandLocked(sender.userID, env.CommandID)
		if !replay {
			h.markCommandLocked(sender.userID, env.CommandID)
		}
	}
	h.mu.Unlock()

	if !ok {
		ackTo(sender, env.CommandID, false, "unknown_device")
		return
	}
	if replay {
		// The same commandId already reached this target: do not execute
		// it again, just confirm it.
		ackTo(sender, env.CommandID, true, "")
		return
	}

	forward := env
	forward.V = ProtocolVersion
	forward.From = sender.id
	forward.To = target.id
	forward.TS = nowMillis()
	if !target.enqueue(mustMarshal(forward)) {
		ackTo(sender, env.CommandID, false, "target_busy")
		return
	}

	h.mu.Lock()
	m := h.acked[sender.userID]
	if m == nil {
		m = map[string]bool{}
		h.acked[sender.userID] = m
	}
	m[env.CommandID] = false
	h.mu.Unlock()

	timeout := CommandTimeout
	go func() {
		select {
		case <-time.After(timeout):
		case <-h.stop:
			return
		}
		h.mu.Lock()
		done, ok := h.acked[sender.userID][env.CommandID]
		h.mu.Unlock()
		if ok && !done {
			ackTo(sender, env.CommandID, false, "no_ack")
		}
	}()
}

func (h *Hub) handleAck(dev *device, env Envelope) {
	dev.markSeen()
	if env.CommandID == "" || env.To == "" {
		return
	}
	h.mu.Lock()
	if m, ok := h.acked[dev.userID]; ok {
		if _, pending := m[env.CommandID]; pending {
			m[env.CommandID] = true
		}
	}
	h.mu.Unlock()

	h.mu.RLock()
	target, ok := h.users[dev.userID][env.To]
	h.mu.RUnlock()
	if !ok {
		return
	}
	reply := env
	reply.V = ProtocolVersion
	reply.From = dev.id
	reply.TS = nowMillis()
	_ = target.enqueue(mustMarshal(reply))
}

func commandNameOf(args json.RawMessage) string {
	var a struct {
		Name string `json:"name"`
	}
	if err := json.Unmarshal(args, &a); err != nil {
		return ""
	}
	return a.Name
}

func (h *Hub) bumpRevLocked(userID string) uint64 {
	h.revs[userID]++
	return h.revs[userID]
}

func (h *Hub) seenCommandLocked(userID, commandID string) bool {
	t, ok := h.seenCommand[userID][commandID]
	return ok && time.Now().Before(t)
}

func (h *Hub) markCommandLocked(userID, commandID string) {
	m := h.seenCommand[userID]
	if m == nil {
		m = map[string]time.Time{}
		h.seenCommand[userID] = m
	}
	m[commandID] = time.Now().Add(CommandDedupTTL)
}

// activeIDLocked returns the id of the user's sticky active device, if it is
// still connected. Caller must hold the hub lock.
func (h *Hub) activeIDLocked(userID string) string {
	activeID := h.activeByUser[userID]
	if activeID != "" {
		if _, ok := h.users[userID][activeID]; !ok {
			return ""
		}
	}
	return activeID
}

type snapshotData struct {
	devices      json.RawMessage
	state        *State
	stateJSON    json.RawMessage
	activeID     string
	activeOnline bool
	rev          uint64
}

// snapshotLocked computes the current snapshot for a user. Caller must hold
// the hub lock (read or write).
func (h *Hub) snapshotLocked(userID string) snapshotData {
	devs := h.users[userID]
	infos := make([]DeviceInfo, 0, len(devs))
	for id, d := range devs {
		infos = append(infos, DeviceInfo{ID: id, Name: d.Name()})
	}
	activeID := h.activeIDLocked(userID)
	var activeState *State
	if activeID != "" {
		devs[activeID].mu.Lock()
		activeState = devs[activeID].state
		devs[activeID].mu.Unlock()
	}
	rev := h.revs[userID]
	var stateJSON json.RawMessage
	if activeState != nil {
		stateJSON, _ = json.Marshal(activeState)
	}
	devices, _ := json.Marshal(infos)
	return snapshotData{
		devices:      devices,
		state:        activeState,
		stateJSON:    stateJSON,
		activeID:     activeID,
		activeOnline: activeID != "",
		rev:          rev,
	}
}

func (h *Hub) broadcastDevices(userID, exceptID string) {
	h.mu.RLock()
	snapshot := h.snapshotLocked(userID)
	h.mu.RUnlock()
	h.broadcastToPeers(userID, exceptID, mustMarshal(Envelope{
		V: ProtocolVersion, Type: TypeDevices,
		Devices: snapshot.devices, ActiveID: snapshot.activeID,
		ActiveOn: boolPtr(snapshot.activeOnline), Rev: u64Ptr(snapshot.rev), TS: nowMillis(),
	}))
}

func (h *Hub) broadcastToPeers(userID, exceptID string, frame []byte) {
	h.mu.RLock()
	defer h.mu.RUnlock()
	for id, d := range h.users[userID] {
		if id == exceptID {
			continue
		}
		if !d.enqueue(frame) {
			log.Trace("Dropped playback frame for slow peer", "user", userID, "device", id)
		}
	}
}

// writePump is the single writer for a device connection.
func (h *Hub) writePump(dev *device, heartbeat time.Duration) {
	ticker := time.NewTicker(heartbeat)
	defer ticker.Stop()
	for {
		select {
		case frame, ok := <-dev.writeCh:
			if !ok {
				return
			}
			dev.conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
			if err := dev.conn.WriteMessage(websocket.TextMessage, frame); err != nil {
				log.Debug("Playback device write failed", "device", dev.id, err)
				h.removeDevice(dev.userID, dev.id)
				return
			}
		case <-ticker.C:
			// The browser answers control pings even when its JavaScript
			// heartbeat timer is throttled in a background tab.
			if err := dev.conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(5*time.Second)); err != nil {
				h.removeDevice(dev.userID, dev.id)
				return
			}
		case <-h.stop:
			return
		}
	}
}

// --- helpers ---

func mustMarshal(v any) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		// Envelopes are plain data; this should never happen.
		return []byte(`{"v":1,"t":"ack","ok":false,"error":"internal"}`)
	}
	return b
}

func boolPtr(b bool) *bool    { return &b }
func u64Ptr(v uint64) *uint64 { return &v }
func nowMillis() int64        { return time.Now().UnixMilli() }

func ackTo(dev *device, commandID string, ok bool, errMsg string) {
	_ = dev.enqueue(mustMarshal(Envelope{
		V: ProtocolVersion, Type: TypeAck,
		CommandID: commandID, Ok: boolPtr(ok), Error: errMsg, TS: nowMillis(),
	}))
}
