package identity

// Clients that prove themselves with a signed JWT (private_key_jwt, RFC
// 7523 2.2, ADR-192), as ChatGPT's metadata document asks. Such a client
// sends, at the token and revocation endpoints, a JWT it signed with its
// private key; the public keys are where its document says (jwks_uri, read
// with the same care as documents, or jwks in the document itself). The
// JWT must name the client as issuer and subject and this server's token
// endpoint (or issuer) as audience, be unexpired and at most a day long,
// and carry a jti that is accepted once. A client whose document names
// private_key_jwt must use it; one whose document names none sends none.

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/go-jose/go-jose/v4"
	"github.com/go-jose/go-jose/v4/jwt"

	"factual/apps/api/internal/domain/identity/internal/db"
)

const (
	authNone          = "none"
	authPrivateKeyJWT = "private_key_jwt"

	// AssertionType is client_assertion_type for a JWT (RFC 7523 2.2).
	AssertionType = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer"

	// keysTTL is how long a client's JWKS is used before it is read again;
	// a key id not in it is looked for again at most every keysRetry.
	keysTTL   = 10 * time.Minute
	keysRetry = time.Minute
	// An assertion lives a day at most, so its jti is kept that long.
	maxAssertionLife = 24 * time.Hour
	assertionLeeway  = 30 * time.Second
)

// SigningAlgorithms are the algorithms a client assertion may be signed with.
var SigningAlgorithms = []jose.SignatureAlgorithm{
	jose.RS256, jose.RS384, jose.RS512, jose.PS256, jose.PS384, jose.PS512,
	jose.ES256, jose.ES384, jose.ES512, jose.EdDSA,
}

// checkClientKeys says what is wrong with where a private_key_jwt client's
// keys are, or "".
func checkClientKeys(doc clientDocument) string {
	if doc.SigningAlg != "" && !slices.Contains(SigningAlgorithms, jose.SignatureAlgorithm(doc.SigningAlg)) {
		return "token_endpoint_auth_signing_alg is not one this server checks"
	}
	switch {
	case doc.JWKSURI != "" && len(doc.JWKS) > 0:
		return "give jwks_uri or jwks, not both"
	case doc.JWKSURI != "":
		if !strings.HasPrefix(doc.JWKSURI, "https://") || len(doc.JWKSURI) > maxURILength {
			return "jwks_uri must be an https URL"
		}
	case len(doc.JWKS) > 0:
		if _, err := publicKeys(doc.JWKS); err != nil {
			return "jwks: " + err.Error()
		}
	default:
		return "private_key_jwt needs jwks_uri or jwks"
	}
	return ""
}

// publicKeys reads a JWKS, keeping the public signing keys.
func publicKeys(raw []byte) ([]jose.JSONWebKey, error) {
	var set jose.JSONWebKeySet
	if err := json.Unmarshal(raw, &set); err != nil {
		return nil, errors.New("not a JWKS")
	}
	var keys []jose.JSONWebKey
	for _, k := range set.Keys {
		if k.Valid() && k.IsPublic() && (k.Use == "" || k.Use == "sig") {
			keys = append(keys, k)
		}
	}
	if len(keys) == 0 {
		return nil, errors.New("no public signing key")
	}
	return keys, nil
}

// keyCache keeps clients' JWKS read from their jwks_uri.
type keyCache struct {
	mu   sync.Mutex
	sets map[string]cachedKeys
}

type cachedKeys struct {
	keys []jose.JSONWebKey
	read time.Time
}

func newKeyCache() *keyCache { return &keyCache{sets: map[string]cachedKeys{}} }

// clientKeys are a client's public keys: from its document, or from its
// jwks_uri (kept ten minutes; read again sooner when a key id is missing,
// at most once a minute, as a client may have rotated its keys).
func (s *Service) clientKeys(ctx context.Context, c db.OauthClient, kid string) ([]jose.JSONWebKey, error) {
	if c.Jwks.Valid {
		return publicKeys([]byte(c.Jwks.String))
	}
	if !c.JwksUri.Valid {
		return nil, errors.New("the client has no keys")
	}
	uri := c.JwksUri.String
	now := s.now()
	s.keys.mu.Lock()
	kept, ok := s.keys.sets[uri]
	s.keys.mu.Unlock()
	has := func(keys []jose.JSONWebKey) bool {
		return kid == "" || slices.ContainsFunc(keys, func(k jose.JSONWebKey) bool { return k.KeyID == kid })
	}
	if ok && now.Sub(kept.read) < keysTTL && (has(kept.keys) || now.Sub(kept.read) < keysRetry) {
		return kept.keys, nil
	}
	var raw json.RawMessage
	if err := s.fetchJSON(ctx, uri, &raw); err != nil {
		if ok {
			return kept.keys, nil // keep what was read while the site is away
		}
		return nil, err
	}
	keys, err := publicKeys(raw)
	if err != nil {
		return nil, err
	}
	s.keys.mu.Lock()
	s.keys.sets[uri] = cachedKeys{keys: keys, read: now}
	s.keys.mu.Unlock()
	return keys, nil
}

