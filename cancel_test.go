package hjem

import (
	"errors"
	"net/http/httptest"
	"strings"
	"testing"
)

// A tab closed mid-lookup cancels it, but some stages do not watch the context
// and run on for minutes. The slot is what keeps outbound work under the cap,
// so it is held until the goroutine has returned — and then given back, or
// eight abandoned tabs would lock everyone out.
func TestSessionStoreCancelHoldsSlotUntilLookupReturns(t *testing.T) {
	st, _ := newTestStore()

	var sessions []*lookupSession
	for i := 0; i < st.maxActive; i++ {
		sess, err := st.Create("")
		if err != nil {
			t.Fatalf("Create %d of %d: %v", i+1, st.maxActive, err)
		}
		sessions = append(sessions, sess)
	}
	if _, err := st.Create(""); !errors.Is(err, ErrTooManySessions) {
		t.Fatalf("over the cap: got err %v, want ErrTooManySessions", err)
	}

	if !st.Cancel(sessions[0].ID) {
		t.Fatal("Cancel reported a live session as unknown")
	}
	if sessions[0].ctx.Err() == nil {
		t.Error("the cancelled lookup's context is still live")
	}
	if sessions[1].ctx.Err() != nil {
		t.Error("cancelling one lookup cancelled another")
	}
	if _, ok := st.Get(sessions[0].ID); ok {
		t.Error("the cancelled session is still readable")
	}
	if st.Cancel(sessions[0].ID) {
		t.Error("a second cancel reported cancelling it again")
	}

	// Still running as far as anyone knows, so still under the cap — also when
	// its own client starts a new search naming it as the previous one.
	if _, err := st.Create(sessions[0].ID); !errors.Is(err, ErrTooManySessions) {
		t.Fatalf("while the cancelled lookup may still run: got err %v, want ErrTooManySessions", err)
	}

	st.Release(sessions[1]) // never cancelled: must stay
	if _, ok := st.Get(sessions[1].ID); !ok {
		t.Error("Release dropped a session nobody cancelled")
	}

	st.Release(sessions[0])
	if _, err := st.Create(""); err != nil {
		t.Fatalf("the cancelled lookup has returned but its slot was not given back: %v", err)
	}
}

// A new search replacing the client's own running one stops it no sooner than
// a closed tab does, so the replaced lookup keeps its slot until it returns —
// and a replacement the cap has no room for is refused before the old one is
// cancelled.
func TestSessionStoreReplacedLookupHoldsSlotUntilItReturns(t *testing.T) {
	st, _ := newTestStore()

	mine, _ := st.Create("")
	for i := 1; i < st.maxActive; i++ {
		if _, err := st.Create(""); err != nil {
			t.Fatalf("Create %d of %d: %v", i+1, st.maxActive, err)
		}
	}

	if _, err := st.Create(mine.ID); !errors.Is(err, ErrTooManySessions) {
		t.Fatalf("replacing at the cap: got err %v, want ErrTooManySessions", err)
	}
	if mine.ctx.Err() != nil {
		t.Error("a refused replacement cancelled the search the client already had")
	}

	// Below the cap, the replacement is admitted and the old lookup told to
	// stop, but it is still running and still counted.
	other, _ := st.Get(lastOtherID(st, mine.ID))
	other.Progress.Update(StageDone, "Færdig!", 0, 0)
	next, err := st.Create(mine.ID)
	if err != nil {
		t.Fatalf("replacing below the cap: %v", err)
	}
	if mine.ctx.Err() == nil {
		t.Error("the replaced lookup was not cancelled")
	}
	if _, ok := st.Get(mine.ID); ok {
		t.Error("the replaced session is still readable")
	}
	if _, err := st.Create(""); !errors.Is(err, ErrTooManySessions) {
		t.Fatalf("while the replaced lookup may still run: got err %v, want ErrTooManySessions", err)
	}

	st.Release(mine)
	if _, err := st.Create(""); err != nil {
		t.Fatalf("the replaced lookup has returned but its slot was not given back: %v", err)
	}
	if _, ok := st.Get(next.ID); !ok {
		t.Error("the replacement itself was dropped")
	}
}

