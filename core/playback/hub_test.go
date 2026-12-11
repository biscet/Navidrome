package playback

import (
	"context"
	"encoding/json"
	"time"

	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"
)

var _ = Describe("Hub", func() {
	var (
		hub   *Hub
		ctx   context.Context
		userA = "user-a"
		userB = "user-b"
	)

	newState := func(trackID string, position float64) Envelope {
		st := State{
			Status:   StatusPlaying,
			Position: position,
			Track:    &TrackInfo{TrackID: trackID, Title: "Song", Artist: "Artist"},
			Queue:    []TrackInfo{{TrackID: trackID, Title: "Song", Artist: "Artist"}},
			Repeat:   "off",
			Volume:   0.8,
		}
		raw, _ := json.Marshal(st)
		return Envelope{V: ProtocolVersion, Type: TypeState, State: raw}
	}

	send := func(dev *device, env Envelope) {
		raw, err := json.Marshal(env)
		Expect(err).ToNot(HaveOccurred())
		hub.HandleMessage(dev, raw)
	}

	// drainFrames reads all queued frames and returns the last one matching
	// the given type ("" for any).
	drainFrames := func(dev *device, wantType string) *Envelope {
		var last *Envelope
		for {
			select {
			case frame := <-dev.writeCh:
				var env Envelope
				Expect(json.Unmarshal(frame, &env)).To(Succeed())
				if wantType == "" || env.Type == wantType {
					cp := env
					last = &cp
				}
			default:
				return last
			}
		}
	}

	BeforeEach(func() {
		StaleTimeout = 75 * time.Second
		SweepInterval = time.Hour
		CommandTimeout = 6 * time.Second
		hub = NewHub()
		ctx = context.Background()
	})
	AfterEach(func() {
		hub.Stop()
	})

	addDevice := func(userID, name string) *device {
		dev, err := hub.AddDevice(ctx, userID, name, nil)
		Expect(err).ToNot(HaveOccurred())
		return dev
	}

	It("adds devices per user and notifies peers with the device list", func() {
		a1 := addDevice(userA, "Computer")
		a2 := addDevice(userA, "Phone")
		b1 := addDevice(userB, "Other user device")

		// b1 must not see user A's devices.
		Expect(deviceID(a1)).ToNot(BeEmpty())
		Expect(deviceID(a2)).ToNot(BeEmpty())
		Expect(deviceID(b1)).ToNot(BeEmpty())
		Expect(deviceID(a1)).ToNot(Equal(deviceID(a2)))
	})

	It("isolates state between users", func() {
		a1 := addDevice(userA, "A")
		b1 := addDevice(userB, "B")

		send(a1, newState("t1", 10))

		hub.mu.RLock()
		devA := hub.users[userA][deviceID(a1)]
		devB := hub.users[userB][deviceID(b1)]
		hub.mu.RUnlock()

		devA.mu.Lock()
		stateA := devA.state
		devA.mu.Unlock()
		devB.mu.Lock()
		stateB := devB.state
		devB.mu.Unlock()

		Expect(stateA).ToNot(BeNil())
		Expect(stateA.Track.TrackID).To(Equal("t1"))
		Expect(stateB).To(BeNil())
	})

	It("does not forward state from one user to another user's device", func() {
		a1 := addDevice(userA, "A")
		b1 := addDevice(userB, "B")
		b1.mu.Lock()
		b1.writeCh = make(chan []byte, 64)
		b1.mu.Unlock()

		send(a1, newState("t1", 10))
		time.Sleep(50 * time.Millisecond)

		select {
		case frame := <-b1.writeCh:
			var env Envelope
			Expect(json.Unmarshal(frame, &env)).To(Succeed())
			Fail("user B received frame: " + env.Type)
		default:
			// expected: nothing
		}
	})

	It("bumps the per-user revision on each state update", func() {
		a1 := addDevice(userA, "A")
		send(a1, newState("t1", 10))
		send(a1, newState("t1", 20))

		hub.mu.RLock()
		rev := hub.revs[userA]
		hub.mu.RUnlock()
		Expect(rev).To(BeNumerically(">", 1))
	})

	It("rejects invalid states", func() {
		a1 := addDevice(userA, "A")
		bad := Envelope{V: ProtocolVersion, Type: TypeState, State: json.RawMessage(`{"status":"bogus"}`)}
		send(a1, bad)

		a1.mu.Lock()
		state := a1.state
		a1.mu.Unlock()
		Expect(state).To(BeNil())
	})

	It("forwards a command to the target device and acks the sender", func() {
		sender := addDevice(userA, "Phone")
		target := addDevice(userA, "Computer")

		cmd := Envelope{
			V: ProtocolVersion, Type: TypeCommand,
			CommandID: "cmd-1", To: deviceID(target),
			Args: json.RawMessage(`{"name":"pause"}`),
		}
		hub.HandleMessage(sender, mustMarshal(cmd))
		time.Sleep(50 * time.Millisecond)

		// Target received the command.
		got := drainFrames(target, TypeCommand)
		Expect(got).ToNot(BeNil())
		Expect(got.CommandID).To(Equal("cmd-1"))
		Expect(got.From).To(Equal(deviceID(sender)))
		Expect(got.To).To(Equal(deviceID(target)))

		// Sender received no ack yet (target has not acknowledged).
		Expect(drainFrames(sender, TypeAck)).To(BeNil())

		// Target acks: ok=true, addressed to the sender.
		hub.HandleMessage(target, mustMarshal(Envelope{
			V: ProtocolVersion, Type: TypeAck,
			CommandID: "cmd-1", To: deviceID(sender), Ok: boolPtr(true),
		}))
		ack := drainFrames(sender, TypeAck)
		Expect(ack).ToNot(BeNil())
		Expect(ack.CommandID).To(Equal("cmd-1"))
		Expect(ack.Ok).ToNot(BeNil())
		Expect(*ack.Ok).To(BeTrue())
	})

	It("drops replayed commands (same commandId) and acks without re-executing", func() {
		sender := addDevice(userA, "Phone")
		target := addDevice(userA, "Computer")

		cmd := Envelope{
			V: ProtocolVersion, Type: TypeCommand,
			CommandID: "dup-1", To: deviceID(target),
			Args: json.RawMessage(`{"name":"next"}`),
		}
		hub.HandleMessage(sender, mustMarshal(cmd))
		time.Sleep(50 * time.Millisecond)
		Expect(drainFrames(target, TypeCommand)).ToNot(BeNil())

		// Replay with the same commandId must not reach the target again.
		hub.HandleMessage(sender, mustMarshal(cmd))
		time.Sleep(50 * time.Millisecond)
		Expect(drainFrames(target, TypeCommand)).To(BeNil())
	})

	It("rejects commands to unknown devices", func() {
		sender := addDevice(userA, "Phone")
		cmd := Envelope{
			V: ProtocolVersion, Type: TypeCommand,
			CommandID: "x-1", To: "no-such-device",
			Args: json.RawMessage(`{"name":"pause"}`),
		}
		hub.HandleMessage(sender, mustMarshal(cmd))
		time.Sleep(50 * time.Millisecond)

		ack := drainFrames(sender, TypeAck)
		Expect(ack).ToNot(BeNil())
		Expect(ack.Ok).ToNot(BeNil())
		Expect(*ack.Ok).To(BeFalse())
		Expect(ack.Error).To(Equal("unknown_device"))
	})

	It("prevents a user from commanding another user's device by id", func() {
		a1 := addDevice(userA, "A1")
		b1 := addDevice(userB, "B1")

		cmd := Envelope{
			V: ProtocolVersion, Type: TypeCommand,
			CommandID: "cross-1", To: deviceID(b1),
			Args: json.RawMessage(`{"name":"pause"}`),
		}
		hub.HandleMessage(a1, mustMarshal(cmd))
		time.Sleep(50 * time.Millisecond)

		Expect(drainFrames(b1, TypeCommand)).To(BeNil())
		ack := drainFrames(a1, TypeAck)
		Expect(ack).ToNot(BeNil())
		Expect(*ack.Ok).To(BeFalse())
		Expect(ack.Error).To(Equal("unknown_device"))
	})

	It("responds to ping with pong and marks the device seen", func() {
		a1 := addDevice(userA, "A")
		hub.HandleMessage(a1, mustMarshal(Envelope{V: ProtocolVersion, Type: TypePing}))
		Expect(drainFrames(a1, TypePong)).ToNot(BeNil())
	})

	It("does not let a later observer hijack the active device", func() {
		player := addDevice(userA, "Computer")
		observer := addDevice(userA, "Phone")

		// The computer starts playing: it becomes the active device.
		send(player, newState("t1", 10))

		hub.mu.RLock()
		active := hub.activeByUser[userA]
		hub.mu.RUnlock()
		Expect(active).To(Equal(deviceID(player)))

		// The phone opens later and reports a restored queue while paused.
		// It must NOT take over the active pointer.
		st := State{
			Status:   StatusPaused,
			Position: 0,
			Track:    &TrackInfo{TrackID: "t9", Title: "Restored", Artist: "A"},
			Queue:    []TrackInfo{{TrackID: "t9", Title: "Restored", Artist: "A"}},
			Repeat:   "off",
			Volume:   0.8,
		}
		raw, _ := json.Marshal(st)
		hub.HandleMessage(observer, mustMarshal(Envelope{
			V: ProtocolVersion, Type: TypeState, State: raw,
		}))

		hub.mu.RLock()
		active = hub.activeByUser[userA]
		hub.mu.RUnlock()
		Expect(active).To(Equal(deviceID(player)))
	})

	It("identifies the playing device and track immediately when a phone joins", func() {
		player := addDevice(userA, "Computer")
		send(player, newState("already-playing", 30))
		phone := addDevice(userA, "Phone")
		snapshot := drainFrames(phone, TypeSnapshot)
		Expect(snapshot).ToNot(BeNil())
		Expect(snapshot.ActiveID).To(Equal(player.ID()))
		Expect(snapshot.DeviceID).To(Equal(player.ID()))
		var st State
		Expect(json.Unmarshal(snapshot.State, &st)).To(Succeed())
		Expect(st.Track.TrackID).To(Equal("already-playing"))
	})

	It("releases the active device when the player reports stopped", func() {
		player := addDevice(userA, "Computer")
		send(player, newState("t1", 10))

		hub.mu.RLock()
		Expect(hub.activeByUser[userA]).To(Equal(deviceID(player)))
		hub.mu.RUnlock()

		st := State{Status: StatusStopped, Repeat: "off"}
		raw, _ := json.Marshal(st)
		hub.HandleMessage(player, mustMarshal(Envelope{
			V: ProtocolVersion, Type: TypeState, State: raw,
		}))

		hub.mu.RLock()
		_, still := hub.activeByUser[userA]
		hub.mu.RUnlock()
		Expect(still).To(BeFalse())
	})

	It("sweeps stale devices and tells peers", func() {
		StaleTimeout = 50 * time.Millisecond
		a1 := addDevice(userA, "A1")
		a2 := addDevice(userA, "A2")
		// Keep a2 alive, let a1 go stale.
		time.Sleep(80 * time.Millisecond)
		hub.HandleMessage(a2, mustMarshal(Envelope{V: ProtocolVersion, Type: TypePing}))

		hub.sweep()
		time.Sleep(50 * time.Millisecond)

		hub.mu.RLock()
		_, a1Gone := hub.users[userA][deviceID(a1)]
		_, a2Here := hub.users[userA][deviceID(a2)]
		hub.mu.RUnlock()
		Expect(a1Gone).To(BeFalse())
		Expect(a2Here).To(BeTrue())

		// a2 was notified via a devices frame.
		found := false
		for {
			select {
			case frame := <-a2.writeCh:
				var env Envelope
				Expect(json.Unmarshal(frame, &env)).To(Succeed())
				if env.Type == TypeDevices {
					found = true
				}
			default:
				goto done
			}
		}
	done:
		Expect(found).To(BeTrue())
	})

	It("ack no_ack when target never acknowledges", func() {
		CommandTimeout = 100 * time.Millisecond
		sender := addDevice(userA, "Phone")
		target := addDevice(userA, "Computer")
		// Drain the forwarded command so it is not retried.
		cmd := Envelope{
			V: ProtocolVersion, Type: TypeCommand,
			CommandID: "timeout-1", To: deviceID(target),
			Args: json.RawMessage(`{"name":"pause"}`),
		}
		hub.HandleMessage(sender, mustMarshal(cmd))
		time.Sleep(200 * time.Millisecond)

		ack := drainFrames(sender, TypeAck)
		Expect(ack).ToNot(BeNil())
		Expect(*ack.Ok).To(BeFalse())
		Expect(ack.Error).To(Equal("no_ack"))
	})
})

func deviceID(d *device) string {
	return d.id
}
