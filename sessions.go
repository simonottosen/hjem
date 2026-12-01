package hjem

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"strings"
	"sync"
	"time"
)

const (
	// finishedSessionTTL is how long a finished lookup stays readable. The
	// frontend stops polling as soon as it sees "done", so this only needs to
	// outlast a user reloading the tab and wanting their result back.
	finishedSessionTTL = 15 * time.Minute

	// maxLookupDuration is a safety valve, not the normal path: an in-flight
	// lookup is never evicted on age, because eviction cancels it and killing
	// live work would be worse than holding the memory. But a wedged lookup
	// would then occupy a slot under maxActiveSessions forever, so one that
	// has run implausibly long is cancelled. A 500 m radius in central
	// Copenhagen — ~10k addresses, Boliga dominating — takes about 4 minutes.
	maxLookupDuration = 30 * time.Minute

	// maxActiveSessions caps concurrent in-flight lookups. Each one issues
	// dozens of outbound Boliga requests against a shared rate limit, so
	// admitting unbounded lookups degrades every user rather than just the
	// newest. Finished sessions do not count against it: they hold memory
	// until the TTL evicts them, but they no longer do work.
	maxActiveSessions = 8

	// maxClientLookups caps how many lookups one client may start within
	// clientLookupWindow. maxActiveSessions bounds the work in flight but not
	// whose it is: eight POSTs from a single loop leave every other visitor a
	// 429, and each lookup also spends thousands of outbound requests under
	// our IP and our Adressevælger token.
	//
	// Counted on starts inside a window rather than on sessions still running,
	// because a lookup that fails early — an address nobody can resolve, DAR
	// unreachable — finishes in milliseconds and hands its slot straight back.
	// A cap on concurrency alone would therefore not bind at all on the loop
	// that is cheapest to run. The window is wider than the slowest lookup
	// measured (~4 minutes), so it bounds concurrency as a side effect: three
	// starts in five minutes cannot become a fourth live lookup.
	//
	// A lookup that fails costs the same budget as one that succeeds. At the
	// moment of admission there is nothing to tell the two apart, and
	// refunding the cheap failures afterwards would exempt precisely the loop
	// this exists to stop.
	maxClientLookups   = 3
	clientLookupWindow = 5 * time.Minute
)

var (
	// These reach the browser as the error text of a 429, a 404 and a 403, so
	// they are phrased in Danish like the progress messages.
	ErrTooManySessions      = errors.New("for mange samtidige søgninger — prøv igen om et øjeblik")
	ErrTooManyClientLookups = errors.New("for mange søgninger fra denne forbindelse — prøv igen om et par minutter")
	ErrUnknownSession       = errors.New("ukendt eller udløbet søgning")
	ErrWrongIngestToken     = errors.New("uploaden hører ikke til denne søgning")
)

// lookupSession is the state of one lookup: previously the server held a
// single Progress and a single cancel func, so a second user searching
// cancelled the first user's lookup and overwrote their progress. Giving each
// lookup its own means concurrent users no longer interfere.
type lookupSession struct {
	ID string

	// Token is what proves a Boliga upload came from the browser that started
	// this lookup. The id cannot: it travels in every progress-poll URL and
	// sits in client-side JS, so anyone who sees one could otherwise post
	// fabricated sales into a stranger's valuation, where they would be
	// counted in the comps estimate. The token is handed out once, in the
	// response to the POST that starts the lookup, and never echoed again.
	Token string

	Progress  *Progress
	ctx       context.Context
	cancel    context.CancelFunc
	createdAt time.Time

	// abandoned marks a session cancelled by its own client while its lookup
	// may still be running. Guarded by sessionStore.mu. See Cancel.
	abandoned bool

	// boligaIngest carries the browser's fetched sales to the waiting lookup
	// goroutine. Buffered so the HTTP handler can hand off and return without
	// caring whether anyone is still listening — a POST that arrives after the
	// lookup gave up waiting must not block the request.
	//
	// boligaMu guards boligaClosed and the handoff together. A session stays
	// addressable for fifteen minutes after its lookup finishes, so without the
	// flag a late or duplicate upload would be answered "accepted" and then
	// held, unread, for the rest of that quarter of an hour.
	boligaMu     sync.Mutex
	boligaClosed bool
	boligaIngest chan *BoligaIngest
}

// offerBoligaIngest hands the browser's sales to the waiting lookup, reporting
// whether anyone took them.
func (s *lookupSession) offerBoligaIngest(ing *BoligaIngest) bool {
	s.boligaMu.Lock()
	defer s.boligaMu.Unlock()

	if s.boligaClosed {
		return false
	}
	select {
	case s.boligaIngest <- ing:
		return true
	default:
		return false
	}
}

