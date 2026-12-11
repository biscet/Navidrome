// Package playbackapi exposes the playback (devices) endpoints:
//
//	POST /api/playback/ticket - exchange the authenticated session for a
//	     short-lived, single-use ticket (no long-lived token in URLs).
//	GET  /api/playback/ws?ticket=... - the WebSocket hub connection.
//
// Ticket requests use native API authentication. WebSocket upgrades are
// authenticated by a single-use ticket and inherit the server base path.
package playbackapi

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/deluan/rest"
	"github.com/go-chi/chi/v5"
	"github.com/gorilla/websocket"
	"github.com/navidrome/navidrome/core/playback"
	"github.com/navidrome/navidrome/log"
	"github.com/navidrome/navidrome/model"
	"github.com/navidrome/navidrome/model/request"
	"github.com/navidrome/navidrome/server"
)

type Router struct {
	http.Handler
	ds      model.DataStore
	hub     *playback.Hub
	tickets *playback.TicketService
}

func New(ds model.DataStore, hub *playback.Hub, tickets *playback.TicketService) *Router {
	api := &Router{ds: ds, hub: hub, tickets: tickets}
	api.Handler = api.routes()
	return api
}

func (api *Router) routes() http.Handler {
	r := chi.NewRouter()
	r.With(server.Authenticator(api.ds), server.JWTRefresher).Post("/ticket", api.createTicket)
	r.Get("/ws", api.webSocket)
	return r
}

// createTicket exchanges the authenticated session for a short-lived,
// single-use ticket used to open the WebSocket.
func (api *Router) createTicket(w http.ResponseWriter, r *http.Request) {
	user, ok := request.UserFrom(r.Context())
	if !ok {
		_ = rest.RespondWithError(w, http.StatusUnauthorized, "Not authenticated")
		return
	}
	ticket, err := api.tickets.Issue(r.Context(), user.ID)
	if err != nil {
		_ = rest.RespondWithError(w, http.StatusInternalServerError, "Could not issue ticket")
		return
	}
	_ = rest.RespondWithJSON(w, http.StatusOK, map[string]string{"ticket": ticket})
}

var upgrader = websocket.Upgrader{
	ReadBufferSize:  1024,
	WriteBufferSize: 1024,
	// The Origin header is validated per-request below.
	CheckOrigin: func(r *http.Request) bool { return true },
}

// originAllowed compares the request Origin with the server address,
// including the reverse-proxy forwarded scheme/host and base path.
func originAllowed(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		origin = r.Header.Get("Sec-Web-Socket-Origin")
	}
	if origin == "" {
		return false
	}
	o, err := url.Parse(origin)
	if err != nil || (o.Scheme != "http" && o.Scheme != "https") {
		return false
	}
	if o.Host != r.Host {
		return false
	}
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	if xfProto := r.Header.Get("X-Forwarded-Proto"); xfProto != "" {
		scheme = strings.Split(xfProto, ",")[0]
	}
	return o.Scheme == scheme
}

func (api *Router) webSocket(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if !originAllowed(r) {
		log.Warn(ctx, "Rejected playback WS connection from untrusted origin", "origin", r.Header.Get("Origin"), "host", r.Host)
		http.Error(w, "Origin not allowed", http.StatusForbidden)
		return
	}
	ticket := r.URL.Query().Get("ticket")
	userID, err := api.tickets.Consume(ctx, ticket)
	if err != nil {
		http.Error(w, "Invalid ticket", http.StatusUnauthorized)
		return
	}
	// The user must still exist (e.g. not deleted after ticket issue).
	usr, err := api.ds.User(ctx).Get(userID)
	if err != nil {
		log.Warn(ctx, "Rejected playback WS: user not found", err)
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		log.Debug(ctx, "Playback WS upgrade failed", err)
		return
	}
	defer conn.Close()
	conn.SetReadLimit(playback.MaxMessageBytes)

	// The first message must be "register" carrying the device name.
	_ = conn.SetReadDeadline(time.Now().Add(playback.RegisterTimeout))
	first, raw, err := conn.ReadMessage()
	if err != nil || first != websocket.TextMessage {
		return
	}
	devName, ok := decodeRegisterName(raw)
	if !ok {
		return
	}
	dev, err := api.hub.AddDevice(ctx, usr.ID, devName, conn)
	if err != nil {
		return
	}
	defer api.hub.RemoveDevice(usr.ID, dev.ID())

	idleTimeout := playback.StaleTimeout
	_ = conn.SetReadDeadline(time.Now().Add(idleTimeout))
	for {
		messageType, message, err := conn.ReadMessage()
		if err != nil {
			if !websocket.IsUnexpectedCloseError(err, websocket.CloseGoingAway, websocket.CloseNormalClosure) {
				log.Debug(ctx, "Playback WS read ended", "device", dev.ID(), err)
			}
			return
		}
		if messageType == websocket.TextMessage {
			api.hub.HandleMessage(dev, message)
			_ = conn.SetReadDeadline(time.Now().Add(idleTimeout))
		}
	}
}

func decodeRegisterName(raw []byte) (string, bool) {
	var env struct {
		V    int    `json:"v"`
		Type string `json:"t"`
		Name string `json:"name"`
	}
	if err := json.Unmarshal(raw, &env); err != nil {
		return "", false
	}
	return env.Name, env.V == playback.ProtocolVersion && env.Type == "register" && len(env.Name) <= playback.MaxNameLen
}
