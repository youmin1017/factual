package identity

// OAuth clients known by a client ID metadata document (ADR-187): instead of
// registering, a client such as claude.ai uses an https URL as its
// client_id, and the JSON there gives its name and redirect URIs. The
// client is then who that site says it is: only claude.ai can put a document
// on claude.ai. The document is read when the client asks for an
// authorization (and again once it is ten minutes old) and kept as a row of
// oauth_clients, which codes and authorizations point at as for a
// registered client. Reading a URL a stranger names is done with care: https
// only, to public addresses only (checked on the address actually dialled,
// so DNS cannot point it inside), no redirects, a few seconds and 64 KiB at
// most.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"factual/apps/api/internal/domain/identity/internal/db"
)

const (
	documentTTL     = 10 * time.Minute
	documentTimeout = 5 * time.Second
	maxDocument     = 64 << 10
)

// isDocumentClient says whether a client_id is a metadata document's URL
// rather than the id of a registered client.
func isDocumentClient(clientID string) bool { return strings.HasPrefix(clientID, "https://") }

// documentError is why a client's metadata document cannot be used.
type documentError struct{ reason string }

func (e documentError) Error() string { return "client metadata document: " + e.reason }

// checkDocumentURL says what is wrong with a client_id URL, or "": https,
// a host, a path, no credentials, fragment or dot segments.
func checkDocumentURL(raw string) string {
	if len(raw) > maxURILength {
		return "the URL is too long"
	}
	u, err := url.Parse(raw)
	switch {
	case err != nil || u.Scheme != "https" || u.Host == "":
		return "the client_id is not an https URL"
	case u.User != nil:
		return "the URL has credentials"
	case u.Fragment != "" || strings.Contains(raw, "#"):
		return "the URL has a fragment"
	case u.Path == "" || u.Path == "/":
		return "the URL has no path"
	}
	for _, seg := range strings.Split(u.Path, "/") {
		if seg == "." || seg == ".." {
			return "the URL has dot segments"
		}
	}
	return ""
}

// clientDocument is what a client metadata document says that is used here.
type clientDocument struct {
	ClientID                string   `json:"client_id"`
	ClientName              string   `json:"client_name"`
	RedirectURIs            []string `json:"redirect_uris"`
	TokenEndpointAuthMethod string   `json:"token_endpoint_auth_method"`
	GrantTypes              []string `json:"grant_types"`
	ResponseTypes           []string `json:"response_types"`
	// For private_key_jwt (ADR-192): where the client's public keys are, or
	// the keys themselves, and the algorithm it signs with.
	JWKSURI    string          `json:"jwks_uri"`
	JWKS       json.RawMessage `json:"jwks"`
	SigningAlg string          `json:"token_endpoint_auth_signing_alg"`
}

// documentClient is the client a metadata document describes: the row kept
// for it, read again when it is older than ten minutes.
func (s *Service) documentClient(ctx context.Context, clientID string) (db.OauthClient, error) {
	if why := checkDocumentURL(clientID); why != "" {
		return db.OauthClient{}, documentError{why}
	}
	now := s.now().UTC()
	kept, err := s.q.GetOAuthClientByURL(ctx, clientID)
	switch {
	case err == nil && now.Sub(kept.FetchedAt) < documentTTL:
		return kept, nil
	case err != nil && !isNoRows(err):
		return db.OauthClient{}, err
	}
	doc, err := s.readDocument(ctx, clientID)
	if err != nil {
		return db.OauthClient{}, err
	}
	params := db.SaveOAuthClientDocumentParams{
		ID: uuid.New(), Name: truncate(strings.TrimSpace(doc.ClientName), maxTokenName), RedirectUris: doc.RedirectURIs,
		MetadataUrl: clientID, FetchedAt: now, AuthMethod: authNone,
	}
	if doc.TokenEndpointAuthMethod == authPrivateKeyJWT {
		params.AuthMethod = authPrivateKeyJWT
		params.JwksUri = pgtype.Text{String: doc.JWKSURI, Valid: doc.JWKSURI != ""}
		params.Jwks = pgtype.Text{String: string(doc.JWKS), Valid: len(doc.JWKS) > 0}
	}
	return s.q.SaveOAuthClientDocument(ctx, params)
}

