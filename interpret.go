package hjem

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// The text filter lets the reader write "Fjern alle lejligheder i stuen"
// instead of ticking addresses off one by one. The page sends the sentence
// and the id of the stored result it is looking at; the model is asked only
// about the sentence (interpret_parse.go), never shown the addresses or the
// searched home, and the reply is the indices to leave out and a line saying
// how the sentence was read.
//
// The model is free, and the key is ours, so the endpoint is the one place a
// stranger could spend something of ours by the request. The client supplies
// no prompt — only a result id and a short sentence — and three limits stand
// between a bot and the key: a bucket per client, a budget for the whole
// server per minute and per day, and a pause whenever OpenRouter itself says
// stop. OpenRouter let this key past its stated 1,000 free requests a day
// without refusing, so its own limit cannot be relied on to stop anything.
const (
	// Pinned: a fallback to another model could be a paid one.
	openRouterModel      = "perplexity/pplx-decider-flash-v1.3:free"
	defaultOpenRouterURL = "https://openrouter.ai/api/alpha/decisions"

	// A person refines a sentence a few times, then reads.
	interpretBurst = 5
	interpretEvery = 30 * time.Second
	// For the whole server. Below the free tier's 20 a minute, and the day's
	// below its 1,000, so the budget refuses before OpenRouter would.
	interpretPerMinute = 16
	interpretPerDay    = 800

	interpretCacheTTL = 10 * time.Minute
	interpretCacheMax = 1000
	interpretMaxBody  = 2 << 10
	interpretMinRunes = 3
	interpretMaxRunes = 200
	// The model answers in about a second; ten is a model in trouble.
	interpretTimeout = 10 * time.Second
	// How long to stop asking after OpenRouter says 429 without a
	// Retry-After, and after it refuses the key (402, 403).
	interpretPause429    = time.Minute
	interpretPauseRefuse = 10 * time.Minute
)

// These reach the browser as the error text.
var (
	ErrTextFilterOff       = errors.New("tekstfilteret er ikke slået til")
	ErrTextFilterInput     = errors.New("skriv en sætning på 3 til 200 tegn")
	ErrTextFilterCrossSite = errors.New("tekstfilteret er kun for hjems egne sider")
	ErrTooManyTextFilters  = errors.New("for mange tekstfiltre fra denne forbindelse — vent lidt og prøv igen")
	ErrTextFilterBusy      = errors.New("tekstfilteret er optaget lige nu — prøv igen om lidt")
	ErrTextFilterFailed    = errors.New("AI-tjenesten svarede ikke — prøv igen")
)

func openRouterKey() string {
	return os.Getenv("OPEN_ROUTER_API")
}

// openRouterURL is read per call so tests can point it at an httptest server.
func openRouterURL() string {
	if u := os.Getenv("OPENROUTER_URL"); u != "" {
		return u
	}
	return defaultOpenRouterURL
}

// interpretBudget counts the server's requests to the model, per minute and
// per UTC day (OpenRouter's day), and holds the pause OpenRouter asked for.
type interpretBudget struct {
	mu          sync.Mutex
	now         func() time.Time
	minuteStart time.Time
	minuteCount int
	day         string
	dayCount    int
	pausedUntil time.Time
}

// take spends one request, or says how long until one may be spent.
func (b *interpretBudget) take() (bool, time.Duration) {
	b.mu.Lock()
	defer b.mu.Unlock()
	now := b.now()
	if now.Before(b.pausedUntil) {
		return false, b.pausedUntil.Sub(now)
	}
	if now.Sub(b.minuteStart) >= time.Minute {
		b.minuteStart, b.minuteCount = now, 0
	}
	if day := now.UTC().Format(time.DateOnly); day != b.day {
		b.day, b.dayCount = day, 0
	}
	if b.dayCount >= interpretPerDay {
		y, m, d := now.UTC().Date()
		return false, time.Date(y, m, d+1, 0, 0, 0, 0, time.UTC).Sub(now)
	}
	if b.minuteCount >= interpretPerMinute {
		return false, b.minuteStart.Add(time.Minute).Sub(now)
	}
	b.minuteCount++
	b.dayCount++
	return true, 0
}

func (b *interpretBudget) pause(d time.Duration) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if until := b.now().Add(d); until.After(b.pausedUntil) {
		b.pausedUntil = until
	}
}