// lastOtherID returns the id of some running session other than skip.
func lastOtherID(st *sessionStore, skip string) string {
	st.mu.Lock()
	defer st.mu.Unlock()
	for id, sess := range st.sessions {
		if id != skip && !sess.Progress.Finished() {
			return id
		}
	}
	return ""
}

// A finished search holds no slot and has no goroutine left to release it,
// so replacing it drops it straight away.
func TestSessionStoreReplacingAFinishedLookupDropsIt(t *testing.T) {
	st, _ := newTestStore()
	done, _ := st.Create("")
	done.Progress.Update(StageDone, "Færdig!", 0, 0)

	if _, err := st.Create(done.ID); err != nil {
		t.Fatalf("Create: %v", err)
	}
	st.mu.Lock()
	_, kept := st.sessions[done.ID]
	st.mu.Unlock()
	if kept {
		t.Error("a replaced finished session was kept, waiting on a Release that will never come")
	}
}

func TestSessionStoreCancelUnknown(t *testing.T) {
	st, _ := newTestStore()
	st.Create("")

	for _, id := range []string{"", "deadbeef"} {
		if st.Cancel(id) {
			t.Errorf("Cancel(%q) reported a session that does not exist", id)
		}
	}
}

// The page holds a finished result back for a moment before showing it, so a
// tab closed in that moment still sends a cancel. The lookup is done by then
// and holds no slot; deleting it would only lose the result a reload could
// still have read.
func TestSessionStoreCancelLeavesFinishedResult(t *testing.T) {
	st, _ := newTestStore()
	sess, _ := st.Create("")
	sess.Progress.Update(StageDone, "Færdig!", 0, 0)

	if st.Cancel(sess.ID) {
		t.Error("Cancel reported cancelling a finished lookup")
	}
	if _, ok := st.Get(sess.ID); !ok {
		t.Error("cancelling a finished lookup threw away its result")
	}
}

func TestHandleCancel(t *testing.T) {
	s := &server{sessions: newSessionStore()}
	sess, _ := s.sessions.Create("")

	// text/plain is what navigator.sendBeacon labels a string body with, and
	// it is the only request a page being closed can still rely on sending.
	rec := httptest.NewRecorder()
	req := httptest.NewRequest("POST", "/api/cancel", strings.NewReader(`{"lookup_id":"`+sess.ID+`"}`))
	req.Header.Set("Content-Type", "text/plain;charset=UTF-8")
	s.handleCancel()(rec, req)

	if rec.Code != 204 {
		t.Fatalf("known id: got status %d, want 204", rec.Code)
	}
	if sess.ctx.Err() == nil {
		t.Error("the lookup was not cancelled")
	}
	if _, ok := s.sessions.Get(sess.ID); ok {
		t.Error("the cancelled session is still readable")
	}

	// A second beacon for the same lookup — or one for a lookup that already
	// aged out — finds nothing, and says so.
	rec = httptest.NewRecorder()
	s.handleCancel()(rec, httptest.NewRequest("POST", "/api/cancel", strings.NewReader(`{"lookup_id":"`+sess.ID+`"}`)))
	if rec.Code != 404 {
		t.Errorf("unknown id: got status %d, want 404", rec.Code)
	}
}

func TestHandleCancelRejectsGet(t *testing.T) {
	s := &server{sessions: newSessionStore()}
	sess, _ := s.sessions.Create("")

	rec := httptest.NewRecorder()
	s.handleCancel()(rec, httptest.NewRequest("GET", "/api/cancel?lookup_id="+sess.ID, nil))

	if rec.Code != 405 {
		t.Fatalf("got status %d, want 405", rec.Code)
	}
	if sess.ctx.Err() != nil {
		t.Error("a GET cancelled the lookup")
	}
}