// closeBoligaIngest stops accepting uploads and releases any that arrived but
// were never read. Taking the same lock as offerBoligaIngest is what makes the
// release final: no send can slip in behind the drain and be retained until the
// session is evicted.
func (s *lookupSession) closeBoligaIngest() {
	s.boligaMu.Lock()
	defer s.boligaMu.Unlock()

	s.boligaClosed = true
	select {
	case <-s.boligaIngest:
	default:
	}
}

type sessionStore struct {
	mu       sync.Mutex
	sessions map[string]*lookupSession

	// clientStarts holds, per client, when that client's recent lookups began.
	// Deliberately not derived from the sessions map: Create deletes the
	// caller's own previous session when asked to, and finished ones are
	// evicted once their TTL runs out, so a count taken from the map would be
	// reset both by a parameter the client chooses and by waiting.
	clientStarts map[string][]time.Time

	finishedTTL  time.Duration
	maxDuration  time.Duration
	maxActive    int
	maxClient    int
	clientWindow time.Duration
	now          func() time.Time
}

func newSessionStore() *sessionStore {
	return &sessionStore{
		sessions:     map[string]*lookupSession{},
		clientStarts: map[string][]time.Time{},
		finishedTTL:  finishedSessionTTL,
		maxDuration:  maxLookupDuration,
		maxActive:    maxActiveSessions,
		maxClient:    maxClientLookups,
		clientWindow: clientLookupWindow,
		now:          time.Now,
	}
}

// Admit charges a lookup to client and reports whether that client still has
// budget for it. Charged on the attempt rather than on the session that
// follows, so a client hammering an already full server pays for the attempts
// it is being turned away on too.
func (st *sessionStore) Admit(client string) error {
	st.mu.Lock()
	defer st.mu.Unlock()

	now := st.now()
	cutoff := now.Add(-st.clientWindow)
	// Every client, not only this one. Like evictLocked, the map is cleaned
	// when it is touched: a client that has gone away has no other moment at
	// which its entry could be dropped.
	for key, starts := range st.clientStarts {
		if kept := startsAfter(starts, cutoff); len(kept) > 0 {
			st.clientStarts[key] = kept
		} else {
			delete(st.clientStarts, key)
		}
	}

	starts := st.clientStarts[client]
	if len(starts) >= st.maxClient {
		return fmt.Errorf("%w (%d inden for %s)", ErrTooManyClientLookups, len(starts), st.clientWindow)
	}
	st.clientStarts[client] = append(starts, now)

	return nil
}

// startsAfter drops the starts at or before cutoff. Appended in order, so the
// first one still inside the window is where the rest of them begin.
func startsAfter(starts []time.Time, cutoff time.Time) []time.Time {
	for i, t := range starts {
		if t.After(cutoff) {
			return starts[i:]
		}
	}
	return nil
}

// Create registers a new session. previousID, when it names a live session,
// is cancelled first: a client starting a new search still replaces its own
// in-flight one, but no longer anyone else's. Ids are unguessable, so knowing
// one is what proves the caller started it.
func (st *sessionStore) Create(previousID string) (*lookupSession, error) {
	st.mu.Lock()
	defer st.mu.Unlock()

	st.evictLocked()

	// The previous lookup still counts here: being replaced stops it no sooner
	// than a closed tab does, so it keeps its slot until its goroutine returns
	// (see Cancel). Checked before it is cancelled, so a refusal leaves the
	// client the search it already had rather than neither.
	if n := st.countActiveLocked(); n >= st.maxActive {
		return nil, fmt.Errorf("%w (%d aktive)", ErrTooManySessions, n)
	}

	// An abandoned one is already cancelled. A finished one holds no slot and
	// has no goroutine left to release it, so it goes now.
	if prev, ok := st.sessions[previousID]; ok && !prev.abandoned {
		prev.cancel()
		if prev.Progress.Finished() {
			delete(st.sessions, previousID)
		} else {
			prev.abandoned = true
		}
	}

	ctx, cancel := context.WithCancel(context.Background())
	p := NewProgress()
	// Same clock as the store, so that "finished 15 minutes ago" means the
	// same thing on both sides of the eviction check. Assigned before the
	// lookup goroutine exists, so nothing races on it.
	p.now = st.now
	sess := &lookupSession{
		ID:           newSessionID(),
		Token:        newSessionID(),
		Progress:     p,
		ctx:          ctx,
		cancel:       cancel,
		createdAt:    st.now(),
		boligaIngest: make(chan *BoligaIngest, 1),
	}
	st.sessions[sess.ID] = sess

	return sess, nil
}

