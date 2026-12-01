package hjem

import (
	"errors"
	"math"
	"net/http"
	"strconv"
	"sync"
	"time"
)

// The address list and the map's locate ask Adressevælgeren on the caller's
// behalf, for free and without the lookup budget. Left open, that is a free
// Danish address API on our IP and token, and a bot scraping through it could
// get both blocked for everyone.
//
// People and bots differ less in how fast they ask than in how long they keep
// it up: typing makes a short burst, then stops while the list is read. So
// each client gets a generous burst that refills at a steady rate (a token
// bucket). A burst of 60 suggestions is ten or more addresses typed back to
// back, and the 200 ms pause the list waits for keeps even a fast typist to a
// couple of requests a second; one a second after that is far above any
// person's pace and far below a scraper's.
const (
	suggestBurst = 60
	suggestEvery = time.Second
	// The map asks once per address it is opened on.
	locateBurst = 20
	locateEvery = 10 * time.Second
)

// These reach the browser as the error text of a 429 and a 403.
var (
	ErrTooManyAddressRequests = errors.New("for mange adresseopslag fra denne forbindelse — vent et øjeblik")
	ErrCrossSite              = errors.New("adresseopslag er kun for hjems egne sider")
)

// rateLimiter keeps a token bucket per client. A nil one allows everything:
// tests that build a server by hand get no limits, as they get no BBR.
type rateLimiter struct {
	mu      sync.Mutex
	burst   float64
	every   time.Duration
	buckets map[string]*tokenBucket
	now     func() time.Time
	pruned  time.Time
}

type tokenBucket struct {
	tokens float64
	at     time.Time
}

// newRateLimiter allows burst requests at once, and one more each time every
// passes.
func newRateLimiter(burst int, every time.Duration) *rateLimiter {
	return &rateLimiter{
		burst:   float64(burst),
		every:   every,
		buckets: map[string]*tokenBucket{},
		now:     time.Now,
	}
}

// allow takes a token from client's bucket, or says how long until there is
// one.
func (l *rateLimiter) allow(client string) (bool, time.Duration) {
	if l == nil {
		return true, 0
	}
	l.mu.Lock()
	defer l.mu.Unlock()

	now := l.now()
	l.pruneLocked(now)

	b, ok := l.buckets[client]
	if !ok {
		b = &tokenBucket{tokens: l.burst, at: now}
		l.buckets[client] = b
	}
	b.tokens = min(l.burst, b.tokens+float64(now.Sub(b.at))/float64(l.every))
	b.at = now
	if b.tokens >= 1 {
		b.tokens--
		return true, 0
	}
	return false, time.Duration((1 - b.tokens) * float64(l.every))
}

// A bucket untouched for long enough to have refilled is the same as no
// bucket, so it is dropped; otherwise every client ever seen would stay in
// memory. Swept at most once per refill time, so the cost is spread thin.
func (l *rateLimiter) pruneLocked(now time.Time) {
	refill := time.Duration(l.burst) * l.every
	if now.Sub(l.pruned) < refill {
		return
	}
	l.pruned = now
	for client, b := range l.buckets {
		if now.Sub(b.at) >= refill {
			delete(l.buckets, client)
		}
	}
}

// refuseOverLimit answers 429 when the caller has used up its allowance, and
// reports whether it did.
func refuseOverLimit(w http.ResponseWriter, r *http.Request, l *rateLimiter) bool {
	ok, wait := l.allow(clientKey(r))
	if ok {
		return false
	}
	w.Header().Set("Retry-After", strconv.Itoa(int(math.Ceil(wait.Seconds()))))
	replyJSONErr(w, ErrTooManyAddressRequests, http.StatusTooManyRequests)
	return true
}

// refuseCrossSite answers 403 to a request a browser made for another
// website's page — someone using these endpoints as their own address API —
// and reports whether it did. Browsers set Sec-Fetch-Site themselves and a
// page cannot change it; a script can, and a request without it (an older
// browser, curl) passes, so this turns away the free-riding website, not a
// determined bot. The per-client limit is for those.
func refuseCrossSite(w http.ResponseWriter, r *http.Request) bool {
	if r.Header.Get("Sec-Fetch-Site") != "cross-site" {
		return false
	}
	replyJSONErr(w, ErrCrossSite, http.StatusForbidden)
	return true
}
