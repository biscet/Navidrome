package playback

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/navidrome/navidrome/log"
	"github.com/navidrome/navidrome/model/id"
)

// TicketTTL is how long an unused ticket stays valid.
var TicketTTL = 60 * time.Second

var ErrTicketInvalid = errors.New("invalid or expired playback ticket")

// ticket binds a short-lived, single-use credential to a user. Tickets are
// created by an authenticated HTTP request and consumed exactly once by the
// WebSocket handshake, so no long-lived token appears in a URL.
type ticket struct {
	userID    string
	createdAt time.Time
}

type TicketService struct {
	mu      sync.Mutex
	tickets map[string]ticket

	stop    chan struct{}
	stopped sync.Once
}

func NewTicketService() *TicketService {
	s := &TicketService{
		tickets: map[string]ticket{},
		stop:    make(chan struct{}),
	}
	go s.sweepLoop()
	return s
}

func (s *TicketService) Stop() {
	s.stopped.Do(func() { close(s.stop) })
}

func (s *TicketService) sweepLoop() {
	ticker := time.NewTicker(30 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-s.stop:
			return
		case <-ticker.C:
			now := time.Now()
			s.mu.Lock()
			for k, t := range s.tickets {
				if now.Sub(t.createdAt) > TicketTTL {
					delete(s.tickets, k)
				}
			}
			s.mu.Unlock()
		}
	}
}

// Issue creates a new ticket for the user.
func (s *TicketService) Issue(ctx context.Context, userID string) (string, error) {
	value := id.NewRandom()
	s.mu.Lock()
	s.tickets[value] = ticket{userID: userID, createdAt: time.Now()}
	s.mu.Unlock()
	log.Trace(ctx, "Playback ticket issued", "user", userID)
	return value, nil
}

// Consume validates and deletes a ticket. It returns the bound user id.
func (s *TicketService) Consume(ctx context.Context, value string) (string, error) {
	s.mu.Lock()
	t, ok := s.tickets[value]
	if ok {
		delete(s.tickets, value)
	}
	s.mu.Unlock()
	if !ok {
		log.Warn(ctx, "Playback ticket not found (expired or already used)")
		return "", ErrTicketInvalid
	}
	if time.Since(t.createdAt) > TicketTTL {
		return "", ErrTicketInvalid
	}
	log.Trace(ctx, "Playback ticket consumed", "user", t.userID)
	return t.userID, nil
}
