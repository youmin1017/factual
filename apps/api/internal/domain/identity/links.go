package identity

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"unicode"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"

	"factual/apps/api/internal/api"
	"factual/apps/api/internal/domain/identity/internal/db"
	"factual/apps/api/internal/secretbox"
	"factual/apps/api/internal/shared/apperr"
	"factual/apps/api/internal/shared/linktoken"
	"factual/apps/api/internal/shared/reqctx"
	"factual/apps/api/internal/shared/roles"
)

// The users page and one-time links (ADR-131, ADR-132). Members may make
// join links too when the instance lets them (members_can_invite, set here
// by the admin with :set invite); they see only their own. The admin changes
// users' roles and whether they may log in, and makes links to join or to
// reset a password, all in one batch (:w, ADR-116). A link is a random token
// looked up by its SHA-256, as sessions are; it is used once, for linktoken.TTL.
// The token is also kept sealed with the encryption key, so the page can copy
// the link again while it can be used (ADR-135). Claim links, which make a
// placeholder a user, are made on the 分帳 page (ledger, ADR-138). Following
// one needs no session: /join/<token> registers (as the placeholder, for a
// claim link) and /reset/<token> sets a password, both logging in.

const (
	purposeJoin  = "join"
	purposeClaim = "claim"
	purposeReset = "reset"
)

// box seals link tokens; nil without OIDC (tests), which keeps none.
func (s *Service) box() *secretbox.Box {
	if s.oidc == nil {
		return nil
	}
	return s.oidc.box
}

// linkInvalid is the one answer for a link that does not exist, was used or
// revoked, or expired, so tokens cannot be told apart.
func linkInvalid() error {
	return apperr.New(http.StatusNotFound, "link_invalid", "the link is invalid, used or expired")
}

func (h *Handlers) ListUsers(ctx context.Context, _ api.ListUsersRequestObject) (api.ListUsersResponseObject, error) {
	caller := reqctx.Caller(ctx)
	manage := caller.Can(roles.ManageUsers)
	users, err := h.s.q.ListRegisteredUsers(ctx)
	if err != nil {
		return nil, err
	}
	// Who may only invite sees themselves and the join links they made.
	params := db.ListOpenLinksParams{Now: h.s.now().UTC(), Purposes: []string{purposeJoin, purposeReset}}
	if !manage {
		params.Purposes = []string{purposeJoin}
		params.CreatedBy = pgtype.UUID{Bytes: caller.UserID, Valid: true}
	}
	links, err := h.s.q.ListOpenLinks(ctx, params)
	if err != nil {
		return nil, err
	}
	settings, err := h.s.q.GetInstanceSettings(ctx)
	if err != nil {
		return nil, err
	}
	out := api.ListUsers200JSONResponse{
		Users: make([]api.UserSummary, 0, len(users)), Links: make([]api.OpenLink, 0, len(links)),
		Settings: api.InstanceSettings{MembersCanInvite: settings}, Emails: []api.ApprovedEmail{},
	}
	if manage {
		emails, err := h.s.q.ListApprovedEmails(ctx)
		if err != nil {
			return nil, err
		}
		for _, e := range emails {
			out.Emails = append(out.Emails, api.ApprovedEmail{
				Id: e.ID, Email: e.Email, Note: e.Note, CreatedBy: e.CreatedBy, CreatedAt: e.CreatedAt,
			})
		}
	}
	for _, u := range users {
		if !manage && u.ID != caller.UserID {
			continue
		}
		item := api.UserSummary{
			Id: u.ID, Username: u.Username, DisplayName: u.DisplayName, Role: api.InstanceRole(u.Role),
			Active: u.Active, HasPassword: u.HasPassword, Identities: u.Identities, CreatedAt: u.CreatedAt,
		}
		if u.LastLoginAt.Valid {
			item.LastLoginAt = &u.LastLoginAt.Time
		}
		out.Users = append(out.Users, item)
	}
	for _, l := range links {
		item := api.OpenLink{
			Id: l.ID, Purpose: api.LinkPurpose(l.Purpose), Note: l.Note, CreatedBy: l.CreatedBy,
			CreatedAt: l.CreatedAt, ExpiresAt: l.ExpiresAt, Token: linktoken.Open(h.s.box(), l.TokenSealed),
		}
		if l.UserID.Valid {
			id := uuid.UUID(l.UserID.Bytes)
			item.UserId = &id
		}
		out.Links = append(out.Links, item)
	}
	return out, nil
}

