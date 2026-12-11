package playbackapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
	"github.com/navidrome/navidrome/conf"
	"github.com/navidrome/navidrome/core/auth"
	"github.com/navidrome/navidrome/core/playback"
	"github.com/navidrome/navidrome/model"
	"github.com/navidrome/navidrome/server"
	"github.com/navidrome/navidrome/tests"
	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"
)

var _ = Describe("Playback API end-to-end (real WebSockets)", func() {
	var (
		srv      *httptest.Server
		tickets  *playback.TicketService
		hub      *playback.Hub
		origin   string
		handlers sync.WaitGroup
	)

	issueTicket := func(user string) string {
		req, _ := http.NewRequest("POST", srv.URL+"/ticket", nil)
		token, err := auth.CreateToken(&model.User{ID: "user-" + user, UserName: user})
		Expect(err).ToNot(HaveOccurred())
		req.Header.Set("X-ND-Authorization", "Bearer "+token)
		res := httptest.NewRecorder()
		// Exercise JWT verification and authentication, without injecting a user context.
		srv.Config.Handler.ServeHTTP(res, req)
		Expect(res.Code).To(Equal(http.StatusOK))
		var body struct{ Ticket string }
		Expect(json.Unmarshal(res.Body.Bytes(), &body)).To(Succeed())
		Expect(body.Ticket).ToNot(BeEmpty())
		_ = tickets
		return body.Ticket
	}

	dial := func(user, name string) (*websocket.Conn, string) {
		ticket := issueTicket(user)
		wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/ws?ticket=" + ticket
		header := http.Header{}
		header.Set("Origin", origin)
		conn, _, err := websocket.DefaultDialer.DialContext(context.Background(), wsURL, header)
		Expect(err).ToNot(HaveOccurred())
		// First client message must be the register.
		Expect(conn.WriteJSON(playback.Envelope{
			V: playback.ProtocolVersion, Type: playback.TypeRegister, Name: name,
		})).To(Succeed())
		// Read the hello (identity) from the welcome frames.
		id := readType(conn, playback.TypeHello)
		Expect(id).ToNot(BeEmpty())
		return conn, id
	}

	BeforeEach(func() {
		hub = playback.NewHub()
		tickets = playback.NewTicketService()
		ds := &tests.MockDataStore{}
		repo := tests.CreateMockUserRepo()
		Expect(repo.Put(&model.User{ID: "user-a", UserName: "a"})).To(Succeed())
		Expect(repo.Put(&model.User{ID: "user-b", UserName: "b"})).To(Succeed())
		ds.MockedUser = repo
		conf.Server.SessionTimeout = time.Hour
		auth.Init(ds)
		api := New(ds, hub, tickets)
		handler := server.JWTVerifier(api)
		srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			handlers.Add(1)
			defer handlers.Done()
			handler.ServeHTTP(w, r)
		}))
		u, _ := http.NewRequest("GET", srv.URL, nil)
		origin = "http://" + u.Host
	})
	AfterEach(func() {
		srv.Close()
		handlers.Wait() // hijacked WebSockets outlive httptest's request tracking
		hub.Stop()
		tickets.Stop()
	})

	It("registers two browsers of the same user and each sees the other in the device list", func() {
		a, idA := dial("a", "Computer")
		defer a.Close()
		b, idB := dial("a", "Phone")
		defer b.Close()
		Expect(idA).ToNot(Equal(idB))

		// Each device should be listed to the other.
		devsA := readDeviceList(a, idB)
		Expect(devsA).To(BeTrue())
		devsB := readDeviceList(b, idA)
		Expect(devsB).To(BeTrue())
	})

	It("keeps a background device visible using only WebSocket control pongs", func() {
		previous := playback.StaleTimeout
		playback.StaleTimeout = 600 * time.Millisecond
		defer func() {
			handlers.Wait()
			playback.StaleTimeout = previous
		}()

		computer, computerID := dial("a", "Background computer")
		pings := make(chan struct{}, 8)
		nativePong := computer.PingHandler()
		computer.SetPingHandler(func(data string) error {
			if err := nativePong(data); err != nil {
				return err
			}
			select {
			case pings <- struct{}{}:
			default:
			}
			return nil
		})
		done := make(chan struct{})
		go func() {
			defer close(done)
			for {
				if _, _, err := computer.ReadMessage(); err != nil {
					return
				}
			}
		}()
		defer func() { computer.Close(); <-done }()

		// Four control pings span more than one idle timeout. No application
		// messages are sent by this browser after its initial registration.
		for i := 0; i < 4; i++ {
			Eventually(pings, 2*time.Second).Should(Receive())
		}
		phone, _ := dial("a", "Phone")
		defer phone.Close()
		Expect(readDeviceList(phone, computerID)).To(BeTrue())
	})

	It("delivers a state update from one browser to the peer, not to itself", func() {
		a, idA := dial("a", "Computer")
		defer a.Close()
		b, _ := dial("a", "Phone")
		defer b.Close()

		Expect(a.WriteJSON(playback.Envelope{
			V: playback.ProtocolVersion, Type: playback.TypeState,
			State: mustRaw(playback.State{
				Status: playback.StatusPlaying,
				Track:  &playback.TrackInfo{TrackID: "t1", Title: "Song", Artist: "Artist"},
				Queue:  []playback.TrackInfo{{TrackID: "t1", Title: "Song", Artist: "Artist"}},
				Repeat: "off", Volume: 0.8,
			}),
		})).To(Succeed())

		// The peer receives a state frame addressed to the playing device.
		b.SetReadDeadline(time.Now().Add(3 * time.Second))
		got := false
		for i := 0; i < 20 && !got; i++ {
			_, raw, err := b.ReadMessage()
			if err != nil {
				Fail("peer read: " + err.Error())
			}
			var env playback.Envelope
			Expect(json.Unmarshal(raw, &env)).To(Succeed())
			if env.Type == playback.TypeState && env.DeviceID == idA {
				var st playback.State
				Expect(json.Unmarshal(env.State, &st)).To(Succeed())
				Expect(st.Track.TrackID).To(Equal("t1"))
				got = true
			}
		}
		Expect(got).To(BeTrue(), "peer did not receive the state update")

		// The sender does not get its own state echoed back. It may receive
		// welcome/devices frames, but never a state frame (its own state is
		// broadcast to peers only).
		Expect(hasStateFrame(a)).To(BeFalse(), "sender should not receive its own state")
	})

	It("forwards a command from one browser to the target and relays the ack", func() {
		sender, idS := dial("a", "Phone")
		defer sender.Close()
		target, idT := dial("a", "Computer")
		defer target.Close()

		Expect(sender.WriteJSON(playback.Envelope{
			V: playback.ProtocolVersion, Type: playback.TypeCommand,
			CommandID: "cmd-e2e", To: idT,
			Args: json.RawMessage(`{"name":"pause"}`),
		})).To(Succeed())

		// Target receives the command.
		target.SetReadDeadline(time.Now().Add(3 * time.Second))
		cmdSeen := false
		for i := 0; i < 20 && !cmdSeen; i++ {
			_, raw, _ := target.ReadMessage()
			var env playback.Envelope
			Expect(json.Unmarshal(raw, &env)).To(Succeed())
			if env.Type == playback.TypeCommand && env.CommandID == "cmd-e2e" {
				cmdSeen = true
				// Target acknowledges to the sender.
				ok := true
				Expect(target.WriteJSON(playback.Envelope{
					V: playback.ProtocolVersion, Type: playback.TypeAck,
					CommandID: "cmd-e2e", To: idS, Ok: &ok,
				})).To(Succeed())
			}
		}
		Expect(cmdSeen).To(BeTrue())

		// Sender receives the relayed ack.
		sender.SetReadDeadline(time.Now().Add(3 * time.Second))
		ackSeen := false
		for i := 0; i < 20 && !ackSeen; i++ {
			_, raw, _ := sender.ReadMessage()
			var env playback.Envelope
			Expect(json.Unmarshal(raw, &env)).To(Succeed())
			if env.Type == playback.TypeAck && env.CommandID == "cmd-e2e" && env.Ok != nil && *env.Ok {
				ackSeen = true
			}
		}
		Expect(ackSeen).To(BeTrue())
	})

	It("isolates users: one user's device never sees another user's state", func() {
		ua, _ := dial("a", "A-device")
		defer ua.Close()
		ub, _ := dial("b", "B-device")
		defer ub.Close()

		Expect(ua.WriteJSON(playback.Envelope{
			V: playback.ProtocolVersion, Type: playback.TypeState,
			State: mustRaw(playback.State{
				Status: playback.StatusPlaying,
				Track:  &playback.TrackInfo{TrackID: "secret", Title: "A's Song"},
				Queue:  []playback.TrackInfo{{TrackID: "secret", Title: "A's Song"}},
				Repeat: "off",
			}),
		})).To(Succeed())

		// The other user's device may receive its own welcome frames, but it
		// must never receive user A's state.
		Expect(hasStateFrame(ub)).To(BeFalse(), "cross-user state leak")
	})

	It("rejects a WebSocket upgrade with a bad ticket", func() {
		wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/ws?ticket=not-a-ticket"
		header := http.Header{}
		header.Set("Origin", origin)
		_, resp, err := websocket.DefaultDialer.DialContext(context.Background(), wsURL, header)
		Expect(err).To(MatchError(websocket.ErrBadHandshake))
		Expect(resp).ToNot(BeNil())
		defer resp.Body.Close()
		Expect(resp.StatusCode).To(Equal(http.StatusUnauthorized))
	})

	It("rejects a WebSocket upgrade from an untrusted origin", func() {
		ticket := issueTicket("a")
		wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/ws?ticket=" + ticket
		header := http.Header{}
		header.Set("Origin", "http://evil.example.com")
		_, resp, err := websocket.DefaultDialer.DialContext(context.Background(), wsURL, header)
		Expect(err).To(MatchError(websocket.ErrBadHandshake))
		Expect(resp).ToNot(BeNil())
		defer resp.Body.Close()
		Expect(resp.StatusCode).To(Equal(http.StatusForbidden))
	})
})

