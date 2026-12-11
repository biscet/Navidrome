package playbackapi

import (
	"net/http"
	"net/http/httptest"
	"testing"

	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"
)

func TestPlaybackAPI(t *testing.T) {
	RegisterFailHandler(Fail)
	RunSpecs(t, "PlaybackAPI Suite")
}

var _ = Describe("originAllowed", func() {
	makeReq := func(origin, host, xfProto string) *http.Request {
		req := httptest.NewRequest("GET", "http://"+host+"/api/playback/ws", nil)
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		if xfProto != "" {
			req.Header.Set("X-Forwarded-Proto", xfProto)
		}
		return req
	}

	It("allows requests from the same host and scheme", func() {
		Expect(originAllowed(makeReq("http://navidrome.lan:4533", "navidrome.lan:4533", ""))).To(BeTrue())
	})

	It("allows https origins behind a proxy with X-Forwarded-Proto", func() {
		Expect(originAllowed(makeReq("https://music.example.com", "music.example.com", "https"))).To(BeTrue())
	})

	It("rejects a different host", func() {
		Expect(originAllowed(makeReq("http://evil.example.com", "navidrome.lan:4533", ""))).To(BeFalse())
	})

	It("rejects missing origin", func() {
		Expect(originAllowed(makeReq("", "navidrome.lan:4533", ""))).To(BeFalse())
	})

	It("rejects non-http origins", func() {
		Expect(originAllowed(makeReq("file://", "navidrome.lan:4533", ""))).To(BeFalse())
	})

	It("rejects scheme mismatch without proxy header", func() {
		Expect(originAllowed(makeReq("https://navidrome.lan:4533", "navidrome.lan:4533", ""))).To(BeFalse())
	})
})
