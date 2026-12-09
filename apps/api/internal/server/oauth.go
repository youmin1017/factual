package server

// The OAuth endpoints of the Claude connector (ADR-186), outside the
// OpenAPI spec because OAuth fixes their shape: the metadata documents
// (RFC 9728 for the protected resource /api/mcp, RFC 8414 for the
// authorization server), the token endpoint and revocation (RFC 7009).
// Clients are known by their metadata document (ADR-187); there is no
// registration endpoint and no client secret (ADR-188); a client may prove
// itself with a signed JWT (private_key_jwt, ADR-192). They answer clients,
// not the web app: no session, no cross-site guard, CORS open (nothing here
// reads a cookie).
// The authorization endpoint is the web app's consent page /oauth/authorize,
// which asks the spec's /oauth/authorize operations as the logged-in user.

import (
	"errors"
	"net/http"
	"strings"

	"github.com/labstack/echo/v4"

	"factual/apps/api/internal/apispec"
	"factual/apps/api/internal/domain/identity"
)

const (
	protectedResourcePath = "/.well-known/oauth-protected-resource"
	authServerPath        = "/.well-known/oauth-authorization-server"
	oauthBase             = apispec.BaseURL + "/oauth"
)

// mountOAuth serves the OAuth endpoints; they answer 404 while the identity
// service has no issuer (FACTUAL_PUBLIC_URL), which is read per request.
func (s *server) mountOAuth(e *echo.Echo) {
	id := s.deps.Identity
	if id == nil {
		return
	}
	scopes := []string{identity.ScopeRead, identity.ScopeWrite}
	// on answers 404 while OAuth is off.
	on := func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			if id.Issuer() == "" {
				return echo.ErrNotFound
			}
			return next(c)
		}
	}

	resource := func(c echo.Context) error {
		return c.JSON(http.StatusOK, map[string]any{
			"resource":                 id.Resource(),
			"authorization_servers":    []string{id.Issuer()},
			"scopes_supported":         scopes,
			"bearer_methods_supported": []string{"header"},
			"resource_name":            "Factual",
		})
	}
	// At the path the resource's own path is appended to (RFC 9728 3.1),
	// and at the root for clients that look there.
	e.GET(protectedResourcePath+apispec.BaseURL+"/mcp", resource, openCORS, on)
	e.GET(protectedResourcePath, resource, openCORS, on)

	algs := make([]string, 0, len(identity.SigningAlgorithms))
	for _, a := range identity.SigningAlgorithms {
		algs = append(algs, string(a))
	}
	e.GET(authServerPath, func(c echo.Context) error {
		issuer := id.Issuer()
		return c.JSON(http.StatusOK, map[string]any{
			"issuer":                                                issuer,
			"authorization_endpoint":                                issuer + "/oauth/authorize",
			"token_endpoint":                                        id.TokenEndpoint(),
			"revocation_endpoint":                                   id.RevocationEndpoint(),
			"scopes_supported":                                      scopes,
			"response_types_supported":                              []string{"code"},
			"response_modes_supported":                              []string{"query"},
			"grant_types_supported":                                 []string{"authorization_code", "refresh_token"},
			"token_endpoint_auth_methods_supported":                 []string{"none", "private_key_jwt"},
			"revocation_endpoint_auth_methods_supported":            []string{"none", "private_key_jwt"},
			"token_endpoint_auth_signing_alg_values_supported":      algs,
			"revocation_endpoint_auth_signing_alg_values_supported": algs,
			"code_challenge_methods_supported":                      []string{"S256"},
			"client_id_metadata_document_supported":                 true,
			"authorization_response_iss_parameter_supported":        true,
		})
	}, openCORS, on)

	e.POST(oauthBase+"/token", func(c echo.Context) error {
		req, err := tokenRequest(c)
		if err != nil {
			return oauthJSONError(c, err)
		}
		out, err := id.Token(c.Request().Context(), req)
		if err != nil {
			return oauthJSONError(c, err)
		}
		noStore(c)
		return c.JSON(http.StatusOK, out)
	}, openCORS, on)

	e.POST(oauthBase+"/revoke", func(c echo.Context) error {
		req, err := tokenRequest(c)
		if err != nil {
			return oauthJSONError(c, err)
		}
		if err := id.Revoke(c.Request().Context(), req.ClientAuth, c.FormValue("token")); err != nil {
			return oauthJSONError(c, err)
		}
		return c.NoContent(http.StatusOK)
	}, openCORS, on)

	for _, path := range []string{oauthBase + "/token", oauthBase + "/revoke"} {
		e.OPTIONS(path, func(c echo.Context) error { return c.NoContent(http.StatusNoContent) }, openCORS)
	}
}

// tokenRequest reads a form posted to the token or revocation endpoint.
func tokenRequest(c echo.Context) (identity.TokenRequest, error) {
	r := c.Request()
	r.Body = http.MaxBytesReader(c.Response(), r.Body, 64<<10)
	if err := r.ParseForm(); err != nil {
		return identity.TokenRequest{}, &identity.OAuthError{
			Status: http.StatusBadRequest, Code: "invalid_request", Description: "send the parameters as a form",
		}
	}
	f := r.PostForm
	req := identity.TokenRequest{
		GrantType: f.Get("grant_type"), Code: f.Get("code"), RedirectURI: f.Get("redirect_uri"),
		CodeVerifier: f.Get("code_verifier"), RefreshToken: f.Get("refresh_token"),
		Resource: f.Get("resource"),
		ClientAuth: identity.ClientAuth{
			ClientID: f.Get("client_id"), AssertionType: f.Get("client_assertion_type"),
			Assertion: f.Get("client_assertion"),
		},
	}
	return req, nil
}

// oauthJSONError answers an error as OAuth does; any other error goes to
// the error handler.
func oauthJSONError(c echo.Context, err error) error {
	var oe *identity.OAuthError
	if !errors.As(err, &oe) {
		return err
	}
	noStore(c)
	return c.JSON(oe.Status, map[string]string{"error": oe.Code, "error_description": oe.Description})
}

func noStore(c echo.Context) {
	c.Response().Header().Set("Cache-Control", "no-store")
	c.Response().Header().Set("Pragma", "no-cache")
}

// openCORS lets any origin call (a browser-based MCP client): these
// endpoints take no cookie, so there is nothing for another site to borrow.
func openCORS(next echo.HandlerFunc) echo.HandlerFunc {
	return func(c echo.Context) error {
		h := c.Response().Header()
		h.Set("Access-Control-Allow-Origin", "*")
		h.Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		h.Set("Access-Control-Allow-Headers", "Authorization, Content-Type, MCP-Protocol-Version")
		h.Set("Access-Control-Max-Age", "86400")
		return next(c)
	}
}

// challenge is the WWW-Authenticate of a request to /api/mcp without a
// valid token: where the protected resource metadata is, so a client can
// start OAuth (RFC 9728 5.1), and which scopes there are.
func (s *server) challenge(invalid bool) string {
	parts := []string{`realm="factual"`}
	if invalid {
		parts = append(parts, `error="invalid_token"`)
	}
	if issuer := s.deps.Identity.Issuer(); issuer != "" {
		parts = append(parts,
			`resource_metadata="`+issuer+protectedResourcePath+apispec.BaseURL+`/mcp"`,
			`scope="`+identity.ScopeRead+" "+identity.ScopeWrite+`"`)
	}
	return "Bearer " + strings.Join(parts, ", ")
}