// assertionIssuer is who an assertion says it is from, read without
// checking it, to find the client when client_id is left out.
func assertionIssuer(assertion string) string {
	tok, err := jwt.ParseSigned(assertion, SigningAlgorithms)
	if err != nil {
		return ""
	}
	var claims jwt.Claims
	if tok.UnsafeClaimsWithoutVerification(&claims) != nil {
		return ""
	}
	return claims.Issuer
}

// verifyAssertion checks a client assertion: signed by one of the client's
// keys, naming the client and one of audiences, unexpired, and not seen
// before (its jti is taken now).
func (s *Service) verifyAssertion(ctx context.Context, c db.OauthClient, assertion string, audiences []string) error {
	invalid := func(why string) error {
		return oauthError(401, "invalid_client", "client assertion: "+why)
	}
	tok, err := jwt.ParseSigned(assertion, SigningAlgorithms)
	if err != nil || len(tok.Headers) != 1 {
		return invalid("not a signed JWT")
	}
	kid := tok.Headers[0].KeyID
	keys, err := s.clientKeys(ctx, c, kid)
	if err != nil {
		return invalid("the client's keys cannot be read")
	}
	var claims jwt.Claims
	verified := false
	for _, k := range keys {
		if kid != "" && k.KeyID != kid {
			continue
		}
		if tok.Claims(k.Key, &claims) == nil {
			verified = true
			break
		}
	}
	if !verified {
		return invalid("no key of the client verifies it")
	}
	now := s.now()
	err = claims.ValidateWithLeeway(jwt.Expected{
		Issuer: c.MetadataUrl, Subject: c.MetadataUrl, AnyAudience: audiences, Time: now,
	}, assertionLeeway)
	switch {
	case err != nil:
		return invalid(err.Error())
	case claims.Expiry == nil:
		return invalid("it has no exp")
	case claims.Expiry.Time().Sub(now) > maxAssertionLife:
		return invalid("it lives longer than a day")
	case claims.ID == "" || len(claims.ID) > 255:
		return invalid("it has no jti")
	}
	if err := s.q.PruneClientAssertions(ctx, now); err != nil {
		return err
	}
	n, err := s.q.UseClientAssertion(ctx, db.UseClientAssertionParams{
		ClientID: c.ID, Jti: claims.ID, ExpiresAt: claims.Expiry.Time().Add(assertionLeeway),
	})
	if err != nil {
		return err
	}
	if n == 0 {
		return invalid("it was used before")
	}
	return nil
}

// ClientAuth is how a client proves itself at the token and revocation
// endpoints: its id, and for private_key_jwt its assertion.
type ClientAuth struct {
	ClientID      string
	AssertionType string
	Assertion     string
}

// authenticateClient finds the client a request names and checks it proves
// itself as its document says.
func (s *Service) authenticateClient(ctx context.Context, a ClientAuth, audiences []string) (db.OauthClient, error) {
	clientID := a.ClientID
	if clientID == "" && a.Assertion != "" {
		clientID = assertionIssuer(a.Assertion)
	}
	c, err := s.oauthClient(ctx, clientID)
	if err != nil {
		return c, err
	}
	switch {
	case c.AuthMethod == authPrivateKeyJWT && (a.Assertion == "" || a.AssertionType != AssertionType):
		return c, oauthError(401, "invalid_client", "this client authenticates with private_key_jwt")
	case c.AuthMethod == authPrivateKeyJWT:
		return c, s.verifyAssertion(ctx, c, a.Assertion, audiences)
	case a.Assertion != "":
		return c, oauthError(401, "invalid_client", "this client is public: send no client assertion")
	}
	return c, nil
}
