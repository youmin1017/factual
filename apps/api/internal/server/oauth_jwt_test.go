package server

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/go-jose/go-jose/v4"
	"github.com/go-jose/go-jose/v4/jwt"
)

// Integration tests of clients that prove themselves with a signed JWT
// (private_key_jwt, ADR-192), with a metadata document shaped as ChatGPT's.

func signAssertion(t *testing.T, key *rsa.PrivateKey, kid string, claims jwt.Claims) string {
	t.Helper()
	signer, err := jose.NewSigner(jose.SigningKey{Algorithm: jose.RS256, Key: jose.JSONWebKey{Key: key, KeyID: kid}},
		(&jose.SignerOptions{}).WithType("JWT"))
	if err != nil {
		t.Fatal(err)
	}
	out, err := jwt.Signed(signer).Claims(claims).Serialize()
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestOAuthPrivateKeyJWT(t *testing.T) {
	hs := newHarness(t)
	base := newOAuthServer(t, hs)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	newLedgerFixture(t, admin)

	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	other, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	site := newClientSite(t)
	hs.identity.SetDocumentClient(site.srv.Client())
	const redirect = "https://chatgpt.example/connector_platform_oauth_redirect"
	jwks, _ := json.Marshal(jose.JSONWebKeySet{Keys: []jose.JSONWebKey{
		{Key: &key.PublicKey, KeyID: "k1", Algorithm: "RS256", Use: "sig"},
	}})
	var set map[string]any
	_ = json.Unmarshal(jwks, &set)
	site.put("/jwks.json", set)
	clientID := site.url("/client.json")
	// As ChatGPT's own document has it.
	site.put("/client.json", map[string]any{
		"client_id": clientID, "client_name": "ChatGPT", "client_uri": "https://chatgpt.example/",
		"redirect_uris": []string{redirect}, "logo_uri": "https://chatgpt.example/logo.png",
		"token_endpoint_auth_method":            "private_key_jwt",
		"token_endpoint_auth_methods_supported": []string{"none", "private_key_jwt"},
		"grant_types":                           []string{"authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:jwt-bearer"},
		"response_types":                        []string{"code"}, "token_endpoint_auth_signing_alg": "RS256",
		"jwks_uri": site.url("/jwks.json"),
	})
	// A document that asks for private_key_jwt but says no keys is refused.
	site.put("/nokeys.json", map[string]any{
		"client_id": site.url("/nokeys.json"), "redirect_uris": []string{redirect}, "token_endpoint_auth_method": "private_key_jwt",
	})
	publicID := site.add("/public.json", "Public", redirect)

	var meta map[string]any
	res, err := http.Get(base + "/.well-known/oauth-authorization-server")
	if err != nil {
		t.Fatal(err)
	}
	_ = json.NewDecoder(res.Body).Decode(&meta)
	_ = res.Body.Close()
	if !strings.Contains(strings.Join(anyStrings(meta["token_endpoint_auth_methods_supported"]), " "), "private_key_jwt") ||
		!slices.Contains(anyStrings(meta["token_endpoint_auth_signing_alg_values_supported"]), "RS256") {
		t.Fatalf("metadata %v", meta)
	}

	verifier := strings.Repeat("v", 50)
	sum := sha256.Sum256([]byte(verifier))
	authQuery := func(id string) url.Values {
		return url.Values{
			"client_id": {id}, "redirect_uri": {redirect}, "response_type": {"code"},
			"code_challenge": {base64.RawURLEncoding.EncodeToString(sum[:])}, "code_challenge_method": {"S256"},
			"state": {"s"}, "scope": {"read write"},
		}
	}
	wantError(t, admin.do(http.MethodPost, "/api/oauth/authorize/check", oauthRequest(authQuery(site.url("/nokeys.json")))),
		http.StatusBadRequest, "oauth_client_document")
	to := consent(t, admin, base+"/oauth/authorize?"+authQuery(clientID).Encode(), true, true)
	code := to.Query().Get("code")
	if code == "" {
		t.Fatalf("consent sent %s", to)
	}

	tokenURL := base + "/api/oauth/token"
	claims := func(jti string, aud ...string) jwt.Claims {
		if len(aud) == 0 {
			aud = []string{tokenURL}
		}
		return jwt.Claims{
			Issuer: clientID, Subject: clientID, Audience: aud, ID: jti,
			IssuedAt: jwt.NewNumericDate(time.Now()), Expiry: jwt.NewNumericDate(time.Now().Add(5 * time.Minute)),
		}
	}
	exchange := url.Values{
		"grant_type": {"authorization_code"}, "code": {code}, "redirect_uri": {redirect},
		"code_verifier": {verifier}, "client_id": {clientID},
	}
	with := func(form url.Values, assertion string) url.Values {
		f := url.Values{}
		for k, v := range form {
			f[k] = v
		}
		f.Set("client_assertion_type", "urn:ietf:params:oauth:client-assertion-type:jwt-bearer")
		f.Set("client_assertion", assertion)
		return f
	}
	refused := func(name string, form url.Values, want string) {
		t.Helper()
		status, out := tokenCall(t, base, form)
		if status != http.StatusUnauthorized || out["error"] != "invalid_client" ||
			!strings.Contains(out["error_description"].(string), want) {
			t.Errorf("%s: %d %v", name, status, out)
		}
	}
	// Refused before the code is spent: no assertion, someone else's key,
	// another audience, no expiry, a lifetime past a day.
	refused("no assertion", exchange, "private_key_jwt")
	refused("another key", with(exchange, signAssertion(t, other, "k1", claims("a1"))), "no key")
	refused("another audience", with(exchange, signAssertion(t, key, "k1", claims("a2", "https://elsewhere.example/token"))), "aud")
	noExp := claims("a3")
	noExp.Expiry = nil
	refused("no exp", with(exchange, signAssertion(t, key, "k1", noExp)), "exp")
	long := claims("a4")
	long.Expiry = jwt.NewNumericDate(time.Now().Add(48 * time.Hour))
	refused("too long", with(exchange, signAssertion(t, key, "k1", long)), "longer than a day")

	status, tokens := tokenCall(t, base, with(exchange, signAssertion(t, key, "k1", claims("j1"))))
	if status != http.StatusOK || tokens["scope"] != "read write" {
		t.Fatalf("exchanged: %d %v", status, tokens)
	}
	// The same assertion is not taken twice; a new one, with client_id left
	// out (the assertion names the client), renews.
	renew := url.Values{"grant_type": {"refresh_token"}, "refresh_token": {tokens["refresh_token"].(string)}}
	refused("replayed", with(renew, signAssertion(t, key, "k1", claims("j1"))), "used before")
	status, renewed := tokenCall(t, base, with(renew, signAssertion(t, key, "k1", claims("j2"))))
	if status != http.StatusOK {
		t.Fatalf("renewed: %d %v", status, renewed)
	}

	// Revocation needs the assertion too (audience the revocation endpoint).
	revoke := func(assertion string) int {
		form := url.Values{"token": {renewed["refresh_token"].(string)}, "client_id": {clientID}}
		if assertion != "" {
			form = with(form, assertion)
		}
		res, err := http.PostForm(base+"/api/oauth/revoke", form)
		if err != nil {
			t.Fatal(err)
		}
		_ = res.Body.Close()
		return res.StatusCode
	}
	if code := revoke(""); code != http.StatusUnauthorized {
		t.Fatalf("revoked without an assertion: %d", code)
	}
	if code := revoke(signAssertion(t, key, "k1", claims("j3", base+"/api/oauth/revoke"))); code != http.StatusOK {
		t.Fatalf("revoke: %d", code)
	}
	var list []map[string]any
	decode(t, admin.do(http.MethodGet, "/api/me/tokens", nil), &list)
	if len(list) != 0 {
		t.Fatalf("after revoking: %v", list)
	}

	// A public client sends no assertion.
	to = consent(t, admin, base+"/oauth/authorize?"+authQuery(publicID).Encode(), true, false)
	pub := url.Values{
		"grant_type": {"authorization_code"}, "code": {to.Query().Get("code")}, "redirect_uri": {redirect},
		"code_verifier": {verifier}, "client_id": {publicID},
	}
	refused("assertion from a public client", with(pub, signAssertion(t, key, "k1", claims("p1"))), "public")
}

func anyStrings(v any) []string {
	var out []string
	if list, ok := v.([]any); ok {
		for _, x := range list {
			if s, ok := x.(string); ok {
				out = append(out, s)
			}
		}
	}
	return out
}
