package hjem

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync/atomic"
	"testing"
	"time"
)

// fakeClock is a time.Now that only moves when told to.
type fakeClock struct{ t time.Time }

func (c *fakeClock) now() time.Time          { return c.t }
func (c *fakeClock) advance(d time.Duration) { c.t = c.t.Add(d) }

func limiterAt(clock *fakeClock, burst int, every time.Duration) *rateLimiter {
	l := newRateLimiter(burst, every)
	l.now = clock.now
	return l
}

func TestRateLimiterAllowsABurstThenRefills(t *testing.T) {
	clock := &fakeClock{t: time.Unix(1_800_000_000, 0)}
	l := limiterAt(clock, 3, time.Second)

	for i := range 3 {
		if ok, _ := l.allow("a"); !ok {
			t.Fatalf("request %d of the burst was refused", i+1)
		}
	}
	ok, wait := l.allow("a")
	if ok || wait != time.Second {
		t.Fatalf("past the burst: allowed=%v wait=%v, want refused for 1s", ok, wait)
	}

	// Another client has its own allowance.
	if ok, _ := l.allow("b"); !ok {
		t.Error("a second client was refused for the first one's requests")
	}

	clock.advance(time.Second)
	if ok, _ := l.allow("a"); !ok {
		t.Error("one interval later there was still no token")
	}
	if ok, _ := l.allow("a"); ok {
		t.Error("one interval refilled more than one token")
	}
}

// A bucket that has refilled is the same as none, so it does not have to stay
// in memory.
func TestRateLimiterForgetsIdleClients(t *testing.T) {
	clock := &fakeClock{t: time.Unix(1_800_000_000, 0)}
	l := limiterAt(clock, 2, time.Second)
	l.allow("idle")
	clock.advance(2 * time.Second)
	l.allow("busy")

	if _, kept := l.buckets["idle"]; kept {
		t.Error("a client idle for a full refill was kept")
	}
	if ok, _ := l.allow("idle"); !ok {
		t.Error("a forgotten client came back without its allowance")
	}
}

func suggestFrom(t *testing.T, s *server, q, ip string, header http.Header) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/api/suggest?q="+url.QueryEscape(q), nil)
	req.RemoteAddr = ip + ":1234"
	for k, v := range header {
		req.Header[k] = v
	}
	rec := httptest.NewRecorder()
	s.Routes().ServeHTTP(rec, req)
	return rec
}

func countingAV(t *testing.T) *atomic.Int32 {
	var asked atomic.Int32
	avTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		asked.Add(1)
		w.Write([]byte(`{"status":"ok","fund":[{"type":"adresse","id":"a","titel":"Flensborggade 40, 4. tv, 1669 København V"}]}`))
	})
	return &asked
}

func TestSuggestIsLimitedPerClient(t *testing.T) {
	countingAV(t)
	s := &server{sessions: newSessionStore(), suggestLimit: newRateLimiter(2, time.Hour)}

	for i := range 2 {
		if rec := suggestFrom(t, s, "Flensborggade", "203.0.113.7", nil); rec.Code != http.StatusOK {
			t.Fatalf("request %d: status %d", i+1, rec.Code)
		}
	}
	rec := suggestFrom(t, s, "Flensborggade", "203.0.113.7", nil)
	if rec.Code != http.StatusTooManyRequests || rec.Header().Get("Retry-After") == "" {
		t.Errorf("over the limit: status %d, Retry-After %q, want 429 with a wait", rec.Code, rec.Header().Get("Retry-After"))
	}
	if rec := suggestFrom(t, s, "Flensborggade", "203.0.113.8", nil); rec.Code != http.StatusOK {
		t.Errorf("another client: status %d, want 200", rec.Code)
	}

	// Text too short to look up costs nothing, so it is not charged either.
	s.suggestLimit = newRateLimiter(1, time.Hour)
	suggestFrom(t, s, "fl", "203.0.113.9", nil)
	if rec := suggestFrom(t, s, "Flensborggade", "203.0.113.9", nil); rec.Code != http.StatusOK {
		t.Errorf("after a short query: status %d, want 200", rec.Code)
	}
}

func TestLocateIsLimitedPerClient(t *testing.T) {
	s := &server{dc: fixedCacher{{DawaID: "a"}}, locateLimit: newRateLimiter(1, time.Hour)}
	if rec, _ := locate(t, s, "Flensborggade+40"); rec.Code != http.StatusOK {
		t.Fatalf("first: status %d", rec.Code)
	}
	if rec, _ := locate(t, s, "Flensborggade+40"); rec.Code != http.StatusTooManyRequests {
		t.Errorf("second: status %d, want 429", rec.Code)
	}
}

