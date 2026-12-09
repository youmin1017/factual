package identity

// OAuth 2.1 for the Claude connector (ADR-186), so claude.ai and the Claude
// apps can connect without a token pasted by hand. The instance is its own
// authorization server for its one protected resource, /api/mcp:
//
//   - clients register themselves (RFC 7591 dynamic registration, open as
//     the MCP specification expects; a registration never allowed is
//     dropped after a day);
//   - the user allows a client on the consent page (/oauth/authorize, a page
//     of the web app behind the login), which asks CheckOAuthRequest and
//     answers AuthorizeOAuth: an authorization code, used once within ten
//     minutes with its PKCE verifier (S256 only);
//   - the token endpoint turns the code into an authorization: a row of
//     access_tokens with the client, whose access token lasts an hour and is
//     renewed with its refresh token (both replaced each time, the refresh
//     token lasting 60 days from its last use).
//
// An authorization is listed with the personal tokens on the users page,
// where it is renamed, allowed or refused writing, and revoked.

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"factual/apps/api/internal/api"
	"factual/apps/api/internal/apispec"
	"factual/apps/api/internal/domain/identity/internal/db"
	"factual/apps/api/internal/shared/apperr"
	"factual/apps/api/internal/shared/reqctx"
)

const (
	codePrefix    = "fcc_"
	refreshPrefix = "fcr_"
	secretPrefix  = "fcs_"

	accessTTL  = time.Hour
	refreshTTL = 60 * 24 * time.Hour
	codeTTL    = 10 * time.Minute
	// A registration no one allowed within a day is dropped.
	clientTTL = 24 * time.Hour

	maxRedirectURIs = 10
	maxURILength    = 2000

	// ScopeRead and ScopeWrite are the scopes a client may ask for: reading
	// the budget, and changing it as well (ADR-185).
	ScopeRead  = "read"
	ScopeWrite = "write"
)

// SetIssuer turns OAuth on with the origin browsers and clients reach the
// instance at (FACTUAL_PUBLIC_URL): the authorization server's issuer, the
// protected resource being <issuer>/api/mcp.
func (s *Service) SetIssuer(publicURL string) {
	s.issuer = strings.TrimRight(publicURL, "/")
}

// Issuer is the authorization server's issuer; "" while OAuth is off.
func (s *Service) Issuer() string {
	if s == nil {
		return ""
	}
	return s.issuer
}

// Resource is the protected resource OAuth tokens are for: the MCP endpoint.
func (s *Service) Resource() string { return s.issuer + apispec.BaseURL + "/mcp" }

// OAuthError is an error answered as OAuth answers them (RFC 6749 5.2,
// RFC 7591 3.2.2): {"error": Code, "error_description": Description}.
type OAuthError struct {
	Status      int
	Code        string
	Description string
}

func (e *OAuthError) Error() string { return e.Code + ": " + e.Description }

func oauthError(status int, code, description string) *OAuthError {
	return &OAuthError{Status: status, Code: code, Description: description}
}

// ---------- registration (RFC 7591)

// ClientRegistration is a dynamic registration request.
type ClientRegistration struct {
	RedirectURIs            []string `json:"redirect_uris"`
	ClientName              string   `json:"client_name,omitempty"`
	TokenEndpointAuthMethod string   `json:"token_endpoint_auth_method,omitempty"`
	GrantTypes              []string `json:"grant_types,omitempty"`
	ResponseTypes           []string `json:"response_types,omitempty"`
	Scope                   string   `json:"scope,omitempty"`
}

// RegisteredClient is the registration's answer.
type RegisteredClient struct {
	ClientID                string   `json:"client_id"`
	ClientSecret            string   `json:"client_secret,omitempty"`
	ClientIDIssuedAt        int64    `json:"client_id_issued_at"`
	ClientSecretExpiresAt   *int64   `json:"client_secret_expires_at,omitempty"`
	ClientName              string   `json:"client_name,omitempty"`
	RedirectURIs            []string `json:"redirect_uris"`
	TokenEndpointAuthMethod string   `json:"token_endpoint_auth_method"`
	GrantTypes              []string `json:"grant_types"`
	ResponseTypes           []string `json:"response_types"`
	Scope                   string   `json:"scope"`
}

