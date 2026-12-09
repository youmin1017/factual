package server

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"

	"factual/apps/api/internal/api"
)

// Integration tests of OAuth for the Claude connector (ADR-186): the SDK's
// own client registering, being allowed on the consent page and calling
// tools, then the token endpoint's refresh, revocation and refusals.

// newOAuthServer serves the harness at http://localhost:<port>, which is
// also its issuer.
func newOAuthServer(t *testing.T, hs *harness) string {
	t.Helper()
	srv := httptest.NewUnstartedServer(hs.h)
	_, port, err := net.SplitHostPort(srv.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	base := "http://localhost:" + port
	hs.identity.SetIssuer(base)
	srv.Start()
	t.Cleanup(srv.Close)
	return base
}

// consent plays the consent page for b: it reads the authorization URL's
// query, checks it and answers allow (with write or not); it returns where
// the browser is sent.
func consent(t *testing.T, b *browser, authURL string, allow, write bool) *url.URL {
	t.Helper()
	u, err := url.Parse(authURL)
	if err != nil {
		t.Fatal(err)
	}
	if u.Path != "/oauth/authorize" {
		t.Fatalf("authorization endpoint %s", u)
	}
	req := oauthRequest(u.Query())
	var check api.OAuthCheck
	rec := b.do(http.MethodPost, "/api/oauth/authorize/check", req)
	wantStatus(t, rec, http.StatusOK)
	decode(t, rec, &check)
	if check.Redirect != nil {
		t.Fatalf("faulty request: %s", *check.Redirect)
	}
	var out api.OAuthRedirect
	rec = b.do(http.MethodPost, "/api/oauth/authorize", api.OAuthDecision{Request: req, Allow: allow, Write: write})
	wantStatus(t, rec, http.StatusOK)
	decode(t, rec, &out)
	to, err := url.Parse(out.Redirect)
	if err != nil {
		t.Fatal(err)
	}
	return to
}

func oauthRequest(q url.Values) api.OAuthRequest {
	opt := func(k string) *string {
		if !q.Has(k) {
			return nil
		}
		v := q.Get(k)
		return &v
	}
	return api.OAuthRequest{
		ClientId: q.Get("client_id"), RedirectUri: q.Get("redirect_uri"), ResponseType: opt("response_type"),
		CodeChallenge: opt("code_challenge"), CodeChallengeMethod: opt("code_challenge_method"),
		State: opt("state"), Scope: opt("scope"), Resource: opt("resource"),
	}
}

// tokenCall posts a form to the token endpoint and decodes the answer.
func tokenCall(t *testing.T, base string, form url.Values) (int, map[string]any) {
	t.Helper()
	res, err := http.PostForm(base+"/api/oauth/token", form)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = res.Body.Close() }()
	out := map[string]any{}
	if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	if res.Header.Get("Cache-Control") != "no-store" {
		t.Errorf("token answer may be cached: %q", res.Header.Get("Cache-Control"))
	}
	return res.StatusCode, out
}