type interpretReply struct {
	Exclude []int `json:"exclude"`
	// Include is what "Medtag … igen" puts back; then Exclude is empty. Null
	// for any other sentence, and [] (not null) when such a sentence matches
	// nothing, so the page can tell the two apart; hence no omitempty.
	Include    []int  `json:"include"`
	Understood string `json:"understood"`
}

// interpretCache keeps answers by result and sentence, so pressing the button
// twice, or two people on one shared link, ask the model once.
type interpretCache struct {
	mu      sync.Mutex
	entries map[string]interpretEntry
	now     func() time.Time
}

type interpretEntry struct {
	reply interpretReply
	at    time.Time
}

func (c *interpretCache) get(key string) (interpretReply, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	e, ok := c.entries[key]
	if !ok || c.now().Sub(e.at) >= interpretCacheTTL {
		return interpretReply{}, false
	}
	return e.reply, true
}

func (c *interpretCache) put(key string, reply interpretReply) {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := c.now()
	if len(c.entries) >= interpretCacheMax {
		for k, e := range c.entries {
			if now.Sub(e.at) >= interpretCacheTTL {
				delete(c.entries, k)
			}
		}
		if len(c.entries) >= interpretCacheMax {
			clear(c.entries)
		}
	}
	c.entries[key] = interpretEntry{reply, now}
}

// textInterpreter is the text filter's state. Nil in tests that build a
// server by hand, where the endpoint answers as if no key were set.
type textInterpreter struct {
	limit  *rateLimiter
	budget *interpretBudget
	cache  *interpretCache
	// Its own client: DefaultClient retries and has no timeout, and a retry
	// here is a second request spent.
	client *http.Client
}

func newTextInterpreter() *textInterpreter {
	return &textInterpreter{
		limit:  newRateLimiter(interpretBurst, interpretEvery),
		budget: &interpretBudget{now: time.Now},
		cache:  &interpretCache{entries: map[string]interpretEntry{}, now: time.Now},
		client: &http.Client{Timeout: interpretTimeout},
	}
}

// errUpstream is OpenRouter failing; the handler answers it with
// ErrTextFilterFailed, or ErrTextFilterBusy when it asked us to wait.
type errUpstream struct {
	status int
	wait   time.Duration
}

func (e *errUpstream) Error() string { return fmt.Sprintf("openrouter: status %d", e.status) }

type decisionUsage struct {
	InputTokens  int `json:"input_tokens"`
	OutputTokens int `json:"output_tokens"`
}