// RegisterClient registers a client: its redirect URIs (https, or http on
// this computer: localhost, 127.0.0.1, [::1]), its name, and a secret unless
// it is a public client (token_endpoint_auth_method none).
func (s *Service) RegisterClient(ctx context.Context, r ClientRegistration) (RegisteredClient, error) {
	bad := func(code, description string) (RegisteredClient, error) {
		return RegisteredClient{}, oauthError(http.StatusBadRequest, code, description)
	}
	if len(r.RedirectURIs) == 0 || len(r.RedirectURIs) > maxRedirectURIs {
		return bad("invalid_redirect_uri", fmt.Sprintf("give 1 to %d redirect_uris", maxRedirectURIs))
	}
	for _, u := range r.RedirectURIs {
		if err := checkRedirectURI(u); err != "" {
			return bad("invalid_redirect_uri", fmt.Sprintf("%q: %s", u, err))
		}
	}
	method := r.TokenEndpointAuthMethod
	switch method {
	case "":
		// RFC 7591 2: the default is client_secret_basic.
		method = "client_secret_basic"
	case "none", "client_secret_basic", "client_secret_post":
	default:
		return bad("invalid_client_metadata", "token_endpoint_auth_method is none, client_secret_basic or client_secret_post")
	}
	grants := r.GrantTypes
	if len(grants) == 0 {
		grants = []string{"authorization_code", "refresh_token"}
	}
	// Grant types not offered here are left out of the registration (RFC
	// 7591 3.2.1 lets the server answer what it accepted); the code flow is
	// what is needed.
	if !slices.Contains(grants, "authorization_code") {
		return bad("invalid_client_metadata", "grant_types must include authorization_code")
	}
	grants = slices.DeleteFunc(slices.Clone(grants), func(g string) bool {
		return g != "authorization_code" && g != "refresh_token"
	})
	responses := r.ResponseTypes
	if len(responses) == 0 {
		responses = []string{"code"}
	}
	for _, rt := range responses {
		if rt != "code" {
			return bad("invalid_client_metadata", "response_types is code")
		}
	}
	name := truncate(strings.TrimSpace(r.ClientName), maxTokenName)

	now := s.now().UTC()
	if err := s.pruneOAuth(ctx, now); err != nil {
		return RegisteredClient{}, err
	}
	id := uuid.New()
	out := RegisteredClient{
		ClientID: id.String(), ClientIDIssuedAt: now.Unix(), ClientName: name, RedirectURIs: r.RedirectURIs,
		TokenEndpointAuthMethod: method, GrantTypes: grants, ResponseTypes: responses,
		Scope: ScopeRead + " " + ScopeWrite,
	}
	var secretHash []byte
	if method != "none" {
		out.ClientSecret = secretPrefix + randomToken()
		secretHash = hashToken(out.ClientSecret)
		never := int64(0)
		out.ClientSecretExpiresAt = &never
	}
	err := s.q.CreateOAuthClient(ctx, db.CreateOAuthClientParams{
		ID: id, Name: name, RedirectUris: r.RedirectURIs, SecretHash: secretHash, CreatedAt: now,
	})
	return out, err
}

// checkRedirectURI says what is wrong with a redirect URI, or "".
func checkRedirectURI(raw string) string {
	if len(raw) > maxURILength {
		return "too long"
	}
	u, err := url.Parse(raw)
	if err != nil || !u.IsAbs() || u.Host == "" {
		return "not an absolute URL"
	}
	if u.Fragment != "" || strings.Contains(raw, "#") {
		return "has a fragment"
	}
	switch {
	case u.Scheme == "https":
		return ""
	case u.Scheme == "http" && isLoopback(u.Hostname()):
		return ""
	}
	return "must be https, or http on localhost"
}