func (h *Handlers) SaveUsers(ctx context.Context, req api.SaveUsersRequestObject) (api.SaveUsersResponseObject, error) {
	caller := reqctx.Caller(ctx).UserID
	manage := reqctx.Caller(ctx).Can(roles.ManageUsers)
	b := req.Body
	if b.Settings != nil && !manage {
		return nil, apperr.New(http.StatusForbidden, "forbidden", "only who manages users changes the settings")
	}
	rows, err := h.s.q.ListRegisteredUsers(ctx)
	if err != nil {
		return nil, err
	}
	users := make(map[uuid.UUID]db.ListRegisteredUsersRow, len(rows))
	for _, u := range rows {
		users[u.ID] = u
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

	// Users: the roles and access they will have after the batch.
	after := make(map[uuid.UUID]db.ListRegisteredUsersRow, len(rows))
	for id, u := range users {
		after[id] = u
	}
	var changes []api.UserChange
	for _, c := range b.Users {
		if !once(c.Id) {
			continue
		}
		cur, ok := users[c.Id]
		switch {
		case !manage:
			add(c.Id, "", "forbidden", "only who manages users changes them")
			continue
		case !ok:
			add(c.Id, "", "not_found", "user not found")
			continue
		case !roles.Valid(roles.Role(c.Role)):
			add(c.Id, "role", "invalid_role", "the role is admin or member")
			continue
		case c.Id == caller && string(c.Role) != cur.Role:
			add(c.Id, "role", "own_role", "you cannot change your own role")
			continue
		case c.Id == caller && !c.Active:
			add(c.Id, "active", "own_access", "you cannot disable yourself")
			continue
		}
		cur.Role, cur.Active = string(c.Role), c.Active
		after[c.Id] = cur
		changes = append(changes, c)
	}
	admins := 0
	for _, u := range after {
		if u.Active && u.Role == string(roles.Admin) {
			admins++
		}
	}
	if admins == 0 {
		for _, c := range changes {
			if users[c.Id].Role == string(roles.Admin) && users[c.Id].Active {
				add(c.Id, "role", "last_admin", "an enabled admin must remain")
			}
		}
	}

	// New links: a join link for anyone, a reset link for a user with a login.
	for _, l := range b.Links {
		if !once(l.Id) {
			continue
		}
		switch {
		case l.Purpose == api.LinkPurposeReset && !manage:
			add(l.Id, "", "forbidden", "only who manages users makes reset links")
		case l.Purpose != api.LinkPurposeJoin && l.Purpose != api.LinkPurposeReset:
			add(l.Id, "", "invalid_purpose", "a link is to join or to reset a password")
		case l.Purpose == api.LinkPurposeJoin && l.UserId != nil:
			add(l.Id, "", "invalid_purpose", "a join link names no user")
		case l.Purpose == api.LinkPurposeReset && (l.UserId == nil || !known(users, *l.UserId)):
			add(l.Id, "", "not_found", "user not found")
		case len([]rune(strings.TrimSpace(l.Note))) > 255:
			add(l.Id, "note", "invalid_note", "a note is at most 255 characters")
		}
	}
	for _, id := range b.Revoke {
		once(id)
	}
	// Approved emails (ADR-133): an address each, not one approved already.
	if (len(b.Emails) > 0 || len(b.RemoveEmails) > 0) && !manage {
		return nil, apperr.New(http.StatusForbidden, "forbidden", "only who manages users approves emails")
	}
	open, err := h.s.q.ListApprovedEmails(ctx)
	if err != nil {
		return nil, err
	}
	approved := map[string]bool{}
	for _, e := range open {
		approved[strings.ToLower(e.Email)] = true
	}
	for _, id := range b.RemoveEmails {
		once(id)
		for _, e := range open {
			if e.ID == id {
				delete(approved, strings.ToLower(e.Email))
			}
		}
	}
	for _, e := range b.Emails {
		if !once(e.Id) {
			continue
		}
		email := strings.ToLower(strings.TrimSpace(e.Email))
		switch {
		case !validEmail(email):
			add(e.Id, "name", "invalid_email", "not an email address")
		case approved[email]:
			add(e.Id, "name", "email_approved", "this email is approved already")
		case len([]rune(strings.TrimSpace(e.Note))) > 255:
			add(e.Id, "note", "invalid_note", "a note is at most 255 characters")
		}
		approved[email] = true
	}
	if len(probs) > 0 {
		return api.SaveUsers422JSONResponse{Errors: probs}, nil
	}

	now := h.s.now().UTC()
	out := api.SaveUsers200JSONResponse{Created: []api.CreatedLink{}}
	err = h.s.inTx(ctx, func(q *db.Queries) error {
		for _, c := range changes {
			cur := users[c.Id]
			if cur.Role == string(c.Role) && cur.Active == c.Active {
				continue
			}
			if err := q.SetUserAccess(ctx, db.SetUserAccessParams{ID: c.Id, Role: string(c.Role), Active: c.Active}); err != nil {
				return err
			}
			if !c.Active {
				if err := q.DeleteUserSessions(ctx, c.Id); err != nil {
					return err
				}
			}
			out.Updated++
		}
		for _, l := range b.Links {
			token, hash := linktoken.New()
			var user pgtype.UUID
			if l.UserId != nil {
				user = pgtype.UUID{Bytes: *l.UserId, Valid: true}
			}
			if err := q.CreateLink(ctx, db.CreateLinkParams{
				ID: l.Id, TokenHash: hash, TokenSealed: linktoken.Seal(h.s.box(), token), Purpose: string(l.Purpose), UserID: user,
				Note: strings.TrimSpace(l.Note), CreatedBy: caller, ExpiresAt: now.Add(linktoken.TTL), CreatedAt: now,
			}); err != nil {
				return err
			}
			out.Created = append(out.Created, api.CreatedLink{Id: l.Id, Token: token})
		}
		if b.Settings != nil {
			if err := q.SetMembersCanInvite(ctx, b.Settings.MembersCanInvite); err != nil {
				return err
			}
		}
		for _, id := range b.RemoveEmails {
			n, err := q.DeleteApprovedEmail(ctx, id)
			if err != nil {
				return err
			}
			out.Removed += int(n)
		}
		for _, e := range b.Emails {
			if err := q.CreateApprovedEmail(ctx, db.CreateApprovedEmailParams{
				ID: e.Id, Email: strings.ToLower(strings.TrimSpace(e.Email)), Note: strings.TrimSpace(e.Note), CreatedBy: caller,
			}); err != nil {
				return err
			}
			out.Approved++
		}
		// Who may only invite revokes only their own links.
		var mine pgtype.UUID
		if !manage {
			mine = pgtype.UUID{Bytes: caller, Valid: true}
		}
		for _, id := range b.Revoke {
			n, err := q.RevokeLink(ctx, db.RevokeLinkParams{ID: id, Now: now, CreatedBy: mine})
			if err != nil {
				return err
			}
			out.Revoked += int(n)
		}
		return nil
	})
	var pe *pgconn.PgError
	if errors.As(err, &pe) && pe.Code == pgUniqueViolation {
		return nil, apperr.New(http.StatusConflict, "duplicate", "a link with this id exists")
	}
	if err != nil {
		return nil, err
	}
	return out, nil
}

func known(users map[uuid.UUID]db.ListRegisteredUsersRow, id uuid.UUID) bool {
	_, ok := users[id]
	return ok
}

// openLink finds a link that can still be used.
func (s *Service) openLink(ctx context.Context, token string) (db.GetOpenLinkRow, error) {
	if token == "" || len(token) > 128 {
		return db.GetOpenLinkRow{}, linkInvalid()
	}
	l, err := s.q.GetOpenLink(ctx, db.GetOpenLinkParams{TokenHash: linktoken.Hash(token), Now: s.now().UTC()})
	if isNoRows(err) {
		return l, linkInvalid()
	}
	return l, err
}

func (h *Handlers) GetLink(ctx context.Context, req api.GetLinkRequestObject) (api.GetLinkResponseObject, error) {
	l, err := h.s.openLink(ctx, req.Token)
	if err != nil {
		return nil, err
	}
	out := api.GetLink200JSONResponse{
		Purpose: api.LinkInfoPurpose(l.Purpose), ExpiresAt: l.ExpiresAt, Username: l.Username, InvitedBy: l.InvitedBy,
	}
	if l.Purpose == purposeClaim {
		out.DisplayName = l.DisplayName
	}
	return out, nil
}

func (h *Handlers) JoinWithLink(ctx context.Context, req api.JoinWithLinkRequestObject) (api.JoinWithLinkResponseObject, error) {
	b := req.Body
	l, err := h.s.openLink(ctx, b.Token)
	if err != nil {
		return nil, err
	}
	if !joinable(l) {
		return nil, linkInvalid()
	}
	claim := l.Purpose == purposeClaim
	username, displayName := strings.TrimSpace(b.Username), strings.TrimSpace(b.DisplayName)
	if !validName(username, unicode.IsSpace) {
		return nil, apperr.BadRequest("invalid_username", "the username is 1 to 64 characters without spaces")
	}
	if !validName(displayName, nil) {
		return nil, apperr.BadRequest("invalid_display_name", "the display name is 1 to 64 characters")
	}
	hash, err := HashPassword(b.Password)
	if err != nil {
		return nil, err
	}
	var userID uuid.UUID
	err = h.s.inTx(ctx, func(q *db.Queries) error {
		id, err := newUser(ctx, q, l, username, displayName, pgtype.Text{String: hash, Valid: true})
		if err != nil {
			return err
		}
		n, err := q.UseLink(ctx, db.UseLinkParams{ID: l.ID, Now: h.s.now().UTC(), UsedBy: pgtype.UUID{Bytes: id, Valid: true}})
		if err != nil {
			return err
		}
		if n == 0 {
			return errLinkTaken
		}
		userID = id
		return nil
	})
	var pe *pgconn.PgError
	switch {
	case errors.Is(err, errLinkTaken):
		return nil, linkInvalid()
	case errors.As(err, &pe) && pe.Code == pgUniqueViolation && pe.ConstraintName == usernameKey:
		return nil, apperr.New(http.StatusConflict, "username_taken", "another user has this username")
	case err != nil:
		return nil, err
	}
	client := reqctx.ClientFrom(ctx)
	slog.Info("joined", "user", userID, "link", l.ID, "claim", claim, "ip", client.IP)
	return loginAfterLink(h, ctx, userID, client, func(u api.CurrentUser, cookie string) api.JoinWithLinkResponseObject {
		return api.JoinWithLink200JSONResponse{Body: u, Headers: api.JoinWithLink200ResponseHeaders{SetCookie: &cookie}}
	})
}

func (h *Handlers) ResetPasswordWithLink(ctx context.Context, req api.ResetPasswordWithLinkRequestObject) (api.ResetPasswordWithLinkResponseObject, error) {
	b := req.Body
	l, err := h.s.openLink(ctx, b.Token)
	if err != nil {
		return nil, err
	}
	if l.Purpose != purposeReset || !l.UserID.Valid {
		return nil, linkInvalid()
	}
	userID := uuid.UUID(l.UserID.Bytes)
	u, err := h.s.q.GetUserByID(ctx, userID)
	if err != nil {
		return nil, err
	}
	if u.Disabled {
		return nil, apperr.New(http.StatusForbidden, "account_disabled", "account is disabled")
	}
	hash, err := HashPassword(b.Password)
	if err != nil {
		return nil, err
	}
	err = h.s.inTx(ctx, func(q *db.Queries) error {
		n, err := q.UseLink(ctx, db.UseLinkParams{ID: l.ID, Now: h.s.now().UTC(), UsedBy: pgtype.UUID{Bytes: userID, Valid: true}})
		if err != nil {
			return err
		}
		if n == 0 {
			return errLinkTaken
		}
		if err := q.UpdateUserPassword(ctx, db.UpdateUserPasswordParams{PasswordHash: hash, ID: userID}); err != nil {
			return err
		}
		// Whoever knew the old password is logged out everywhere.
		return q.DeleteUserSessions(ctx, userID)
	})
	if errors.Is(err, errLinkTaken) {
		return nil, linkInvalid()
	}
	if err != nil {
		return nil, err
	}
	client := reqctx.ClientFrom(ctx)
	slog.Info("password reset", "user", userID, "link", l.ID, "ip", client.IP)
	return loginAfterLink(h, ctx, userID, client, func(u api.CurrentUser, cookie string) api.ResetPasswordWithLinkResponseObject {
		return api.ResetPasswordWithLink200JSONResponse{Body: u, Headers: api.ResetPasswordWithLink200ResponseHeaders{SetCookie: &cookie}}
	})
}

var errLinkTaken = errors.New("link used or revoked meanwhile")

// joinable reports whether a link registers someone: a join link, or a
// claim link naming its placeholder.
func joinable(l db.GetOpenLinkRow) bool {
	return l.Purpose == purposeJoin || (l.Purpose == purposeClaim && l.UserID.Valid)
}

// checkJoin is the link a join flow registers through, or the error code
// that sends the browser back to the join page: before leaving for the
// provider and again on return.
func (s *Service) checkJoin(ctx context.Context, j JoinFlow) (db.GetOpenLinkRow, string) {
	l, err := s.openLink(ctx, j.Token)
	switch {
	case err != nil || !joinable(l):
		return l, "link_invalid"
	case !validName(j.Username, unicode.IsSpace):
		return l, "invalid_username"
	case !validName(j.DisplayName, nil):
		return l, "invalid_display_name"
	}
	_, err = s.q.GetUserByUsername(ctx, j.Username)
	if err == nil {
		return l, "username_taken"
	}
	if !isNoRows(err) {
		slog.Error("join: look up username", "err", err)
		return l, "oidc_failed"
	}
	return l, ""
}

// finishJoin registers through a link with the identity a join flow
// verified: the user made (or the placeholder claimed) without a password,
// the identity linked to them, the link used, and a session started.
func (h *Handlers) finishJoin(ctx context.Context, id Identity, page string, clearFlow *http.Cookie) (api.OidcCallbackResponseObject, error) {
	if id.Join == nil {
		return withError(page, "oidc_flow_invalid", clearFlow), nil
	}
	j := *id.Join
	l, code := h.s.checkJoin(ctx, j)
	if code != "" {
		return withError(page, code, clearFlow), nil
	}
	var userID uuid.UUID
	err := h.s.inTx(ctx, func(q *db.Queries) error {
		uid, err := newUser(ctx, q, l, j.Username, j.DisplayName, pgtype.Text{})
		if err != nil {
			return err
		}
		if err := q.CreateIdentity(ctx, db.CreateIdentityParams{
			UserID: uid, ProviderID: id.ProviderID, Subject: id.Subject, Email: truncate(id.Email, 255),
		}); err != nil {
			return err
		}
		n, err := q.UseLink(ctx, db.UseLinkParams{ID: l.ID, Now: h.s.now().UTC(), UsedBy: pgtype.UUID{Bytes: uid, Valid: true}})
		if err != nil {
			return err
		}
		if n == 0 {
			return errLinkTaken
		}
		userID = uid
		return nil
	})
	var pe *pgconn.PgError
	switch {
	case errors.Is(err, errLinkTaken):
		return withError(page, "link_invalid", clearFlow), nil
	case errors.As(err, &pe) && pe.Code == pgUniqueViolation && pe.ConstraintName == usernameKey:
		return withError(page, "username_taken", clearFlow), nil
	case errors.As(err, &pe) && pe.Code == pgUniqueViolation:
		// The identity is another user's already.
		return withError(page, "oidc_identity_taken", clearFlow), nil
	case err != nil:
		slog.Error("join with identity", "err", err)
		return withError(page, "oidc_failed", clearFlow), nil
	}
	client := reqctx.ClientFrom(ctx)
	token, err := h.s.StartSession(ctx, userID, client)
	if err != nil {
		return nil, err
	}
	slog.Info("joined", "user", userID, "link", l.ID, "claim", l.Purpose == purposeClaim, "method", "oidc:"+id.ProviderCode, "ip", client.IP)
	return redirectResponse{location: "/", cookies: []*http.Cookie{h.s.Cookie(token), clearFlow}}, nil
}

// newUser is the user a join or claim link makes: a new row for a join
// link; for a claim link the placeholder it names (ADR-016), which keeps
// its id and so its shared expenses, friendships and groups. Its friend and
// group accounts open with the first budget it makes (ADR-105).
func newUser(ctx context.Context, q *db.Queries, l db.GetOpenLinkRow, username, displayName string, password pgtype.Text) (uuid.UUID, error) {
	if l.Purpose != purposeClaim {
		return q.CreateUser(ctx, db.CreateUserParams{
			Username: username, DisplayName: displayName, PasswordHash: password, Role: string(roles.Member),
		})
	}
	id := uuid.UUID(l.UserID.Bytes)
	n, err := q.ClaimPlaceholder(ctx, db.ClaimPlaceholderParams{
		ID: id, Username: pgtype.Text{String: username, Valid: true}, DisplayName: displayName, PasswordHash: password,
	})
	if err != nil {
		return uuid.Nil, err
	}
	if n == 0 {
		return uuid.Nil, errLinkTaken
	}
	return id, nil
}

// loginAfterLink starts a session for the user a link just served and
// answers with them and the session cookie.
func loginAfterLink[R any](h *Handlers, ctx context.Context, userID uuid.UUID, client reqctx.Client, answer func(api.CurrentUser, string) R) (R, error) {
	var zero R
	token, err := h.s.StartSession(ctx, userID, client)
	if err != nil {
		return zero, err
	}
	row, err := h.s.q.GetUserByID(ctx, userID)
	if err != nil {
		return zero, err
	}
	return answer(currentUser(User(row)), h.s.Cookie(token).String()), nil
}