// The same prefix typed again, by anyone and in any case, is answered from
// memory.
func TestSuggestAnswersRepeatsFromCache(t *testing.T) {
	asked := countingAV(t)
	s := &server{sessions: newSessionStore(), suggestions: newSuggestCache()}

	suggestFrom(t, s, "Flensborggade", "203.0.113.7", nil)
	rec := suggestFrom(t, s, "flensborggade", "203.0.113.8", nil)

	if rec.Code != http.StatusOK || asked.Load() != 1 {
		t.Errorf("status %d, Adressevælger asked %d times, want 200 and once", rec.Code, asked.Load())
	}
}

func TestSuggestCacheExpires(t *testing.T) {
	clock := &fakeClock{t: time.Unix(1_800_000_000, 0)}
	c := newSuggestCache()
	c.now = clock.now
	c.put("Vestergade", []avSuggestion{{Titel: "Vestergade 1", Kind: "husnummer"}})

	clock.advance(suggestCacheTTL - time.Second)
	if _, ok := c.get("VESTERGADE"); !ok {
		t.Error("a fresh entry was missed")
	}
	clock.advance(time.Second)
	if _, ok := c.get("Vestergade"); ok {
		t.Error("an entry outlived its ten minutes")
	}
}

// Another website's page may not use the address endpoints as its own API;
// our page, and a client that sends no such header, may.
func TestAddressEndpointsRefuseCrossSite(t *testing.T) {
	asked := countingAV(t)
	s := &server{sessions: newSessionStore(), dc: fixedCacher{{DawaID: "a"}}}

	cross := http.Header{"Sec-Fetch-Site": {"cross-site"}}
	if rec := suggestFrom(t, s, "Flensborggade", "203.0.113.7", cross); rec.Code != http.StatusForbidden {
		t.Errorf("cross-site suggest: status %d, want 403", rec.Code)
	}
	if asked.Load() != 0 {
		t.Error("a cross-site request reached Adressevælger")
	}

	req := httptest.NewRequest(http.MethodGet, "/api/locate?q=Flensborggade+40", nil)
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	rec := httptest.NewRecorder()
	s.Routes().ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Errorf("cross-site locate: status %d, want 403", rec.Code)
	}

	for _, h := range []http.Header{{"Sec-Fetch-Site": {"same-origin"}}, nil} {
		if rec := suggestFrom(t, s, "Flensborggade", "203.0.113.7", h); rec.Code != http.StatusOK {
			t.Errorf("Sec-Fetch-Site %v: status %d, want 200", h, rec.Code)
		}
	}
}

// Past the cap, a request waits its turn; one that waits too long gives up
// with a reason the page can show, rather than piling up.
func TestAdressevaelgerRequestsAreCapped(t *testing.T) {
	var inFlight, most atomic.Int32
	release := make(chan struct{})
	avTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		n := inFlight.Add(1)
		for {
			m := most.Load()
			if n <= m || most.CompareAndSwap(m, n) {
				break
			}
		}
		<-release
		inFlight.Add(-1)
		w.Write([]byte(`{"status":"ok","fund":[]}`))
	})

	done := make(chan error, avMaxInFlight+1)
	for range avMaxInFlight + 1 {
		go func() {
			var out avSearchResponse
			done <- avGet("/adresser/soeg", nil, &out)
		}()
	}
	// The ninth cannot start until one of the eight finishes.
	for inFlight.Load() < avMaxInFlight {
		time.Sleep(time.Millisecond)
	}
	time.Sleep(20 * time.Millisecond)
	if n := inFlight.Load(); n != avMaxInFlight {
		t.Errorf("%d requests in flight, want the cap of %d", n, avMaxInFlight)
	}
	close(release)
	for range avMaxInFlight + 1 {
		if err := <-done; err != nil {
			t.Errorf("a queued request failed: %v", err)
		}
	}
	if m := most.Load(); m != avMaxInFlight {
		t.Errorf("at most %d in flight, want %d", m, avMaxInFlight)
	}

	// Every slot taken and kept: the next request gives up.
	defer func(w time.Duration) { avSlotWait = w }(avSlotWait)
	avSlotWait = 10 * time.Millisecond
	for range avMaxInFlight {
		avSlots <- struct{}{}
	}
	defer func() {
		for range avMaxInFlight {
			<-avSlots
		}
	}()
	var out avSearchResponse
	if err := avGet("/adresser/soeg", nil, &out); !errors.Is(err, ErrAVBusy) {
		t.Errorf("with every slot taken: err %v, want ErrAVBusy", err)
	}
}