func isLoopback(host string) bool {
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// redirectMatches says whether the redirect URI asked for is one the client
// registered: the same text, except that the port of a loopback address may
// differ (RFC 8252 7.3: a native app listens on whatever port it got).
func redirectMatches(registered []string, asked string) bool {
	if slices.Contains(registered, asked) {
		return true
	}
	a, err := url.Parse(asked)
	if err != nil || a.Scheme != "http" || !isLoopback(a.Hostname()) {
		return false
	}
	for _, r := range registered {
		u, err := url.Parse(r)
		if err == nil && u.Scheme == a.Scheme && u.Hostname() == a.Hostname() &&
			u.EscapedPath() == a.EscapedPath() && u.RawQuery == a.RawQuery {
			return true
		}
	}
	return false
}

// redirectHost is where a redirect URI sends the browser, as the consent
// page and the users page name it: claude.ai, localhost.
func redirectHost(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" {
		return raw
	}
	return u.Hostname()
}

// ---------- authorization request (the consent page)

// authRequest is a checked authorization request.
type authRequest struct {
	client   db.OauthClient
	redirect string
	state    string
	write    bool
}

var codeChallengeRE = regexp.MustCompile(`^[A-Za-z0-9_-]{43,128}$`)

// checkAuthRequest checks an authorization request. A client or redirect
// URI that cannot be trusted is an API error (nothing goes back to the
// client); any other fault is an OAuthError to send to the redirect URI.
func (s *Service) checkAuthRequest(ctx context.Context, r api.OAuthRequest) (authRequest, *OAuthError, error) {
	if s.issuer == "" {
		return authRequest{}, nil, apperr.New(http.StatusNotFound, "oauth_off", "OAuth is not set up on this server")
	}
	client, err := s.authClient(ctx, strings.TrimSpace(r.ClientId))
	if err != nil {
		return authRequest{}, nil, err
	}
	redirect := strings.TrimSpace(r.RedirectUri)
	if redirect == "" && len(client.RedirectUris) == 1 {
		redirect = client.RedirectUris[0]
	}
	if !redirectMatches(client.RedirectUris, redirect) {
		return authRequest{}, nil, apperr.New(http.StatusBadRequest, "oauth_redirect_mismatch",
			"the redirect URI is not one the client registered")
	}
	ar := authRequest{client: client, redirect: redirect, state: param(r.State)}

	scopes := strings.Fields(param(r.Scope))
	ar.write = len(scopes) == 0 || slices.Contains(scopes, ScopeWrite)
	switch {
	case param(r.ResponseType) != "code":
		return ar, oauthError(0, "unsupported_response_type", "response_type must be code"), nil
	case param(r.CodeChallenge) == "":
		return ar, oauthError(0, "invalid_request", "PKCE is required: send code_challenge (S256)"), nil
	case param(r.CodeChallengeMethod) != "S256":
		return ar, oauthError(0, "invalid_request", "code_challenge_method must be S256"), nil
	case !codeChallengeRE.MatchString(param(r.CodeChallenge)):
		return ar, oauthError(0, "invalid_request", "code_challenge is not a S256 challenge"), nil
	case !s.isResource(param(r.Resource)):
		return ar, oauthError(0, "invalid_target", "the only resource here is "+s.Resource()), nil
	}
	return ar, nil, nil
}

// authClient is the client an authorization request names: a registered
// one by its id, or one known by its metadata document (ADR-187).
func (s *Service) authClient(ctx context.Context, clientID string) (db.OauthClient, error) {
	if isDocumentClient(clientID) {
		c, err := s.documentClient(ctx, clientID)
		var de documentError
		if errors.As(err, &de) {
			return c, apperr.New(http.StatusBadRequest, "oauth_client_document", de.Error())
		}
		return c, err
	}
	unknown := apperr.New(http.StatusBadRequest, "oauth_client_unknown", "no such client: connect again from the app")
	id, err := uuid.Parse(clientID)
	if err != nil {
		return db.OauthClient{}, unknown
	}
	c, err := s.q.GetOAuthClient(ctx, id)
	if isNoRows(err) {
		return c, unknown
	}
	return c, err
}

// verifiedBy is the site that vouches for a client: the host of its
// metadata document; "" for a registered client, which names itself.
func verifiedBy(c db.OauthClient) string {
	if !c.MetadataUrl.Valid {
		return ""
	}
	return redirectHost(c.MetadataUrl.String)
}

