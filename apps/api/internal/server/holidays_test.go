package server

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"sync"
	"testing"

	"factual/apps/api/internal/api"
)

// Integration tests of listing and importing the government calendar from
// data.gov.tw (ADR-151), against a fake copy of the dataset's API.

type fakeDataset struct {
	mu    sync.Mutex
	files map[string]string // ROC year -> path under the server
	down  bool
	srv   *httptest.Server
}

func newFakeDataset(t *testing.T) *fakeDataset {
	t.Helper()
	big5, err := os.ReadFile("../domain/calendar/testdata/114_big5.csv")
	if err != nil {
		t.Fatal(err)
	}
	utf8, err := os.ReadFile("../domain/calendar/testdata/116_utf8bom.csv")
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeDataset{files: map[string]string{}}
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		switch {
		case r.URL.Path == "/dataset":
			if f.down {
				w.WriteHeader(http.StatusInternalServerError)
				return
			}
			_, _ = fmt.Fprint(w, `{"success":true,"result":{"distribution":[`)
			first := true
			for _, roc := range []string{"114", "116"} {
				path, ok := f.files[roc]
				if !ok {
					continue
				}
				if !first {
					_, _ = fmt.Fprint(w, ",")
				}
				first = false
				_, _ = fmt.Fprintf(w, `{"resourceDescription":"%s年中華民國政府行政機關辦公日曆表","resourceFormat":"CSV","resourceDownloadUrl":"%s%s"},`, roc, f.srv.URL, path)
				_, _ = fmt.Fprintf(w, `{"resourceDescription":"%s年中華民國政府行政機關辦公日曆表_Google行事曆專用","resourceFormat":"CSV","resourceDownloadUrl":"%s/google.csv"}`, roc, f.srv.URL)
			}
			_, _ = fmt.Fprint(w, `]}}`)
		case slices.Contains([]string{"/files/202407/114.csv", "/files/202510/114.csv"}, r.URL.Path):
			_, _ = w.Write(big5)
		case r.URL.Path == "/files/202607/116.csv":
			_, _ = w.Write(utf8)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fakeDataset) set(roc, path string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.files[roc] = path
}

func importedYears(t *testing.T, b *browser) map[int32]string {
	t.Helper()
	var years []api.HolidayYear
	decode(t, b.do(http.MethodGet, "/api/holidays/years", nil), &years)
	out := map[int32]string{}
	for _, y := range years {
		out[y.Year] = y.SourceUrl
	}
	return out
}

func TestHolidaySources(t *testing.T) {
	hs := newHarness(t)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	fake := newFakeDataset(t)
	hs.calendar.SetDataset(fake.srv.URL + "/dataset")
	fake.set("114", "/files/202407/114.csv")
	fake.set("116", "/files/202607/116.csv")

	hs.addUser("member", "member-password")
	member := hs.browser().mustLogin("member", "member-password")
	wantStatus(t, member.do(http.MethodGet, "/api/holidays/sources", nil), http.StatusForbidden)

	// One file per year, the Google Calendar ones left out.
	var sources api.HolidaySources
	rec := admin.do(http.MethodGet, "/api/holidays/sources", nil)
	wantStatus(t, rec, http.StatusOK)
	decode(t, rec, &sources)
	if len(sources.Files) != 2 || sources.Files[0].Year != 2025 || sources.Files[1].Year != 2027 || sources.DatasetUrl == "" {
		t.Fatalf("sources = %+v", sources)
	}
	// A listed file imports like any URL; 2025's is the Big5 one.
	for _, f := range sources.Files {
		wantStatus(t, admin.do(http.MethodPost, "/api/holidays/import", api.HolidayImport{Url: &f.Url}), http.StatusOK)
	}
	years := importedYears(t, admin)
	if years[2025] != sources.Files[0].Url || years[2027] != sources.Files[1].Url {
		t.Fatalf("years = %+v", years)
	}

	// The government replaces 2025's file: the list names the new one, which
	// the page shows as newer than what is imported.
	fake.set("114", "/files/202510/114.csv")
	decode(t, admin.do(http.MethodGet, "/api/holidays/sources", nil), &sources)
	if sources.Files[0].Url != fake.srv.URL+"/files/202510/114.csv" || years[2025] == sources.Files[0].Url {
		t.Fatalf("sources = %+v", sources)
	}

	// When data.gov.tw does not answer.
	fake.mu.Lock()
	fake.down = true
	fake.mu.Unlock()
	wantError(t, admin.do(http.MethodGet, "/api/holidays/sources", nil), http.StatusBadRequest, "fetch_failed")
}
