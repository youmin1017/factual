package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	neturl "net/url"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/auth"
	"github.com/modelcontextprotocol/go-sdk/mcp"

	"factual/apps/api/internal/api"
)

// Integration tests of OAuth clients known by a client ID metadata document
// (ADR-187): the SDK's own client connecting with a document served over
// TLS, and the documents and addresses that are refused.

// clientSite serves client metadata documents over TLS, as claude.ai does.
type clientSite struct {
	srv   *httptest.Server
	mu    sync.Mutex
	docs  map[string]map[string]any
	reads map[string]int
}

func newClientSite(t *testing.T) *clientSite {
	t.Helper()
	cs := &clientSite{docs: map[string]map[string]any{}, reads: map[string]int{}}
	cs.srv = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cs.mu.Lock()
		doc, ok := cs.docs[r.URL.Path]
		cs.reads[r.URL.Path]++
		cs.mu.Unlock()
		if !ok {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(doc)
	}))
	t.Cleanup(cs.srv.Close)
	return cs
}

func (cs *clientSite) url(path string) string { return cs.srv.URL + path }

// put serves doc at path.
func (cs *clientSite) put(path string, doc map[string]any) {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	cs.docs[path] = doc
}

// add serves a public client's document at path and returns its client_id.
func (cs *clientSite) add(path, name string, redirects ...string) string {
	cs.put(path, map[string]any{
		"client_id": cs.url(path), "client_name": name, "redirect_uris": redirects, "token_endpoint_auth_method": "none",
	})
	return cs.url(path)
}

func (cs *clientSite) readsOf(path string) int {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	return cs.reads[path]
}

func TestOAuthClientMetadataDocument(t *testing.T) {
	hs := newHarness(t)
	base := newOAuthServer(t, hs)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	newLedgerFixture(t, admin)

	const redirect = "http://localhost:43211/callback"
	site := newClientSite(t)
	url := site.url
	site.put("/claude.json", map[string]any{
		"client_id": url("/claude.json"), "client_name": "Claude", "redirect_uris": []string{redirect},
		// As claude.ai's own document has it: a grant type not offered here.
		"token_endpoint_auth_method": "none", "response_types": []string{"code"}, "client_uri": "https://claude.ai",
		"grant_types": []string{"authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:jwt-bearer"},
	})
	site.put("/implicit.json", map[string]any{
		"client_id": url("/implicit.json"), "redirect_uris": []string{redirect}, "grant_types": []string{"implicit"},
	})
	site.put("/stolen.json", map[string]any{"client_id": "https://claude.ai/oauth.json", "redirect_uris": []string{redirect}})
	site.put("/secret.json", map[string]any{
		"client_id": url("/secret.json"), "redirect_uris": []string{redirect}, "token_endpoint_auth_method": "client_secret_basic",
	})

	var meta map[string]any
	res, err := http.Get(base + "/.well-known/oauth-authorization-server")
	if err != nil {
		t.Fatal(err)
	}
	_ = json.NewDecoder(res.Body).Decode(&meta)
	_ = res.Body.Close()
	if meta["client_id_metadata_document_supported"] != true {
		t.Fatalf("metadata %v", meta)
	}

	check := func(clientID, redirectURI string) *httptest.ResponseRecorder {
		method, challenge := "S256", strings.Repeat("c", 43)
		return admin.do(http.MethodPost, "/api/oauth/authorize/check", api.OAuthRequest{
			ClientId: clientID, RedirectUri: redirectURI, ResponseType: new("code"),
			CodeChallenge: &challenge, CodeChallengeMethod: &method,
		})
	}
	// The real reader dials public addresses only: this local site is refused.
	rec := check(url("/claude.json"), redirect)
	wantError(t, rec, http.StatusBadRequest, "oauth_client_document")
	if !strings.Contains(rec.Body.String(), "public address") {
		t.Fatalf("a local address: %s", rec.Body.String())
	}

	hs.identity.SetDocumentClient(site.srv.Client())
	for _, tc := range []struct{ clientID, want string }{
		{url("/stolen.json"), "its own URL"},
		{url("/secret.json"), "must be none"},
		{url("/missing.json"), "answered 404"},
		{url("/implicit.json"), "must include authorization_code"},
		{"https://example.com", "no path"},
	} {
		rec := check(tc.clientID, redirect)
		wantError(t, rec, http.StatusBadRequest, "oauth_client_document")
		if !strings.Contains(rec.Body.String(), tc.want) {
			t.Errorf("%s: %s", tc.clientID, rec.Body.String())
		}
	}
	wantError(t, check(url("/claude.json"), "http://localhost:9/elsewhere"), http.StatusBadRequest, "oauth_redirect_mismatch")

	// The SDK's client prefers the document when the server supports it.
	var shown []api.OAuthCheck
	handler, err := auth.NewAuthorizationCodeHandler(&auth.AuthorizationCodeHandlerConfig{
		ClientIDMetadataDocumentConfig: &auth.ClientIDMetadataDocumentConfig{URL: url("/claude.json")},
		RedirectURL:                    redirect,
		AuthorizationCodeFetcher: func(_ context.Context, args *auth.AuthorizationArgs) (*auth.AuthorizationResult, error) {
			to := consent(t, admin, args.URL, true, true)
			q := to.Query()
			if q.Get("error") != "" {
				return nil, fmt.Errorf("refused: %s", q.Get("error_description"))
			}
			var c api.OAuthCheck
			decode(t, admin.do(http.MethodPost, "/api/oauth/authorize/check", oauthRequest(mustQuery(t, args.URL))), &c)
			shown = append(shown, c)
			return &auth.AuthorizationResult{Code: q.Get("code"), State: q.Get("state"), Iss: q.Get("iss")}, nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil)
	s, err := client.Connect(context.Background(), &mcp.StreamableClientTransport{
		Endpoint: base + "/api/mcp", OAuthHandler: handler, MaxRetries: -1,
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	if names := toolNames(t, s); !slices.Contains(names, "add_transactions") {
		t.Fatalf("tools %v", names)
	}
	// The consent page names the site that vouches for the client.
	if len(shown) != 1 || shown[0].ClientName != "Claude" || shown[0].VerifiedBy != "127.0.0.1" {
		t.Fatalf("consent showed %+v", shown)
	}
	// Read once for the consent page's checks within ten minutes.
	if n := site.readsOf("/claude.json"); n != 1 {
		t.Fatalf("document read %d times", n)
	}
	var list []api.AccessToken
	decode(t, admin.do(http.MethodGet, "/api/me/tokens", nil), &list)
	if len(list) != 1 || list[0].Name != "Claude" || list[0].Client == nil || *list[0].Client != "127.0.0.1" || !list[0].Write {
		t.Fatalf("tokens = %+v", list)
	}
}

func mustQuery(t *testing.T, raw string) neturl.Values {
	t.Helper()
	u, err := neturl.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	return u.Query()
}