// isResource says whether a resource parameter (RFC 8707) names the MCP
// endpoint; none given is fine.
func (s *Service) isResource(resource string) bool {
	return resource == "" || strings.TrimRight(resource, "/") == s.Resource()
}

// redirectWith is the client's redirect URI with the answer's parameters,
// its state and the issuer (RFC 9207).
func (s *Service) redirectWith(ar authRequest, params url.Values) string {
	u, err := url.Parse(ar.redirect)
	if err != nil {
		return ar.redirect
	}
	q := u.Query()
	for k, v := range params {
		q[k] = v
	}
	if ar.state != "" {
		q.Set("state", ar.state)
	}
	q.Set("iss", s.issuer)
	u.RawQuery = q.Encode()
	return u.String()
}

func (s *Service) errorRedirect(ar authRequest, e *OAuthError) string {
	return s.redirectWith(ar, url.Values{"error": {e.Code}, "error_description": {e.Description}})
}

func (h *Handlers) CheckOAuthRequest(ctx context.Context, req api.CheckOAuthRequestRequestObject) (api.CheckOAuthRequestResponseObject, error) {
	ar, oerr, err := h.s.checkAuthRequest(ctx, *req.Body)
	if err != nil {
		return nil, err
	}
	out := api.OAuthCheck{
		ClientName: ar.client.Name, RedirectHost: redirectHost(ar.redirect), Write: ar.write,
	}
	if by := verifiedBy(ar.client); by != "" {
		out.VerifiedBy = &by
	}
	if oerr != nil {
		r := h.s.errorRedirect(ar, oerr)
		out.Redirect = &r
	}
	return api.CheckOAuthRequest200JSONResponse(out), nil
}

func (h *Handlers) AuthorizeOAuth(ctx context.Context, req api.AuthorizeOAuthRequestObject) (api.AuthorizeOAuthResponseObject, error) {
	ar, oerr, err := h.s.checkAuthRequest(ctx, req.Body.Request)
	if err != nil {
		return nil, err
	}
	if oerr != nil {
		return api.AuthorizeOAuth200JSONResponse{Redirect: h.s.errorRedirect(ar, oerr)}, nil
	}
	if !req.Body.Allow {
		return api.AuthorizeOAuth200JSONResponse{
			Redirect: h.s.errorRedirect(ar, oauthError(0, "access_denied", "the user did not allow it")),
		}, nil
	}
	code := codePrefix + randomToken()
	err = h.s.q.CreateOAuthCode(ctx, db.CreateOAuthCodeParams{
		CodeHash: hashToken(code), ClientID: ar.client.ID, UserID: reqctx.Caller(ctx).UserID,
		RedirectUri: ar.redirect, CodeChallenge: param(req.Body.Request.CodeChallenge),
		CanWrite: req.Body.Write, ExpiresAt: h.s.now().UTC().Add(codeTTL),
	})
	if err != nil {
		return nil, err
	}
	return api.AuthorizeOAuth200JSONResponse{Redirect: h.s.redirectWith(ar, url.Values{"code": {code}})}, nil
}

// ---------- the token endpoint

// TokenRequest is a token request's form, the client's credentials taken
// from the form or from Basic authentication.
type TokenRequest struct {
	GrantType    string
	Code         string
	RedirectURI  string
	CodeVerifier string
	RefreshToken string
	ClientID     string
	ClientSecret string
	Resource     string
}

// TokenResponse is a token endpoint's answer (RFC 6749 5.1).
type TokenResponse struct {
	AccessToken  string `json:"access_token"`
	TokenType    string `json:"token_type"`
	ExpiresIn    int64  `json:"expires_in"`
	RefreshToken string `json:"refresh_token"`
	Scope        string `json:"scope"`
}