func TestOAuthEndpoints(t *testing.T) {
	hs := newHarness(t)
	base := newOAuthServer(t, hs)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	newLedgerFixture(t, admin)

	// The metadata documents.
	var meta map[string]any
	res, err := http.Get(base + "/.well-known/oauth-authorization-server")
	if err != nil {
		t.Fatal(err)
	}
	_ = json.NewDecoder(res.Body).Decode(&meta)
	_ = res.Body.Close()
	if meta["issuer"] != base || meta["authorization_endpoint"] != base+"/oauth/authorize" ||
		meta["token_endpoint"] != base+"/api/oauth/token" || res.Header.Get("Access-Control-Allow-Origin") != "*" ||
		meta["registration_endpoint"] != nil || fmt.Sprint(meta["token_endpoint_auth_methods_supported"]) != "[none private_key_jwt]" {
		t.Fatalf("server metadata %v", meta)
	}
	res, err = http.Get(base + "/.well-known/oauth-protected-resource/api/mcp")
	if err != nil {
		t.Fatal(err)
	}
	_ = json.NewDecoder(res.Body).Decode(&meta)
	_ = res.Body.Close()
	if meta["resource"] != base+"/api/mcp" {
		t.Fatalf("resource metadata %v", meta)
	}

	// No registration (ADR-188): clients are known by their document.
	res, err = http.Post(base+"/api/oauth/register", "application/json", strings.NewReader(`{"redirect_uris":["https://claude.ai/cb"]}`))
	if err != nil {
		t.Fatal(err)
	}
	_ = res.Body.Close()
	if res.StatusCode != http.StatusNotFound && res.StatusCode != http.StatusMethodNotAllowed {
		t.Fatalf("registration answered %d", res.StatusCode)
	}
	site := newClientSite(t)
	hs.identity.SetDocumentClient(site.srv.Client())
	clientID := site.add("/claude.json", "Claude", "https://claude.ai/api/mcp/auth_callback")

	verifier := strings.Repeat("v", 50)
	sum := sha256.Sum256([]byte(verifier))
	challenge := base64.RawURLEncoding.EncodeToString(sum[:])
	authQuery := url.Values{
		"client_id": {clientID}, "redirect_uri": {"https://claude.ai/api/mcp/auth_callback"}, "response_type": {"code"},
		"code_challenge": {challenge}, "code_challenge_method": {"S256"}, "state": {"xyz"}, "scope": {"read write"},
		"resource": {base + "/api/mcp"},
	}

	// The consent page's check: who asks, where the browser returns.
	var check api.OAuthCheck
	decode(t, admin.do(http.MethodPost, "/api/oauth/authorize/check", oauthRequest(authQuery)), &check)
	if check.ClientName != "Claude" || check.RedirectHost != "claude.ai" || !check.Write || check.Redirect != nil ||
		check.VerifiedBy != "127.0.0.1" {
		t.Fatalf("check = %+v", check)
	}
	// An unknown client or redirect URI is refused on the page; other faults
	// go back to the client.
	other := oauthRequest(authQuery)
	other.RedirectUri = "https://evil.example/cb"
	wantError(t, admin.do(http.MethodPost, "/api/oauth/authorize/check", other), http.StatusBadRequest, "oauth_redirect_mismatch")
	other = oauthRequest(authQuery)
	other.ClientId = uuid.NewString() // a registered client's id once
	wantError(t, admin.do(http.MethodPost, "/api/oauth/authorize/check", other), http.StatusBadRequest, "oauth_client_unknown")
	other = oauthRequest(authQuery)
	plain := "plain"
	other.CodeChallengeMethod = &plain
	check = api.OAuthCheck{}
	decode(t, admin.do(http.MethodPost, "/api/oauth/authorize/check", other), &check)
	if check.Redirect == nil || !strings.Contains(*check.Redirect, "error=invalid_request") || !strings.Contains(*check.Redirect, "state=xyz") {
		t.Fatalf("plain PKCE = %+v", check)
	}
	// The consent page needs a login.
	wantStatus(t, hs.browser().do(http.MethodPost, "/api/oauth/authorize/check", oauthRequest(authQuery)), http.StatusUnauthorized)

	// Refused.
	to := consent(t, admin, base+"/oauth/authorize?"+authQuery.Encode(), false, true)
	if to.Query().Get("error") != "access_denied" || to.Query().Get("state") != "xyz" || to.Query().Get("iss") != base {
		t.Fatalf("refused: %s", to)
	}

	// Allowed with writing: the code becomes tokens once.
	to = consent(t, admin, base+"/oauth/authorize?"+authQuery.Encode(), true, true)
	authCode := to.Query().Get("code")
	if to.Host != "claude.ai" || authCode == "" || to.Query().Get("state") != "xyz" {
		t.Fatalf("allowed: %s", to)
	}
	exchange := url.Values{
		"grant_type": {"authorization_code"}, "code": {authCode}, "redirect_uri": {"https://claude.ai/api/mcp/auth_callback"},
		"code_verifier": {verifier}, "client_id": {clientID}, "resource": {base + "/api/mcp"},
	}
	exchange.Set("client_id", site.url("/other.json"))
	if status, out := tokenCall(t, base, exchange); status != http.StatusUnauthorized || out["error"] != "invalid_client" {
		t.Fatalf("an unknown client: %d %v", status, out)
	}
	exchange.Set("client_id", clientID)
	status, tokens := tokenCall(t, base, exchange)
	if status != http.StatusOK || tokens["scope"] != "read write" || tokens["token_type"] != "Bearer" ||
		tokens["expires_in"] != float64(3600) {
		t.Fatalf("exchanged: %d %v", status, tokens)
	}
	if status, out := tokenCall(t, base, exchange); status != http.StatusBadRequest || out["error"] != "invalid_grant" {
		t.Fatalf("a code used twice: %d %v", status, out)
	}
	access, refresh := tokens["access_token"].(string), tokens["refresh_token"].(string)

	srv := &httptest.Server{URL: base}
	s, err := connect(t, srv, access)
	if err != nil {
		t.Fatal(err)
	}
	if names := toolNames(t, s); !slices.Contains(names, "add_transactions") {
		t.Fatalf("allowed to write, tools %v", names)
	}
	_ = s.Close()

	// A wrong verifier spends the code too.
	to = consent(t, admin, base+"/oauth/authorize?"+authQuery.Encode(), true, false)
	exchange.Set("code", to.Query().Get("code"))
	exchange.Set("code_verifier", strings.Repeat("w", 50))
	if status, out := tokenCall(t, base, exchange); status != http.StatusBadRequest || out["error"] != "invalid_grant" {
		t.Fatalf("a wrong verifier: %d %v", status, out)
	}

	// Renewing replaces both tokens; the old ones stop.
	renew := url.Values{"grant_type": {"refresh_token"}, "refresh_token": {refresh}, "client_id": {clientID}}
	status, renewed := tokenCall(t, base, renew)
	if status != http.StatusOK || renewed["access_token"] == access || renewed["refresh_token"] == refresh {
		t.Fatalf("renewed: %d %v", status, renewed)
	}
	if status, out := tokenCall(t, base, renew); status != http.StatusBadRequest || out["error"] != "invalid_grant" {
		t.Fatalf("an old refresh token: %d %v", status, out)
	}
	if _, err := connect(t, srv, access); err == nil {
		t.Fatal("the old access token connected")
	}
	access = renewed["access_token"].(string)

	// An access token past its hour asks the client to renew.
	if _, err := hs.pool.Exec(context.Background(), `update access_tokens set expires_at = now() - interval '1 second' where client_id is not null`); err != nil {
		t.Fatal(err)
	}
	req, _ := http.NewRequest(http.MethodPost, base+"/api/mcp", strings.NewReader(`{}`))
	req.Header.Set("Authorization", "Bearer "+access)
	res, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = res.Body.Close()
	if res.StatusCode != http.StatusUnauthorized || !strings.Contains(res.Header.Get("WWW-Authenticate"), `error="invalid_token"`) {
		t.Fatalf("expired: %d %q", res.StatusCode, res.Header.Get("WWW-Authenticate"))
	}

	// Revoked on the users page, the refresh token stops as well.
	var list []api.AccessToken
	decode(t, admin.do(http.MethodGet, "/api/me/tokens", nil), &list)
	if len(list) != 1 || *list[0].Client != "127.0.0.1" || !list[0].Write {
		t.Fatalf("tokens = %+v", list)
	}
	wantStatus(t, saveTokens(admin, api.AccessTokenBatch{Deletes: []uuid.UUID{list[0].Id}}), http.StatusOK)
	renew.Set("refresh_token", renewed["refresh_token"].(string))
	if status, out := tokenCall(t, base, renew); status != http.StatusBadRequest || out["error"] != "invalid_grant" {
		t.Fatalf("a revoked authorization renewed: %d %v", status, out)
	}

	// The revocation endpoint (RFC 7009) deletes an authorization too.
	to = consent(t, admin, base+"/oauth/authorize?"+authQuery.Encode(), true, false)
	exchange.Set("code", to.Query().Get("code"))
	exchange.Set("code_verifier", verifier)
	_, tokens = tokenCall(t, base, exchange)
	res, err = http.PostForm(base+"/api/oauth/revoke", url.Values{
		"token": {tokens["refresh_token"].(string)}, "client_id": {clientID},
	})
	if err != nil {
		t.Fatal(err)
	}
	_ = res.Body.Close()
	list = nil
	decode(t, admin.do(http.MethodGet, "/api/me/tokens", nil), &list)
	if res.StatusCode != http.StatusOK || len(list) != 0 {
		t.Fatalf("revoked %d, tokens %+v", res.StatusCode, list)
	}
}
