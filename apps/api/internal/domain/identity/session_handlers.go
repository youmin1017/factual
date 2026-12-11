package identity

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"factual/apps/api/internal/api"
	"factual/apps/api/internal/domain/identity/internal/db"
	"factual/apps/api/internal/shared/apperr"
	"factual/apps/api/internal/shared/reqctx"
	"factual/apps/api/internal/shared/roles"
)

func (h *Handlers) Login(ctx context.Context, req api.LoginRequestObject) (api.LoginResponseObject, error) {
	if h.s == nil {
		return nil, errors.New("identity service not configured")
	}
	client := reqctx.ClientFrom(ctx)
	token, u, err := h.s.Login(ctx, req.Body.Username, req.Body.Password, client)
	if err != nil {
		slog.Info("login failed", "username", req.Body.Username, "ip", client.IP, "reason", err.Error())
		return nil, loginError(err)
	}
	slog.Info("login", "user", u.ID, "method", "password", "ip", client.IP)
	cookie := h.s.Cookie(token).String()
	return api.Login200JSONResponse{
		Body:    currentUser(u),
		Headers: api.Login200ResponseHeaders{SetCookie: &cookie},
	}, nil
}

// loginError maps login errors to API errors.
func loginError(err error) error {
	switch {
	case errors.Is(err, ErrInvalidCredentials):
		return apperr.New(http.StatusUnauthorized, "invalid_credentials", "invalid username or password")
	case errors.Is(err, ErrAccountDisabled):
		return apperr.New(http.StatusForbidden, "account_disabled", "account is disabled")
	case errors.Is(err, ErrPasswordLoginDisabled):
		return apperr.New(http.StatusForbidden, "password_login_disabled", "password login is disabled")
	}
	return err
}

func (h *Handlers) Logout(ctx context.Context, _ api.LogoutRequestObject) (api.LogoutResponseObject, error) {
	if h.s == nil {
		return api.Logout204Response{}, nil
	}
	if err := h.s.Logout(ctx, reqctx.TokenFrom(ctx)); err != nil {
		return nil, err
	}
	cookie := h.s.ClearCookie().String()
	return api.Logout204Response{Headers: api.Logout204ResponseHeaders{SetCookie: &cookie}}, nil
}

func (h *Handlers) GetCurrentUser(ctx context.Context, _ api.GetCurrentUserRequestObject) (api.GetCurrentUserResponseObject, error) {
	u, err := h.s.User(ctx, reqctx.Caller(ctx))
	if err != nil {
		return nil, apperr.FromDB(err)
	}
	return api.GetCurrentUser200JSONResponse(currentUser(u)), nil
}

func (h *Handlers) UpdateProfile(ctx context.Context, req api.UpdateProfileRequestObject) (api.UpdateProfileResponseObject, error) {
	p := reqctx.Caller(ctx)
	u, err := h.s.UpdateProfile(ctx, p.UserID, req.Body.Username, req.Body.DisplayName)
	switch {
	case errors.Is(err, ErrInvalidUsername):
		return nil, apperr.BadRequest("invalid_username", "the username is 1 to 64 characters without spaces")
	case errors.Is(err, ErrInvalidDisplayName):
		return nil, apperr.BadRequest("invalid_display_name", "the display name is 1 to 64 characters")
	case errors.Is(err, ErrUsernameTaken):
		return nil, apperr.New(http.StatusConflict, "username_taken", "another user has this username")
	case err != nil:
		return nil, err
	}
	if u.Username != p.Username {
		slog.Info("username changed", "user", u.ID, "from", p.Username, "to", u.Username)
	}
	return api.UpdateProfile200JSONResponse(currentUser(u)), nil
}

func (h *Handlers) ChangePassword(ctx context.Context, req api.ChangePasswordRequestObject) (api.ChangePasswordResponseObject, error) {
	err := h.s.ChangePassword(ctx, reqctx.Caller(ctx), reqctx.TokenFrom(ctx), req.Body.CurrentPassword, req.Body.NewPassword)
	if errors.Is(err, ErrWrongPassword) {
		// 400, not 401: the session is fine, only the input is wrong.
		return nil, apperr.BadRequest("wrong_password", "current password is wrong")
	}
	if err != nil {
		return nil, err
	}
	return api.ChangePassword204Response{}, nil
}

