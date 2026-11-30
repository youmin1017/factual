// Package linktoken makes and keeps the tokens of one-time links (ADR-132,
// ADR-135). Links are made in two domains: the users page (identity: join
// and reset links) and the 分帳 page (ledger: links that claim a
// placeholder). Both store a token the same way: its SHA-256 to look it up,
// as sessions are, and the token sealed with the encryption key so that an
// open link can be copied again.
package linktoken

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"log/slog"
	"time"

	"factual/apps/api/internal/secretbox"
)

// TTL is how long a one-time link can be used.
const TTL = 7 * 24 * time.Hour

// aad binds a sealed token to its use.
const aad = "link-token"

// New returns a random token and its hash.
func New() (token string, hash []byte) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		panic(err) // crypto/rand never fails on supported platforms
	}
	token = base64.RawURLEncoding.EncodeToString(raw)
	return token, Hash(token)
}

// Hash is what a link is looked up by.
func Hash(token string) []byte {
	h := sha256.Sum256([]byte(token))
	return h[:]
}

// Seal keeps a token for copying again; "" without an encryption key.
func Seal(box *secretbox.Box, token string) string {
	if !box.HasKey() {
		return ""
	}
	sealed, err := box.Seal([]byte(token), aad)
	if err != nil {
		slog.Warn("seal link token", "err", err)
		return ""
	}
	return sealed
}

// Open is a kept token; nil when there is none or it cannot be opened.
func Open(box *secretbox.Box, sealed string) *string {
	if sealed == "" || !box.HasKey() {
		return nil
	}
	raw, err := box.Open(sealed, aad)
	if err != nil {
		return nil
	}
	token := string(raw)
	return &token
}
