package identity

// Personal access tokens (ADR-184): a user's named bearer tokens for the
// Claude connector at /api/mcp. Like sessions, only a token's SHA-256 is
// kept; the token itself is returned once, when it is made. A token stands
// for its user as a session does, but only at /api/mcp (the server checks
// it there and nowhere else), and only while the user may log in.

import (
	"context"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"factual/apps/api/internal/api"
	"factual/apps/api/internal/domain/identity/internal/db"
	"factual/apps/api/internal/shared/reqctx"
	"factual/apps/api/internal/shared/roles"
)

// TokenPrefix starts every access token, so one pasted somewhere is
// recognized for what it is.
const TokenPrefix = "fct_"

// ErrNoToken is returned for an unknown token or one whose user may not log in.
var ErrNoToken = errors.New("no valid access token")

const maxTokenName = 200

// AuthenticateToken resolves a bearer token to its user, recording when it
// was last used (at most once a minute).
func (s *Service) AuthenticateToken(ctx context.Context, token string) (reqctx.Principal, error) {
	if !strings.HasPrefix(token, TokenPrefix) {
		return reqctx.Principal{}, ErrNoToken
	}
	row, err := s.q.GetAccessTokenByHash(ctx, hashToken(token))
	if isNoRows(err) {
		return reqctx.Principal{}, ErrNoToken
	}
	if err != nil {
		return reqctx.Principal{}, err
	}
	// A disabled user's tokens stop working with their sessions; a
	// placeholder never has any (it cannot log in to make one).
	if row.Disabled || row.Username == "" {
		return reqctx.Principal{}, ErrNoToken
	}
	now := s.now().UTC()
	if !row.LastUsedAt.Valid || now.Sub(row.LastUsedAt.Time) > touchInterval {
		err := s.q.TouchAccessToken(ctx, db.TouchAccessTokenParams{
			ID: row.ID, LastUsedAt: pgtype.Timestamptz{Time: now, Valid: true},
		})
		if err != nil {
			return reqctx.Principal{}, err
		}
	}
	return reqctx.Principal{
		UserID: row.UserID, Username: row.Username, DisplayName: row.DisplayName, Role: roles.Role(row.Role),
		Settings: roles.Settings{MembersCanInvite: row.MembersCanInvite},
	}, nil
}

func (h *Handlers) ListMyTokens(ctx context.Context, _ api.ListMyTokensRequestObject) (api.ListMyTokensResponseObject, error) {
	tokens, err := h.s.listTokens(ctx, h.s.q, reqctx.Caller(ctx).UserID)
	if err != nil {
		return nil, err
	}
	return api.ListMyTokens200JSONResponse(tokens), nil
}

func (s *Service) listTokens(ctx context.Context, q *db.Queries, userID uuid.UUID) ([]api.AccessToken, error) {
	rows, err := q.ListAccessTokens(ctx, userID)
	if err != nil {
		return nil, err
	}
	out := make([]api.AccessToken, 0, len(rows))
	for _, r := range rows {
		t := api.AccessToken{Id: r.ID, Name: r.Name, CreatedAt: r.CreatedAt}
		if r.LastUsedAt.Valid {
			t.LastUsedAt = &r.LastUsedAt.Time
		}
		out = append(out, t)
	}
	return out, nil
}

// SaveMyTokens makes, renames and revokes the caller's tokens (:w on the
// users page), all or nothing, with problems per token (ADR-044).
func (h *Handlers) SaveMyTokens(ctx context.Context, req api.SaveMyTokensRequestObject) (api.SaveMyTokensResponseObject, error) {
	me := reqctx.Caller(ctx).UserID
	b := req.Body
	saved, err := h.s.q.ListAccessTokens(ctx, me)
	if err != nil {
		return nil, err
	}
	mine := make(map[uuid.UUID]bool, len(saved))
	for _, t := range saved {
		mine[t.ID] = true
	}

	var probs []api.BatchProblem
	add := func(id uuid.UUID, field, code, message string) {
		probs = append(probs, api.BatchProblem{Id: id, Field: field, Code: code, Message: message})
	}
	seen := map[uuid.UUID]bool{}
	once := func(id uuid.UUID) bool {
		if seen[id] {
			add(id, "", "duplicate_id", "it appears twice in the batch")
			return false
		}
		seen[id] = true
		return true
	}
	for _, id := range b.Deletes {
		if once(id) && !mine[id] {
			add(id, "", "not_found", "no such token")
		}
	}
	type plan struct {
		id   uuid.UUID
		name string
		made bool
	}
	var plans []plan
	for _, u := range b.Upserts {
		if !once(u.Id) {
			continue
		}
		name := strings.TrimSpace(u.Name)
		switch {
		case name == "":
			add(u.Id, "name", "name_required", "a token needs a name")
			continue
		case utf8.RuneCountInString(name) > maxTokenName:
			add(u.Id, "name", "name_too_long", "the name is too long")
			continue
		}
		if !mine[u.Id] {
			// Someone else's token is not found either.
			taken, err := h.s.q.AccessTokenIDExists(ctx, u.Id)
			if err != nil {
				return nil, err
			}
			if taken {
				add(u.Id, "", "not_found", "no such token")
				continue
			}
		}
		plans = append(plans, plan{id: u.Id, name: name, made: !mine[u.Id]})
	}
	if len(probs) > 0 {
		return api.SaveMyTokens422JSONResponse{Errors: probs}, nil
	}

	created := []api.NewAccessToken{}
	var tokens []api.AccessToken
	err = h.s.inTx(ctx, func(q *db.Queries) error {
		for _, id := range b.Deletes {
			if _, err := q.DeleteAccessToken(ctx, db.DeleteAccessTokenParams{ID: id, UserID: me}); err != nil {
				return err
			}
		}
		now := h.s.now().UTC()
		for i, p := range plans {
			if !p.made {
				if _, err := q.RenameAccessToken(ctx, db.RenameAccessTokenParams{ID: p.id, UserID: me, Name: p.name}); err != nil {
					return err
				}
				continue
			}
			token := TokenPrefix + randomToken()
			// Made in the order sent, so the list keeps that order.
			err := q.CreateAccessToken(ctx, db.CreateAccessTokenParams{
				ID: p.id, UserID: me, Name: p.name, TokenHash: hashToken(token),
				CreatedAt: now.Add(time.Duration(i) * time.Microsecond),
			})
			if err != nil {
				return err
			}
			created = append(created, api.NewAccessToken{Id: p.id, Token: token})
		}
		var err error
		tokens, err = h.s.listTokens(ctx, q, me)
		return err
	})
	if err != nil {
		return nil, err
	}
	return api.SaveMyTokens200JSONResponse{Tokens: tokens, Created: created}, nil
}
