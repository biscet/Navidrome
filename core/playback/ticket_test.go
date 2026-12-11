package playback

import (
	"context"
	"time"

	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"
)

var _ = Describe("TicketService", func() {
	var (
		svc *TicketService
		ctx = context.Background()
	)

	BeforeEach(func() {
		svc = NewTicketService()
	})

	AfterEach(func() {
		svc.Stop()
	})

	It("issues and consumes a ticket exactly once", func() {
		ticket, err := svc.Issue(ctx, "user-1")
		Expect(err).ToNot(HaveOccurred())
		Expect(ticket).ToNot(BeEmpty())

		userID, err := svc.Consume(ctx, ticket)
		Expect(err).ToNot(HaveOccurred())
		Expect(userID).To(Equal("user-1"))

		// Second use must fail (one-shot).
		_, err = svc.Consume(ctx, ticket)
		Expect(err).To(MatchError(ErrTicketInvalid))
	})

	It("rejects unknown tickets", func() {
		_, err := svc.Consume(ctx, "bogus")
		Expect(err).To(MatchError(ErrTicketInvalid))
	})

	It("expires unused tickets", func() {
		oldTTL := TicketTTL
		TicketTTL = 30 * time.Millisecond
		defer func() { TicketTTL = oldTTL }()

		ticket, err := svc.Issue(ctx, "user-1")
		Expect(err).ToNot(HaveOccurred())
		time.Sleep(50 * time.Millisecond)
		_, err = svc.Consume(ctx, ticket)
		Expect(err).To(MatchError(ErrTicketInvalid))
	})

	It("binds tickets to distinct users", func() {
		t1, _ := svc.Issue(ctx, "user-1")
		t2, _ := svc.Issue(ctx, "user-2")
		u1, _ := svc.Consume(ctx, t1)
		u2, _ := svc.Consume(ctx, t2)
		Expect(u1).To(Equal("user-1"))
		Expect(u2).To(Equal("user-2"))
	})
})
