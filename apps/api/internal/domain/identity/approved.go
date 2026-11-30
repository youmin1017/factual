package identity

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"unicode"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"factual/apps/api/internal/domain/identity/internal/db"
	"factual/apps/api/internal/shared/roles"
)

// Pre-approved emails (ADR-133). Besides join links, who manages users
// keeps a list of emails; someone signing in with a provider whose emails
// are trusted (oidc_providers.trust_email, off by default), whose email the
// provider verified and that is on the list, gets an account at once,
// linked to that identity, and the entry is used up. Only registration
// looks at the email: afterwards the identity logs in by (provider,
// subject), and an email never links an identity to an existing user.

var errNotApproved = errors.New("the email is not approved")

// validEmail is a loose check: something@something, no spaces.
func validEmail(email string) bool {
	at := strings.LastIndexByte(email, '@')
	return at > 0 && at < len(email)-1 && len(email) <= 254 &&
		!strings.ContainsFunc(email, unicode.IsSpace)
}

// registerApproved makes a user of an identity nobody linked when its
// verified email is approved; ok is false when it is not.
func (s *Service) registerApproved(ctx context.Context, id Identity) (uuid.UUID, bool, error) {
	email := strings.ToLower(strings.TrimSpace(id.Email))
	if !id.EmailVerified || !validEmail(email) {
		return uuid.Nil, false, nil
	}
	p, err := s.q.GetOIDCProvider(ctx, id.ProviderID)
	if err != nil {
		return uuid.Nil, false, err
	}
	if !p.TrustEmail {
		return uuid.Nil, false, nil
	}
	local := email[:strings.LastIndexByte(email, '@')]
	username, err := s.freeUsername(ctx, local)
	if err != nil {
		return uuid.Nil, false, err
	}
	var userID uuid.UUID
	err = s.inTx(ctx, func(q *db.Queries) error {
		uid, err := q.CreateUser(ctx, db.CreateUserParams{
			Username: username, DisplayName: truncate(local, maxNameLen), Role: string(roles.Member),
		})
		if err != nil {
			return err
		}
		_, err = q.TakeApprovedEmail(ctx, db.TakeApprovedEmailParams{
			Email: email, Now: s.now().UTC(), UsedBy: pgtype.UUID{Bytes: uid, Valid: true},
		})
		if isNoRows(err) {
			return errNotApproved
		}
		if err != nil {
			return err
		}
		if err := q.CreateIdentity(ctx, db.CreateIdentityParams{
			UserID: uid, ProviderID: id.ProviderID, Subject: id.Subject, Email: truncate(id.Email, 255),
		}); err != nil {
			return err
		}
		userID = uid
		return nil
	})
	if errors.Is(err, errNotApproved) {
		return uuid.Nil, false, nil
	}
	if err != nil {
		return uuid.Nil, false, err
	}
	slog.Info("registered by approved email", "user", userID, "provider", id.ProviderCode)
	return userID, true, nil
}

// freeUsername is base without spaces, or base with the first number that
// no user has.
func (s *Service) freeUsername(ctx context.Context, base string) (string, error) {
	base = truncate(strings.Join(strings.Fields(base), ""), maxNameLen-4)
	if base == "" {
		base = "user"
	}
	for i := 1; i < 1000; i++ {
		name := base
		if i > 1 {
			name = fmt.Sprintf("%s%d", base, i)
		}
		_, err := s.q.GetUserByUsername(ctx, name)
		if isNoRows(err) {
			return name, nil
		}
		if err != nil {
			return "", err
		}
	}
	return "", errors.New("no free username")
}