// Get returns a session by id. A miss — replaced, or aged out — is reported
// as such rather than as an idle-looking progress event, so the caller can
// stop polling an id that will never advance.
func (st *sessionStore) Get(id string) (*lookupSession, bool) {
	st.mu.Lock()
	defer st.mu.Unlock()

	st.evictLocked()

	sess, ok := st.sessions[id]
	if ok && sess.abandoned {
		return nil, false
	}
	return sess, ok
}

// Cancel abandons an in-flight session, reporting whether there was one. It is
// what a closed tab sends: nobody is left to read the result, so the lookup is
// told to stop and its id stops answering at once.
//
// Its slot under maxActiveSessions is not given back here, only by Release
// once the lookup goroutine has actually returned. runLookup notices
// cancellation only between stages, and some stages — the DAR radius search,
// the server-side Boliga fetch, Dingeo — do not watch the context at all, so
// the goroutine can carry on for minutes. Freeing the slot while it does would
// let a closed tab's work and a newly admitted lookup run side by side past
// the cap the slot exists to enforce. A goroutine that never returns is still
// bounded by maxLookupDuration in evictLocked.
//
// A finished session is left alone. It holds no slot, and the browser cannot
// know exactly when it finished — the page holds a delivered result back for
// a moment so the map can settle — so a tab closed in that moment would
// otherwise throw away the result that finishedSessionTTL keeps for a reload.
func (st *sessionStore) Cancel(id string) bool {
	st.mu.Lock()
	defer st.mu.Unlock()

	sess, ok := st.sessions[id]
	if !ok || sess.abandoned || sess.Progress.Finished() {
		return false
	}
	sess.cancel()
	sess.abandoned = true
	return true
}

// Release is called by the lookup goroutine on its way out, and drops the
// session if its client abandoned it — the point at which its slot is really
// free. A session nobody cancelled is left to finishedSessionTTL as usual.
func (st *sessionStore) Release(sess *lookupSession) {
	st.mu.Lock()
	defer st.mu.Unlock()

	if sess.abandoned && st.sessions[sess.ID] == sess {
		delete(st.sessions, sess.ID)
	}
}

// evictLocked drops finished sessions past their TTL and cancels in-flight
// ones that have exceeded maxLookupDuration. Eviction is driven by Create and
// Get rather than a background ticker: the map only grows when it is touched,
// so there is nothing to clean up in between.
func (st *sessionStore) evictLocked() {
	now := st.now()
	for id, sess := range st.sessions {
		// The two branches deliberately measure from different instants: a
		// finished lookup is retained from when it finished, an in-flight one
		// is cancelled on how long it has been running. Measuring both from
		// createdAt would evict a slow lookup's result the moment it arrived.
		switch finishedAt, finished := sess.Progress.FinishedAt(); {
		case finished:
			if now.Sub(finishedAt) >= st.finishedTTL {
				delete(st.sessions, id)
			}
		case now.Sub(sess.createdAt) >= st.maxDuration:
			log.Printf("Lookup session %s exceeded %s; cancelling", id, st.maxDuration)
			sess.cancel()
			delete(st.sessions, id)
		}
	}
}

func (st *sessionStore) countActiveLocked() int {
	var n int
	for _, sess := range st.sessions {
		if !sess.Progress.Finished() {
			n++
		}
	}
	return n
}

func (st *sessionStore) PrometheusMetrics() string {
	st.mu.Lock()
	total, active := len(st.sessions), st.countActiveLocked()
	st.mu.Unlock()

	var b strings.Builder
	fmt.Fprintf(&b, "# HELP hjem_lookup_sessions Lookup sessions currently held in memory, by state.\n")
	fmt.Fprintf(&b, "# TYPE hjem_lookup_sessions gauge\n")
	fmt.Fprintf(&b, "hjem_lookup_sessions{state=\"active\"} %d\n", active)
	fmt.Fprintf(&b, "hjem_lookup_sessions{state=\"finished\"} %d\n", total-active)

	return b.String()
}

// newSessionID returns an unguessable id. Guessability is the access control
// here: a client that knows an id can cancel that lookup and read its result.
// crypto/rand.Read never returns an error as of Go 1.24.
func newSessionID() string {
	var b [16]byte
	rand.Read(b[:])
	return hex.EncodeToString(b[:])
}