// oauthClient authenticates a client at the token and revocation endpoints.
func (s *Service) oauthClient(ctx context.Context, clientID, secret string) (db.OauthClient, error) {
	invalid := oauthError(http.StatusUnauthorized, "invalid_client", "unknown client or wrong secret")
	if isDocumentClient(clientID) {
		// Known since its authorization request read the document; it has
		// no secret.
		c, err := s.q.GetOAuthClientByURL(ctx, pgtype.Text{String: clientID, Valid: true})
		if isNoRows(err) {
			return c, invalid
		}
		return c, err
	}
	id, err := uuid.Parse(clientID)
	if err != nil {
		return db.OauthClient{}, invalid
	}
	c, err := s.q.GetOAuthClient(ctx, id)
	if isNoRows(err) {
		return db.OauthClient{}, invalid
	}
	if err != nil {
		return db.OauthClient{}, err
	}
	if c.SecretHash != nil && subtle.ConstantTimeCompare(c.SecretHash, hashToken(secret)) != 1 {
		return db.OauthClient{}, invalid
	}
	return c, nil
}

// Token answers the token endpoint: an authorization code or a refresh
// token for a new access token and refresh token.
func (s *Service) Token(ctx context.Context, r TokenRequest) (TokenResponse, error) {
	if s.issuer == "" {
		return TokenResponse{}, oauthError(http.StatusNotFound, "invalid_request", "OAuth is not set up on this server")
	}
	client, err := s.oauthClient(ctx, r.ClientID, r.ClientSecret)
	if err != nil {
		return TokenResponse{}, err
	}
	if !s.isResource(r.Resource) {
		return TokenResponse{}, oauthError(http.StatusBadRequest, "invalid_target", "the only resource here is "+s.Resource())
	}
	now := s.now().UTC()
	if err := s.pruneOAuth(ctx, now); err != nil {
		return TokenResponse{}, err
	}
	switch r.GrantType {
	case "authorization_code":
		return s.exchangeCode(ctx, client, r, now)
	case "refresh_token":
		return s.refresh(ctx, client, r, now)
	}
	return TokenResponse{}, oauthError(http.StatusBadRequest, "unsupported_grant_type",
		"grant_type is authorization_code or refresh_token")
}

func invalidGrant(description string) *OAuthError {
	return oauthError(http.StatusBadRequest, "invalid_grant", description)
}

func (s *Service) exchangeCode(ctx context.Context, client db.OauthClient, r TokenRequest, now time.Time) (TokenResponse, error) {
	if !strings.HasPrefix(r.Code, codePrefix) {
		return TokenResponse{}, invalidGrant("unknown code")
	}
	// Taken at once: a code is used once, even by a request that fails.
	code, err := s.q.TakeOAuthCode(ctx, hashToken(r.Code))
	if isNoRows(err) {
		return TokenResponse{}, invalidGrant("unknown or used code")
	}
	if err != nil {
		return TokenResponse{}, err
	}
	switch {
	case code.ClientID != client.ID:
		return TokenResponse{}, invalidGrant("the code was given to another client")
	case !now.Before(code.ExpiresAt):
		return TokenResponse{}, invalidGrant("the code has expired")
	case r.RedirectURI != "" && r.RedirectURI != code.RedirectUri:
		return TokenResponse{}, invalidGrant("redirect_uri differs from the authorization request's")
	case !pkceMatches(r.CodeVerifier, code.CodeChallenge):
		return TokenResponse{}, invalidGrant("code_verifier does not match the code_challenge")
	}
	name := client.Name
	if name == "" {
		name = verifiedBy(client)
	}
	if name == "" {
		name = redirectHost(code.RedirectUri)
	}
	access, refresh := TokenPrefix+randomToken(), refreshPrefix+randomToken()
	err = s.q.CreateOAuthGrant(ctx, db.CreateOAuthGrantParams{
		ID: uuid.New(), UserID: code.UserID, Name: truncate(name, maxTokenName), TokenHash: hashToken(access),
		CreatedAt: now, CanWrite: code.CanWrite, ClientID: pgtype.UUID{Bytes: client.ID, Valid: true},
		ExpiresAt:        pgtype.Timestamptz{Time: now.Add(accessTTL), Valid: true},
		RefreshHash:      hashToken(refresh),
		RefreshExpiresAt: pgtype.Timestamptz{Time: now.Add(refreshTTL), Valid: true},
	})
	if err != nil {
		return TokenResponse{}, err
	}
	return tokenResponse(access, refresh, code.CanWrite), nil
}

