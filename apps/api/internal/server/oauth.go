package server

// The OAuth endpoints of the Claude connector (ADR-186), outside the
// OpenAPI spec because OAuth fixes their shape: the metadata documents
// (RFC 9728 for the protected resource /api/mcp, RFC 8414 for the
// authorization server), dynamic client registration (RFC 7591), the token
// endpoint and revocation (RFC 7009). They answer clients, not the web app:
// no session, no cross-site guard, CORS open (nothing here reads a cookie).
// The authorization endpoint is the web app's consent page /oauth/authorize,
// which asks the spec's /oauth/authorize operations as the logged-in user.

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/labstack/echo/v4"
	"github.com/labstack/echo/v4/middleware"
	"golang.org/x/time/rate"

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

	e.GET(authServerPath, func(c echo.Context) error {
		issuer := id.Issuer()
		return c.JSON(http.StatusOK, map[string]any{
			"issuer":                                         issuer,
			"authorization_endpoint":                         issuer + "/oauth/authorize",
			"token_endpoint":                                 issuer + oauthBase + "/token",
			"registration_endpoint":                          issuer + oauthBase + "/register",
			"revocation_endpoint":                            issuer + oauthBase + "/revoke",
			"scopes_supported":                               scopes,
			"response_types_supported":                       []string{"code"},
			"response_modes_supported":                       []string{"query"},
			"grant_types_supported":                          []string{"authorization_code", "refresh_token"},
			"token_endpoint_auth_methods_supported":          []string{"none", "client_secret_basic", "client_secret_post"},
			"revocation_endpoint_auth_methods_supported":     []string{"none", "client_secret_basic", "client_secret_post"},
			"code_challenge_methods_supported":               []string{"S256"},
			"client_id_metadata_document_supported":          true,
			"authorization_response_iss_parameter_supported": true,
		})
	}, openCORS, on)

	// Registration is open, as MCP clients expect; a burst of 10 per
	// address, then one a minute, keeps it from filling the table.
	limit := middleware.RateLimiterWithConfig(middleware.RateLimiterConfig{
		Store: middleware.NewRateLimiterMemoryStoreWithConfig(middleware.RateLimiterMemoryStoreConfig{
			Rate: rate.Every(time.Minute), Burst: 10, ExpiresIn: time.Hour,
		}),
		DenyHandler: func(c echo.Context, _ string, _ error) error {
			return oauthJSONError(c, &identity.OAuthError{
				Status: http.StatusTooManyRequests, Code: "slow_down", Description: "too many registrations; try again later",
			})
		},
	})
	e.POST(oauthBase+"/register", func(c echo.Context) error {
		var reg identity.ClientRegistration
		if err := json.NewDecoder(http.MaxBytesReader(c.Response(), c.Request().Body, 64<<10)).Decode(&reg); err != nil {
			return oauthJSONError(c, &identity.OAuthError{
				Status: http.StatusBadRequest, Code: "invalid_client_metadata", Description: "the body is not a JSON registration",
			})
		}
		out, err := id.RegisterClient(c.Request().Context(), reg)
		if err != nil {
			return oauthJSONError(c, err)
		}
		return c.JSON(http.StatusCreated, out)
	}, openCORS, on, limit)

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
		if err := id.Revoke(c.Request().Context(), req.ClientID, req.ClientSecret, c.FormValue("token")); err != nil {
			return oauthJSONError(c, err)
		}
		return c.NoContent(http.StatusOK)
	}, openCORS, on)

	for _, path := range []string{oauthBase + "/register", oauthBase + "/token", oauthBase + "/revoke"} {
		e.OPTIONS(path, func(c echo.Context) error { return c.NoContent(http.StatusNoContent) }, openCORS)
	}
}

// tokenRequest reads a form posted to the token or revocation endpoint,
// the client's credentials from the form or Basic authentication.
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
		ClientID: f.Get("client_id"), ClientSecret: f.Get("client_secret"), Resource: f.Get("resource"),
	}
	if user, pass, ok := r.BasicAuth(); ok {
		req.ClientID, req.ClientSecret = user, pass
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
	if oe.Status == http.StatusUnauthorized {
		c.Response().Header().Set("WWW-Authenticate", `Basic realm="factual"`)
	}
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