// hasStateFrame reads frames for a short window and reports whether a state
// frame arrives. Welcome frames (hello/devices/snapshot) are ignored — they
// are legitimately sent to a freshly registered device.
func hasStateFrame(conn *websocket.Conn) bool {
	deadline := time.Now().Add(400 * time.Millisecond)
	for {
		conn.SetReadDeadline(deadline)
		_, raw, err := conn.ReadMessage()
		if err != nil {
			return false
		}
		var env playback.Envelope
		if json.Unmarshal(raw, &env) != nil {
			continue
		}
		if env.Type == playback.TypeState {
			return true
		}
	}
}

// readType reads frames until it finds one of the given type and returns the
// decoded envelope's device id (used for the hello frame); earlier welcome
// frames are skipped.
func readType(conn *websocket.Conn, want string) string {
	conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	for {
		_, raw, err := conn.ReadMessage()
		if err != nil {
			Fail("read: " + err.Error())
		}
		var env playback.Envelope
		Expect(json.Unmarshal(raw, &env)).To(Succeed())
		if env.Type == want {
			return env.DeviceID
		}
	}
}

// readDeviceList reads frames until a devices frame that includes wantID
// appears, returning whether it did.
func readDeviceList(conn *websocket.Conn, wantID string) bool {
	conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	for i := 0; i < 20; i++ {
		_, raw, err := conn.ReadMessage()
		if err != nil {
			return false
		}
		var env playback.Envelope
		if err := json.Unmarshal(raw, &env); err != nil {
			continue
		}
		if env.Type == playback.TypeDevices {
			var infos []playback.DeviceInfo
			if json.Unmarshal(env.Devices, &infos) == nil {
				for _, d := range infos {
					if d.ID == wantID {
						return true
					}
				}
			}
		}
	}
	return false
}

func mustRaw(v any) json.RawMessage {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return b
}
