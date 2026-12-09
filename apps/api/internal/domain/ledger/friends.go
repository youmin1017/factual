package ledger

import (
	"context"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"factual/apps/api/internal/api"
	"factual/apps/api/internal/domain/ledger/internal/db"
	"factual/apps/api/internal/shared/apperr"
	"factual/apps/api/internal/shared/linktoken"
	"factual/apps/api/internal/shared/reqctx"
)

// Friends (M12, ADR-104, ADR-106): users the caller splits with directly. A
// friend added by name is a placeholder member (ADR-016), a user without a
// password that only the caller and the members of the groups they are in
// see (ADR-193); their friend account in the caller's default budget holds
// what they owe (ADR-036).

const maxFriendNameLen = 64

func (h *Handlers) ListFriends(ctx context.Context, _ api.ListFriendsRequestObject) (api.ListFriendsResponseObject, error) {
	caller := reqctx.Caller(ctx).UserID
	rows, err := h.s.q.ListFriends(ctx, db.ListFriendsParams{UserID: caller})
	if err != nil {
		return nil, err
	}
	invites, err := h.s.claimLinks(ctx, caller)
	if err != nil {
		return nil, err
	}
	shares, err := h.s.shareLinks(ctx, caller)
	if err != nil {
		return nil, err
	}
	targets, err := h.s.placeholderTargets(ctx, caller)
	if err != nil {
		return nil, err
	}
	out := make(api.ListFriends200JSONResponse, 0, len(rows))
	for _, r := range rows {
		f := friendResponse(caller, r, invites, shares)
		f.Becomes = targets[r.ID]
		out = append(out, f)
	}
	return out, nil
}

// claimLinks are the open links the user made for their placeholders to
// register as themselves (ADR-132), by placeholder.
func (s *Service) claimLinks(ctx context.Context, userID uuid.UUID) (map[uuid.UUID]*api.ClaimInvite, error) {
	rows, err := s.q.ListClaimLinks(ctx, db.ListClaimLinksParams{CreatedBy: userID, Now: time.Now().UTC()})
	if err != nil {
		return nil, err
	}
	out := make(map[uuid.UUID]*api.ClaimInvite, len(rows))
	for _, l := range rows {
		if !l.UserID.Valid || out[l.UserID.UUID] != nil {
			continue
		}
		out[l.UserID.UUID] = &api.ClaimInvite{Id: l.ID, ExpiresAt: l.ExpiresAt, Token: linktoken.Open(s.box, l.TokenSealed)}
	}
	return out, nil
}

func (h *Handlers) CreateFriend(ctx context.Context, req api.CreateFriendRequestObject) (api.CreateFriendResponseObject, error) {
	caller := reqctx.Caller(ctx).UserID
	name, err := friendName(req.Body.DisplayName)
	if err != nil {
		return nil, err
	}
	budget, err := h.s.splittingBudget(ctx, caller)
	if err != nil {
		return nil, err
	}
	var id uuid.UUID
	err = h.s.inTx(ctx, func(q *db.Queries) error {
		var err error
		id, err = q.CreatePlaceholder(ctx, db.CreatePlaceholderParams{
			DisplayName: name, CreatedBy: uuid.NullUUID{UUID: caller, Valid: true},
		})
		if err != nil {
			return err
		}
		if err := q.CreateFriendship(ctx, db.CreateFriendshipParams{UserID: caller, FriendID: id}); err != nil {
			return err
		}
		_, err = q.CreateFriendAccount(ctx, db.CreateFriendAccountParams{
			BudgetID: budget.ID, Name: name, FriendUserID: uuid.NullUUID{UUID: id, Valid: true},
		})
		return err
	})
	if isUniqueViolation(err) {
		return nil, nameTaken()
	}
	if err != nil {
		return nil, err
	}
	f, err := h.s.friend(ctx, caller, id)
	if err != nil {
		return nil, err
	}
	return api.CreateFriend201JSONResponse(f), nil
}

func (h *Handlers) UpdateFriend(ctx context.Context, req api.UpdateFriendRequestObject) (api.UpdateFriendResponseObject, error) {
	caller := reqctx.Caller(ctx).UserID
	name, err := friendName(req.Body.DisplayName)
	if err != nil {
		return nil, err
	}
	f, err := h.s.friend(ctx, caller, req.FriendId)
	if err != nil {
		return nil, err
	}
	err = h.s.inTx(ctx, func(q *db.Queries) error {
		n, err := q.RenamePlaceholder(ctx, db.RenamePlaceholderParams{ID: f.Id, CreatedBy: uuid.NullUUID{UUID: caller, Valid: true}, DisplayName: name})
		if err != nil {
			return err
		}
		if n == 0 {
			// Registered users name themselves (ADR-102).
			return apperr.New(http.StatusConflict, "not_placeholder", "only a friend without an account can be renamed")
		}
		if f.BudgetId == nil {
			return nil
		}
		return q.RenameFriendAccount(ctx, db.RenameFriendAccountParams{
			BudgetID: *f.BudgetId, FriendUserID: uuid.NullUUID{UUID: f.Id, Valid: true}, Name: name,
		})
	})
	if isUniqueViolation(err) {
		return nil, nameTaken()
	}
	if err != nil {
		return nil, err
	}
	out, err := h.s.friend(ctx, caller, f.Id)
	if err != nil {
		return nil, err
	}
	return api.UpdateFriend200JSONResponse(out), nil
}

