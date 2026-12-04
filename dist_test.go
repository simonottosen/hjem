package hjem

import (
	"net/http"
	"net/http/httptest"
	"regexp"
	"testing"
)

// The page names the build's files by their content hash, so it must not be
// kept, and the files it names can be kept for good.
func TestPageIsNotKeptButItsHashedFilesAre(t *testing.T) {
	s := &server{}

	page := httptest.NewRecorder()
	s.handleIndex()(page, httptest.NewRequest(http.MethodGet, "/", nil))
	if got := page.Header().Get("Cache-Control"); got != "no-cache" {
		t.Errorf("page: Cache-Control %q, want no-cache", got)
	}

	// CI tests the Go side against an empty placeholder page, with no
	// frontend built, and then there is no bundle to ask for.
	if page.Body.Len() == 0 {
		t.Skip("no frontend build embedded")
	}
	src := regexp.MustCompile(`src="(/dist/app-[^"]+\.js)"`).FindSubmatch(page.Body.Bytes())
	if src == nil {
		t.Fatalf("page names no hashed main bundle:\n%s", page.Body.String())
	}
	bundle := httptest.NewRecorder()
	s.handleDist().ServeHTTP(bundle, httptest.NewRequest(http.MethodGet, string(src[1]), nil))
	if bundle.Code != http.StatusOK {
		t.Fatalf("%s: status %d", src[1], bundle.Code)
	}
	if got := bundle.Header().Get("Cache-Control"); got != "public, max-age=31536000, immutable" {
		t.Errorf("%s: Cache-Control %q, want immutable", src[1], got)
	}
}