// ask sends one Decisions request about the sentence.
func (ti *textInterpreter) ask(ctx context.Context, key, text string, questions map[string]decisionQuestion) (textAnswers, decisionUsage, error) {
	body, err := json.Marshal(map[string]any{
		"model": openRouterModel,
		"state": map[string]any{
			"brugerens_tekst": text,
			"ordliste":        textGlossary,
		},
		"questions": questions,
	})
	if err != nil {
		return nil, decisionUsage{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, openRouterURL(), bytes.NewReader(body))
	if err != nil {
		return nil, decisionUsage{}, err
	}
	req.Header.Set("Authorization", "Bearer "+key)
	req.Header.Set("Content-Type", "application/json")

	resp, err := ti.client.Do(req)
	if err != nil {
		return nil, decisionUsage{}, err
	}
	defer resp.Body.Close()

	switch resp.StatusCode {
	case http.StatusOK:
	case http.StatusTooManyRequests:
		wait := interpretPause429
		if s, err := strconv.Atoi(resp.Header.Get("Retry-After")); err == nil && s > 0 {
			wait = time.Duration(s) * time.Second
		}
		ti.budget.pause(wait)
		return nil, decisionUsage{}, &errUpstream{resp.StatusCode, wait}
	case http.StatusPaymentRequired, http.StatusForbidden:
		// Out of credit, or the key was refused: asking again changes
		// nothing until someone looks.
		ti.budget.pause(interpretPauseRefuse)
		return nil, decisionUsage{}, &errUpstream{resp.StatusCode, interpretPauseRefuse}
	default:
		return nil, decisionUsage{}, &errUpstream{status: resp.StatusCode}
	}

	var out struct {
		Answers textAnswers   `json:"answers"`
		Usage   decisionUsage `json:"usage"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&out); err != nil {
		return nil, decisionUsage{}, err
	}
	return out.Answers, out.Usage, nil
}

func isResultID(id string) bool {
	_, err := hex.DecodeString(id)
	return len(id) == 32 && err == nil
}

func refuseRetry(w http.ResponseWriter, err error, status int, wait time.Duration) {
	w.Header().Set("Retry-After", strconv.Itoa(max(1, int(math.Ceil(wait.Seconds())))))
	replyJSONErr(w, err, status)
}

func (s *server) handleInterpret() http.HandlerFunc {
	type Request struct {
		ResultID string `json:"result_id"`
		Text     string `json:"text"`
	}

	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Method != http.MethodPost {
			replyJSONErr(w, errors.New("method not allowed"), http.StatusMethodNotAllowed)
			return
		}
		if r.Header.Get("Sec-Fetch-Site") == "cross-site" {
			replyJSONErr(w, ErrTextFilterCrossSite, http.StatusForbidden)
			return
		}
		ti, key := s.interpreter, openRouterKey()
		if ti == nil || key == "" {
			replyJSONErr(w, ErrTextFilterOff, http.StatusServiceUnavailable)
			return
		}

		var req Request
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, interpretMaxBody)).Decode(&req); err != nil {
			replyJSONErr(w, ErrTextFilterInput, http.StatusBadRequest)
			return
		}
		text := strings.Join(strings.Fields(req.Text), " ")
		if n := utf8.RuneCountInString(text); !isResultID(req.ResultID) || n < interpretMinRunes || n > interpretMaxRunes {
			replyJSONErr(w, ErrTextFilterInput, http.StatusBadRequest)
			return
		}

		// Charged before the cache, so a bot cannot probe it for free.
		if ok, wait := ti.limit.allow(clientKey(r)); !ok {
			s.stats.RecordInterpret("client_limit", 0, 0)
			refuseRetry(w, ErrTooManyTextFilters, http.StatusTooManyRequests, wait)
			return
		}

		cacheKey := req.ResultID + "\x00" + strings.ToLower(text)
		if reply, ok := ti.cache.get(cacheKey); ok {
			s.stats.RecordInterpret("cached", 0, 0)
			replyJSON(w, reply, http.StatusOK)
			return
		}

		row, ok := s.results.Get(req.ResultID)
		if !ok {
			s.stats.RecordInterpret("error", 0, 0)
			replyJSONErr(w, ErrUnknownResult, http.StatusNotFound)
			return
		}
		var result LookupResponse
		if err := json.Unmarshal([]byte(row.Result), &result); err != nil {
			s.stats.RecordInterpret("error", 0, 0)
			log.Printf("Text filter: reading stored result %s failed: %v", shortLookupID(req.ResultID), err)
			replyJSONErr(w, ErrUnknownResult, http.StatusNotFound)
			return
		}

		if ok, wait := ti.budget.take(); !ok {
			s.stats.RecordInterpret("budget", 0, 0)
			refuseRetry(w, ErrTextFilterBusy, http.StatusTooManyRequests, wait)
			return
		}

		addrs := filterAddrs(&result)
		cands := candidatesFor(text, addrs)
		started := time.Now()
		answers, usage, err := ti.ask(r.Context(), key, text, textQuestions(cands))
		if err != nil {
			s.stats.RecordInterpret("upstream", 0, 0)
			log.Printf("Text filter %s: %v after %s", shortLookupID(req.ResultID), err, time.Since(started).Round(time.Millisecond))
			var up *errUpstream
			if errors.As(err, &up) && up.wait > 0 {
				refuseRetry(w, ErrTextFilterBusy, http.StatusServiceUnavailable, up.wait)
				return
			}
			replyJSONErr(w, ErrTextFilterFailed, http.StatusBadGateway)
			return
		}

		flt := interpretText(text, answers, cands)
		reply := interpretReply{Exclude: []int{}, Understood: describeFilter(flt)}
		if matched := matchedBy(addrs, result.PrimaryIndex, flt); flt.mode == "medtag" || flt.mode == "medtag_alt" {
			reply.Include = matched
		} else {
			reply.Exclude = matched
		}
		ti.cache.put(cacheKey, reply)
		s.stats.RecordInterpret("ok", usage.InputTokens, usage.OutputTokens)
		// The sentence is logged because it is what a misreading is
		// debugged from; the id is cut to its prefix, as everywhere, since
		// the full one opens the result.
		log.Printf("Text filter %s: %q → %s; %d matched, %d+%d tokens, %s",
			shortLookupID(req.ResultID), text, flt.mode, len(reply.Exclude)+len(reply.Include),
			usage.InputTokens, usage.OutputTokens, time.Since(started).Round(time.Millisecond))
		replyJSON(w, reply, http.StatusOK)
	}
}