func (h *Handlers) DeleteFriend(ctx context.Context, req api.DeleteFriendRequestObject) (api.DeleteFriendResponseObject, error) {
	caller := reqctx.Caller(ctx).UserID
	f, err := h.s.friend(ctx, caller, req.FriendId)
	if err != nil {
		return nil, err
	}
	if f.ExpenseCount > 0 {
		return nil, apperr.New(http.StatusConflict, "friend_in_use", "shared expenses with this friend remain")
	}
	err = h.s.inTx(ctx, func(q *db.Queries) error {
		if err := q.PurgeDeletedExpensesWith(ctx, db.PurgeDeletedExpensesWithParams{UserID: caller, FriendID: f.Id}); err != nil {
			return err
		}
		if f.BudgetId != nil {
			err := q.DeleteFriendAccount(ctx, db.DeleteFriendAccountParams{BudgetID: *f.BudgetId, FriendUserID: uuid.NullUUID{UUID: f.Id, Valid: true}})
			if err != nil {
				return err
			}
		}
		if err := q.RevokeShareLinksOf(ctx, db.RevokeShareLinksOfParams{CreatedBy: caller, FriendID: uuid.NullUUID{UUID: f.Id, Valid: true}}); err != nil {
			return err
		}
		if err := q.DeleteFriendship(ctx, db.DeleteFriendshipParams{UserID: caller, FriendID: f.Id}); err != nil {
			return err
		}
		// A placeholder still in a group stays a member there (ADR-193).
		return deleteOrphans(ctx, q, caller)
	})
	if err != nil {
		return nil, err
	}
	return api.DeleteFriend204Response{}, nil
}

// deleteOrphans deletes the user's placeholders nothing refers to any more
// (ADR-193): no one's friend, in no group, expense or account.
func deleteOrphans(ctx context.Context, q *db.Queries, userID uuid.UUID) error {
	if err := q.DeleteOrphanPlaceholderLinks(ctx, userID); err != nil {
		return err
	}
	return q.DeleteOrphanPlaceholders(ctx, userID)
}

// friend is one of the user's friends, or 404.
func (s *Service) friend(ctx context.Context, userID, friendID uuid.UUID) (api.Friend, error) {
	rows, err := s.q.ListFriends(ctx, db.ListFriendsParams{UserID: userID, FriendID: uuid.NullUUID{UUID: friendID, Valid: true}})
	if err != nil {
		return api.Friend{}, err
	}
	if len(rows) == 0 {
		return api.Friend{}, notFound("friend")
	}
	invites, err := s.claimLinks(ctx, userID)
	if err != nil {
		return api.Friend{}, err
	}
	shares, err := s.shareLinks(ctx, userID)
	if err != nil {
		return api.Friend{}, err
	}
	targets, err := s.placeholderTargets(ctx, userID)
	if err != nil {
		return api.Friend{}, err
	}
	f := friendResponse(userID, rows[0], invites, shares)
	f.Becomes = targets[friendID]
	return f, nil
}

// splittingBudget is the user's default budget, which receives their side
// of shared expenses with new friends and groups (ADR-018); they must be
// able to write in it.
func (s *Service) splittingBudget(ctx context.Context, userID uuid.UUID) (db.GetSplittingBudgetRow, error) {
	b, err := s.q.GetSplittingBudget(ctx, userID)
	return writableBudget(b, err)
}

// partyBudget is the budget the user's side with a friend or in a group is
// recorded in (ADR-129): the one they chose, or their default budget.
func (s *Service) partyBudget(ctx context.Context, userID uuid.UUID, k partyKey) (db.GetSplittingBudgetRow, error) {
	if k.group != uuid.Nil {
		b, err := s.q.GetGroupBudget(ctx, db.GetGroupBudgetParams{UserID: userID, GroupID: k.group})
		return writableBudget(db.GetSplittingBudgetRow(b), err)
	}
	b, err := s.q.GetFriendBudget(ctx, db.GetFriendBudgetParams{UserID: userID, FriendID: k.friend})
	return writableBudget(db.GetSplittingBudgetRow(b), err)
}

func writableBudget(b db.GetSplittingBudgetRow, err error) (db.GetSplittingBudgetRow, error) {
	if isNoRows(err) {
		return b, apperr.New(http.StatusConflict, "no_default_budget", "splitting needs a budget to record your side in")
	}
	if err != nil {
		return b, err
	}
	if !Role(b.Role).Can(Write) {
		return b, apperr.New(http.StatusForbidden, "forbidden", "you cannot write in this budget")
	}
	return b, nil
}

func friendName(s string) (string, error) {
	name := strings.TrimSpace(s)
	n := utf8.RuneCountInString(name)
	if n == 0 || n > maxFriendNameLen {
		return "", apperr.BadRequest("invalid_name", "a name is 1 to 64 characters")
	}
	return name, nil
}

func nameTaken() error {
	return apperr.New(http.StatusConflict, "name_taken", "an account of that name already exists")
}

func friendResponse(caller uuid.UUID, r db.ListFriendsRow, invites map[uuid.UUID]*api.ClaimInvite, shares shareLinks) api.Friend {
	f := api.Friend{
		Id: r.ID, DisplayName: r.DisplayName, Placeholder: r.Placeholder, BudgetId: idPtr(r.BudgetID),
		AccountId: idPtr(r.AccountID), Balance: r.Balance, ExpenseCount: r.ExpenseCount, Share: shares.friends[r.ID],
		IAllow: r.IAllow, AllowsMe: r.AllowsMe,
		Mine: r.Placeholder && r.CreatedBy.Valid && r.CreatedBy.UUID == caller,
	}
	if f.Mine {
		f.Invite = invites[r.ID]
	}
	return f
}