// pkceMatches checks a PKCE verifier against its S256 challenge (RFC 7636).
func pkceMatches(verifier, challenge string) bool {
	if n := utf8.RuneCountInString(verifier); n < 43 || n > 128 {
		return false
	}
	sum := sha256.Sum256([]byte(verifier))
	return subtle.ConstantTimeCompare([]byte(base64.RawURLEncoding.EncodeToString(sum[:])), []byte(challenge)) == 1
}

func (s *Service) refresh(ctx context.Context, client db.OauthClient, r TokenRequest, now time.Time) (TokenResponse, error) {
	if !strings.HasPrefix(r.RefreshToken, refreshPrefix) {
		return TokenResponse{}, invalidGrant("unknown refresh token")
	}
	old := hashToken(r.RefreshToken)
	g, err := s.q.GetOAuthGrantByRefresh(ctx, old)
	if isNoRows(err) {
		return TokenResponse{}, invalidGrant("unknown or revoked refresh token")
	}
	if err != nil {
		return TokenResponse{}, err
	}
	switch {
	case !g.ClientID.Valid || uuid.UUID(g.ClientID.Bytes) != client.ID:
		return TokenResponse{}, invalidGrant("the refresh token was given to another client")
	case !g.RefreshExpiresAt.Valid || !now.Before(g.RefreshExpiresAt.Time):
		return TokenResponse{}, invalidGrant("the refresh token has expired: connect again")
	case g.Disabled || g.Username == "":
		return TokenResponse{}, invalidGrant("the user may not log in")
	}
	access, refresh := TokenPrefix+randomToken(), refreshPrefix+randomToken()
	n, err := s.q.RenewOAuthGrant(ctx, db.RenewOAuthGrantParams{
		ID: g.ID, RefreshHash: old, TokenHash: hashToken(access),
		ExpiresAt:        pgtype.Timestamptz{Time: now.Add(accessTTL), Valid: true},
		RefreshHash_2:    hashToken(refresh),
		RefreshExpiresAt: pgtype.Timestamptz{Time: now.Add(refreshTTL), Valid: true},
	})
	if err != nil {
		return TokenResponse{}, err
	}
	if n == 0 {
		// Renewed by a request a moment before this one.
		return TokenResponse{}, invalidGrant("the refresh token was just used")
	}
	return tokenResponse(access, refresh, g.CanWrite), nil
}

func tokenResponse(access, refresh string, write bool) TokenResponse {
	scope := ScopeRead
	if write {
		scope += " " + ScopeWrite
	}
	return TokenResponse{
		AccessToken: access, TokenType: "Bearer", ExpiresIn: int64(accessTTL / time.Second),
		RefreshToken: refresh, Scope: scope,
	}
}

// Revoke answers the revocation endpoint (RFC 7009): the authorization an
// access or refresh token of the client belongs to is deleted. An unknown
// token is no error.
func (s *Service) Revoke(ctx context.Context, clientID, secret, token string) error {
	client, err := s.oauthClient(ctx, clientID, secret)
	if err != nil {
		return err
	}
	_, err = s.q.RevokeOAuthToken(ctx, db.RevokeOAuthTokenParams{
		ClientID: pgtype.UUID{Bytes: client.ID, Valid: true}, TokenHash: hashToken(token),
	})
	return err
}

// pruneOAuth drops expired codes and authorizations, and registrations
// never allowed.
func (s *Service) pruneOAuth(ctx context.Context, now time.Time) error {
	if err := s.q.PruneOAuthCodes(ctx, now); err != nil {
		return err
	}
	if err := s.q.PruneOAuthGrants(ctx, pgtype.Timestamptz{Time: now, Valid: true}); err != nil {
		return err
	}
	return s.q.PruneOAuthClients(ctx, now.Add(-clientTTL))
}

// param is an optional request parameter, trimmed.
func param(s *string) string { return strings.TrimSpace(deref(s)) }
