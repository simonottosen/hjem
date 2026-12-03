package hjem

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// fakeOpenRouter answers every Decisions request with status, and with
// answers when the status is 200. It counts the requests it was sent.
func fakeOpenRouter(t *testing.T, status int, answers map[string]float64) *atomic.Int32 {
	t.Helper()
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Header.Get("Authorization") != "Bearer test-key" {
			t.Errorf("Authorization = %q", r.Header.Get("Authorization"))
		}
		var body struct {
			Model string         `json:"model"`
			State map[string]any `json:"state"`
		}
		json.NewDecoder(r.Body).Decode(&body)
		if body.Model != openRouterModel {
			t.Errorf("model = %q, want the pinned one", body.Model)
		}
		// Only the sentence and the glossary go to the model.
		if len(body.State) != 2 || body.State["brugerens_tekst"] == nil || body.State["ordliste"] == nil {
			t.Errorf("state = %v, want only the sentence and the glossary", body.State)
		}
		if status != http.StatusOK {
			if status == http.StatusTooManyRequests {
				w.Header().Set("Retry-After", "42")
			}
			w.WriteHeader(status)
			return
		}
		out := map[string]any{"usage": map[string]int{"input_tokens": 2100, "output_tokens": 40}}
		a := map[string]any{}
		for k, v := range answers {
			a[k] = map[string]any{"type": "noul", "noul": v}
		}
		out["answers"] = a
		json.NewEncoder(w).Encode(out)
	}))
	t.Cleanup(srv.Close)
	t.Setenv("OPENROUTER_URL", srv.URL)
	t.Setenv("OPEN_ROUTER_API", "test-key")
	return &calls
}

// interpretServer has one stored result: the searched flat on 2. sal, a flat
// in the stuen and a house.
func interpretServer(t *testing.T) (*server, string) {
	t.Helper()
	s := &server{results: newLookupStore(newTestDB(t)), stats: NewHealthStats(), interpreter: newTextInterpreter()}
	floor2, st := "2", "st"
	resp := &LookupResponse{
		Addrs: []*Address{
			{StreetName: "Saxogade", StreetNumber: "8", Floor: &floor2, PostalCode: "1662", PropertyKindName: "apartment"},
			{StreetName: "Saxogade", StreetNumber: "8", Floor: &st, PostalCode: "1662", PropertyKindName: "apartment"},
			{StreetName: "Valbyvej", StreetNumber: "2", PostalCode: "2500", PropertyKindName: "house"},
		},
		Sales: []*JSONSale{
			{AddrIndex: 0, Amount: 4_200_000, SqMeters: 85, When: time.Date(2019, 5, 1, 0, 0, 0, 0, time.UTC)},
			{AddrIndex: 1, Amount: 2_500_000, SqMeters: 60, When: time.Date(2016, 5, 1, 0, 0, 0, 0, time.UTC)},
			{AddrIndex: 2, Amount: 9_500_000, SqMeters: 160, When: time.Date(2018, 5, 1, 0, 0, 0, 0, time.UTC)},
		},
	}
	if err := s.results.Save(context.Background(), "Saxogade 8, 2.", []int{500}, nil, 1, resp); err != nil {
		t.Fatalf("Save: %v", err)
	}
	return s, resp.ResultID
}

func postInterpret(s *server, body string, mutate ...func(*http.Request)) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodPost, "/api/interpret", strings.NewReader(body))
	req.RemoteAddr = "192.0.2.1:1234"
	for _, m := range mutate {
		m(req)
	}
	rec := httptest.NewRecorder()
	s.handleInterpret()(rec, req)
	return rec
}

func interpretBody(id, text string) string {
	b, _ := json.Marshal(map[string]string{"result_id": id, "text": text})
	return string(b)
}

func TestInterpretRemovesAndSaysHow(t *testing.T) {
	calls := fakeOpenRouter(t, http.StatusOK, map[string]float64{"asks_filter": .95, "kind_apartment": .9, "has_etage": .9})
	s, id := interpretServer(t)

	rec := postInterpret(s, interpretBody(id, "Fjern alle lejligheder i stuen"))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body %s", rec.Code, rec.Body)
	}
	var got interpretReply
	json.Unmarshal(rec.Body.Bytes(), &got)
	if len(got.Exclude) != 1 || got.Exclude[0] != 1 {
		t.Errorf("exclude = %v, want [1]", got.Exclude)
	}
	if got.Understood != "fjern lejligheder, stuen" {
		t.Errorf("understood = %q", got.Understood)
	}

	// The same sentence again is answered from the cache.
	if rec := postInterpret(s, interpretBody(id, "fjern alle  lejligheder i stuen")); rec.Code != http.StatusOK {
		t.Fatalf("second status = %d", rec.Code)
	}
	if n := calls.Load(); n != 1 {
		t.Errorf("model asked %d times, want once", n)
	}
}

// A sentence that puts addresses back answers with include, and the page tells
// it from a removal by include being a list rather than null.
func TestInterpretPutsBackAndSaysSo(t *testing.T) {
	fakeOpenRouter(t, http.StatusOK, map[string]float64{"asks_filter": .95})
	s, id := interpretServer(t)

	rec := postInterpret(s, interpretBody(id, "Medtag Valbyvej igen"))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body %s", rec.Code, rec.Body)
	}
	if want := `"exclude":[],"include":[2]`; !strings.Contains(rec.Body.String(), want) {
		t.Errorf("body = %s, want it to contain %s", rec.Body, want)
	}

	rec = postInterpret(s, interpretBody(id, "Fjern Valbyvej"))
	if want := `"exclude":[2],"include":null`; !strings.Contains(rec.Body.String(), want) {
		t.Errorf("body = %s, want it to contain %s", rec.Body, want)
	}
}

