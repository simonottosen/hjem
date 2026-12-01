package hjem

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
)

func suggest(t *testing.T, q string) (*httptest.ResponseRecorder, []byte) {
	t.Helper()
	s := &server{sessions: newSessionStore()}
	rec := httptest.NewRecorder()
	s.Routes().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/suggest?q="+url.QueryEscape(q), nil))
	return rec, rec.Body.Bytes()
}

// The page tells a building from a unit by kind: one opens to list its units,
// the other is picked.
func TestSuggestListsBuildingsAndUnits(t *testing.T) {
	avTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/adresser/soeg" || r.URL.Query().Get("tekst") != "Flensborggade 4" {
			t.Errorf("unexpected request %s", r.URL)
		}
		w.Write([]byte(`{"status":"ok","fund":[
			{"type":"husnummer","id":"h1","titel":"Flensborggade 4, 1669 København V"},
			{"type":"adresse","id":"a1","titel":"Flensborggade 40, st. tv, 1669 København V"}]}`))
	})

	rec, body := suggest(t, "  Flensborggade 4 ")
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d, body %s", rec.Code, body)
	}
	var got []avSuggestion
	if err := json.Unmarshal(body, &got); err != nil {
		t.Fatalf("decode %s: %v", body, err)
	}
	want := []avSuggestion{
		{Titel: "Flensborggade 4, 1669 København V", Kind: "husnummer"},
		{Titel: "Flensborggade 40, st. tv, 1669 København V", Kind: "adresse"},
	}
	if len(got) != len(want) || got[0] != want[0] || got[1] != want[1] {
		t.Errorf("got %+v, want %+v", got, want)
	}
}

func TestSuggestIgnoresShortQueries(t *testing.T) {
	avTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("Adressevælger was asked about a short query: %s", r.URL)
	})

	for _, q := range []string{"", "fl", " ø  "} {
		rec, body := suggest(t, q)
		if rec.Code != http.StatusOK || string(body) != "[]\n" {
			t.Errorf("q=%q: status %d, body %q, want 200 []", q, rec.Code, body)
		}
	}
}

// Typed without Danish letters, the search finds nothing; the list should
// still offer the street, as the lookup would find it.
func TestSuggestRespellsDanishLetters(t *testing.T) {
	var asked []string
	avTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		tekst := r.URL.Query().Get("tekst")
		asked = append(asked, tekst)
		if tekst == "nørrebrogade 1" {
			w.Write([]byte(`{"status":"ok","fund":[{"type":"husnummer","id":"h","titel":"Nørrebrogade 1, 2200 København N"}]}`))
			return
		}
		w.Write([]byte(`{"status":"ok","fund":[]}`))
	})

	rec, body := suggest(t, "norrebrogade 1")
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d, body %s", rec.Code, body)
	}
	var got []avSuggestion
	if err := json.Unmarshal(body, &got); err != nil {
		t.Fatalf("decode %s: %v", body, err)
	}
	if len(got) != 1 || got[0].Titel != "Nørrebrogade 1, 2200 København N" {
		t.Errorf("got %+v, want Nørrebrogade 1", got)
	}
	if len(asked) < 2 || asked[0] != "norrebrogade 1" {
		t.Errorf("asked %q, want the typed text first and a re-spelling after", asked)
	}
}

func TestSuggestReportsATokenRejection(t *testing.T) {
	avTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
	})

	rec, body := suggest(t, "Flensborggade")
	var reply map[string]any
	_ = json.Unmarshal(body, &reply)
	if rec.Code != http.StatusBadGateway || reply["error"] == nil {
		t.Errorf("status %d, body %s, want 502 with an error", rec.Code, body)
	}
}