func currentUser(u User) api.CurrentUser {
	return api.CurrentUser{
		Id: u.ID, Username: u.Username, DisplayName: u.DisplayName, Email: u.Email,
		Role: api.InstanceRole(u.Role), Permissions: permissionsOf(roles.Role(u.Role), roles.Settings{MembersCanInvite: u.MembersCanInvite}), HasPassword: u.PasswordHash != "",
	}
}

func permissionsOf(r roles.Role, s roles.Settings) []api.Permission {
	out := []api.Permission{}
	for _, p := range r.PermissionsWith(s) {
		out = append(out, api.Permission(p))
	}
	return out
}

// maxKeymapLen matches the column's check and the spec's maxLength: in
// characters, as Postgres' length() counts them, never bytes.
const maxKeymapLen = 8000

func (h *Handlers) GetPreferences(ctx context.Context, _ api.GetPreferencesRequestObject) (api.GetPreferencesResponseObject, error) {
	p, err := h.s.q.GetPreferences(ctx, reqctx.Caller(ctx).UserID)
	if err != nil {
		return nil, apperr.FromDB(err)
	}
	return api.GetPreferences200JSONResponse{
		EditorKeymap: p.EditorKeymap, EditorKeymapVersion: keymapVersion(p.EditorKeymap),
		AmountGrouping: api.PreferencesAmountGrouping(p.AmountGrouping), EditorMode: api.PreferencesEditorMode(p.EditorMode),
	}, nil
}

// UpdatePreferences changes only the fields sent (ADR-205); with
// editorKeymapVersion, the mappings only while they still have that version
// (ADR-206).
func (h *Handlers) UpdatePreferences(ctx context.Context, req api.UpdatePreferencesRequestObject) (api.UpdatePreferencesResponseObject, error) {
	b := req.Body
	arg := db.UpdatePreferencesParams{ID: reqctx.Caller(ctx).UserID}
	if b.EditorKeymap != nil {
		keymap := normalizeKeymap(*b.EditorKeymap)
		if utf8.RuneCountInString(keymap) > maxKeymapLen {
			return nil, apperr.BadRequest("keymap_too_long", "the key mappings are at most 8000 characters")
		}
		arg.EditorKeymap = pgtype.Text{String: keymap, Valid: true}
	}
	if b.EditorKeymapVersion != nil {
		arg.KeymapVersion = pgtype.Text{String: *b.EditorKeymapVersion, Valid: true}
	}
	if b.AmountGrouping != nil {
		g := api.PreferencesAmountGrouping(*b.AmountGrouping)
		if !g.Valid() {
			return nil, apperr.BadRequest("invalid_grouping", "amounts group their digits by 3 or by 4")
		}
		arg.AmountGrouping = pgtype.Int2{Int16: int16(g), Valid: true}
	}
	if b.EditorMode != nil {
		m := api.PreferencesEditorMode(*b.EditorMode)
		if !m.Valid() {
			return nil, apperr.BadRequest("invalid_editor_mode", "the editing mode is auto, vim or standard")
		}
		arg.EditorMode = pgtype.Text{String: string(m), Valid: true}
	}
	p, err := h.s.q.UpdatePreferences(ctx, arg)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, apperr.New(http.StatusConflict, "keymap_changed",
			"the key mappings were changed since they were read; read them again")
	}
	if err != nil {
		return nil, err
	}
	return api.UpdatePreferences200JSONResponse{
		EditorKeymap: p.EditorKeymap, EditorKeymapVersion: keymapVersion(p.EditorKeymap),
		AmountGrouping: api.PreferencesAmountGrouping(p.AmountGrouping), EditorMode: api.PreferencesEditorMode(p.EditorMode),
	}, nil
}

// normalizeKeymap keeps one kind of line ending.
func normalizeKeymap(s string) string { return strings.ReplaceAll(s, "\r\n", "\n") }

// keymapVersion is the version of saved key mappings (ADR-206): the first 16
// hex digits of their SHA-256, worked out from the text, never stored. The
// update compares it in SQL (UpdatePreferences in users.sql) the same way.
func keymapVersion(keymap string) string {
	sum := sha256.Sum256([]byte(keymap))
	return hex.EncodeToString(sum[:])[:16]
}