func TestInterpretRefusesBadInput(t *testing.T) {
	calls := fakeOpenRouter(t, http.StatusOK, nil)
	s, id := interpretServer(t)
	for name, body := range map[string]string{
		"too short":  interpretBody(id, "hi"),
		"too long":   interpretBody(id, strings.Repeat("fjern ", 40)),
		"bad id":     interpretBody("../etc", "Fjern stuen"),
		"not json":   "fjern stuen",
		"oversize":   `{"result_id":"` + id + `","text":"` + strings.Repeat("a", 3000) + `"}`,
		"unknown id": interpretBody(strings.Repeat("0", 32), "Fjern stuen"),
	} {
		rec := postInterpret(s, body)
		want := http.StatusBadRequest
		if name == "unknown id" {
			want = http.StatusNotFound
		}
		if rec.Code != want {
			t.Errorf("%s: status = %d, want %d", name, rec.Code, want)
		}
	}
	if n := calls.Load(); n != 0 {
		t.Errorf("model asked %d times for bad input", n)
	}
}

func TestInterpretIsOffWithoutAKey(t *testing.T) {
	fakeOpenRouter(t, http.StatusOK, nil)
	t.Setenv("OPEN_ROUTER_API", "")
	s, id := interpretServer(t)
	if rec := postInterpret(s, interpretBody(id, "Fjern stuen")); rec.Code != http.StatusServiceUnavailable {
		t.Errorf("status = %d, want 503", rec.Code)
	}
}

func TestInterpretRefusesOtherSitesAndGET(t *testing.T) {
	fakeOpenRouter(t, http.StatusOK, nil)
	s, id := interpretServer(t)
	rec := postInterpret(s, interpretBody(id, "Fjern stuen"), func(r *http.Request) {
		r.Header.Set("Sec-Fetch-Site", "cross-site")
	})
	if rec.Code != http.StatusForbidden {
		t.Errorf("cross-site status = %d, want 403", rec.Code)
	}
	rec = postInterpret(s, "", func(r *http.Request) { r.Method = http.MethodGet })
	if rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("GET status = %d, want 405", rec.Code)
	}
}

func TestInterpretLimitsEachClient(t *testing.T) {
	fakeOpenRouter(t, http.StatusOK, map[string]float64{"asks_filter": .9})
	s, id := interpretServer(t)
	for i := range interpretBurst {
		// Different sentences, so the cache does not answer.
		if rec := postInterpret(s, interpretBody(id, "Fjern stuen "+strings.Repeat("x", i))); rec.Code != http.StatusOK {
			t.Fatalf("request %d: status = %d", i, rec.Code)
		}
	}
	rec := postInterpret(s, interpretBody(id, "Fjern stuen igen"))
	if rec.Code != http.StatusTooManyRequests || rec.Header().Get("Retry-After") == "" {
		t.Errorf("over the burst: status = %d, Retry-After %q", rec.Code, rec.Header().Get("Retry-After"))
	}
	// Another client is not affected.
	rec = postInterpret(s, interpretBody(id, "Fjern stuen igen"), func(r *http.Request) { r.RemoteAddr = "192.0.2.2:1" })
	if rec.Code != http.StatusOK {
		t.Errorf("other client: status = %d", rec.Code)
	}
}

func TestInterpretBudgetCapsTheServer(t *testing.T) {
	clock := &fakeClock{t: time.Date(2026, 12, 2, 23, 58, 0, 0, time.UTC)}
	b := &interpretBudget{now: clock.now}
	for i := range interpretPerMinute {
		if ok, _ := b.take(); !ok {
			t.Fatalf("request %d refused within the minute's budget", i)
		}
	}
	if ok, wait := b.take(); ok || wait <= 0 || wait > time.Minute {
		t.Fatalf("over the minute: ok %v wait %v", ok, wait)
	}
	clock.advance(time.Minute)
	if ok, _ := b.take(); !ok {
		t.Fatal("refused after the minute passed")
	}

	// The day's budget lasts until midnight UTC.
	b.dayCount = interpretPerDay
	clock.advance(30 * time.Second)
	if ok, wait := b.take(); ok || wait != 30*time.Second {
		t.Fatalf("over the day at 23:59:30: ok %v wait %v, want 30s", ok, wait)
	}
	clock.advance(time.Minute)
	if ok, _ := b.take(); !ok {
		t.Fatal("refused on the next UTC day")
	}
}

func TestInterpretPausesWhenOpenRouterSaysStop(t *testing.T) {
	calls := fakeOpenRouter(t, http.StatusTooManyRequests, nil)
	s, id := interpretServer(t)
	rec := postInterpret(s, interpretBody(id, "Fjern stuen"))
	if rec.Code != http.StatusServiceUnavailable || rec.Header().Get("Retry-After") != "42" {
		t.Fatalf("status = %d, Retry-After %q, want 503 and 42", rec.Code, rec.Header().Get("Retry-After"))
	}
	// Paused: the next sentence is refused here, without asking OpenRouter.
	rec = postInterpret(s, interpretBody(id, "Fjern kælderen"))
	if rec.Code != http.StatusTooManyRequests {
		t.Errorf("while paused: status = %d, want 429", rec.Code)
	}
	if n := calls.Load(); n != 1 {
		t.Errorf("OpenRouter asked %d times, want once", n)
	}
}

func TestInterpretReportsAFailingModel(t *testing.T) {
	fakeOpenRouter(t, http.StatusInternalServerError, nil)
	s, id := interpretServer(t)
	if rec := postInterpret(s, interpretBody(id, "Fjern stuen")); rec.Code != http.StatusBadGateway {
		t.Errorf("status = %d, want 502", rec.Code)
	}
}