// fetchJSON reads JSON from a URL a stranger named (a metadata document,
// a JWKS): public addresses only, a few seconds and 64 KiB at most.
func (s *Service) fetchJSON(ctx context.Context, url string, out any) error {
	ctx, cancel := context.WithTimeout(ctx, documentTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return documentError{"the URL cannot be read"}
	}
	req.Header.Set("Accept", "application/json")
	res, err := s.documents.Do(req)
	if err != nil {
		var refused publicOnly
		if errors.As(err, &refused) {
			return documentError{"the URL is not on a public address"}
		}
		return documentError{"the URL cannot be reached"}
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode != http.StatusOK {
		return documentError{fmt.Sprintf("the URL answered %d", res.StatusCode)}
	}
	raw, err := io.ReadAll(io.LimitReader(res.Body, maxDocument+1))
	if err != nil {
		return documentError{"the document cannot be read"}
	}
	if len(raw) > maxDocument {
		return documentError{"the document is too large"}
	}
	if err := json.Unmarshal(raw, out); err != nil {
		return documentError{"the document is not JSON"}
	}
	return nil
}

// readDocument fetches and checks a client metadata document.
func (s *Service) readDocument(ctx context.Context, clientID string) (clientDocument, error) {
	var doc clientDocument
	if err := s.fetchJSON(ctx, clientID, &doc); err != nil {
		return doc, err
	}
	switch {
	case doc.ClientID != clientID:
		return doc, documentError{"its client_id is not its own URL"}
	case len(doc.RedirectURIs) == 0 || len(doc.RedirectURIs) > maxRedirectURIs:
		return doc, documentError{fmt.Sprintf("it needs 1 to %d redirect_uris", maxRedirectURIs)}
	case doc.TokenEndpointAuthMethod != "" && doc.TokenEndpointAuthMethod != authNone &&
		doc.TokenEndpointAuthMethod != authPrivateKeyJWT:
		// A client known by its document has no secret here.
		return doc, documentError{"token_endpoint_auth_method must be none or private_key_jwt"}
	}
	if doc.TokenEndpointAuthMethod == authPrivateKeyJWT {
		if why := checkClientKeys(doc); why != "" {
			return doc, documentError{why}
		}
	}
	for _, u := range doc.RedirectURIs {
		if why := checkRedirectURI(u); why != "" {
			return doc, documentError{fmt.Sprintf("redirect URI %q: %s", u, why)}
		}
	}
	// Grant types this server does not offer (claude.ai's list has
	// jwt-bearer) are simply not used; the code flow is what is needed.
	if len(doc.GrantTypes) > 0 && !slices.Contains(doc.GrantTypes, "authorization_code") {
		return doc, documentError{"grant_types must include authorization_code"}
	}
	if len(doc.ResponseTypes) > 0 && !slices.Contains(doc.ResponseTypes, "code") {
		return doc, documentError{"response_types must include code"}
	}
	return doc, nil
}

// publicOnly refuses to dial an address that is not on the public
// internet.
type publicOnly struct{ addr string }

func (e publicOnly) Error() string { return e.addr + " is not a public address" }

// cgnat is the shared address space of carrier-grade NAT (RFC 6598).
var cgnat = netip.MustParsePrefix("100.64.0.0/10")

func isPublic(addr netip.Addr) bool {
	addr = addr.Unmap()
	return addr.IsGlobalUnicast() && !addr.IsPrivate() && !addr.IsLoopback() &&
		!addr.IsLinkLocalUnicast() && !cgnat.Contains(addr)
}

// documentHTTPClient reads metadata documents: public addresses only,
// checked on the address dialled after DNS; no proxy, no redirects.
func documentHTTPClient() *http.Client {
	dialer := &net.Dialer{
		Timeout: documentTimeout,
		Control: func(_, address string, _ syscall.RawConn) error {
			host, _, err := net.SplitHostPort(address)
			if err != nil {
				return publicOnly{address}
			}
			addr, err := netip.ParseAddr(host)
			if err != nil || !isPublic(addr) {
				return publicOnly{host}
			}
			return nil
		},
	}
	return &http.Client{
		Timeout: documentTimeout,
		Transport: &http.Transport{
			DialContext:            dialer.DialContext,
			TLSHandshakeTimeout:    documentTimeout,
			ResponseHeaderTimeout:  documentTimeout,
			MaxResponseHeaderBytes: 16 << 10,
		},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

// SetDocumentClient replaces the HTTP client that reads client metadata
// documents (tests read them from a local server).
func (s *Service) SetDocumentClient(c *http.Client) { s.documents = c }
