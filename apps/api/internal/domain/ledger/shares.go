package ledger

import (
	"context"
	"net/http"

	"github.com/google/uuid"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"factual/apps/api/internal/api"
	"factual/apps/api/internal/domain/ledger/internal/db"
	"factual/apps/api/internal/shared/apperr"
	"factual/apps/api/internal/shared/linktoken"
)

// Read-only share links (ADR-134): for people who will not register (a
// trip's friends), a group's admin, or a user for their splitting with a
// friend, makes a link (/s/<token>) that shows the shared expenses, each
// member's balance and the names in them, never anything from anyone's
// budget. A token is kept by its SHA-256 (and sealed, to copy it again,
// ADR-135); a new link replaces the open one and either can be revoked,
// all through the 分帳 page's batch.

// shareLinks are the open links the user made, by group and by friend.
type shareLinks struct{ groups, friends map[uuid.UUID]*api.ShareLink }

func (s *Service) shareLinks(ctx context.Context, userID uuid.UUID) (shareLinks, error) {
	out := shareLinks{groups: map[uuid.UUID]*api.ShareLink{}, friends: map[uuid.UUID]*api.ShareLink{}}
	rows, err := s.q.ListShareLinks(ctx, userID)
	if err != nil {
		return out, err
	}
	for _, r := range rows {
		l := &api.ShareLink{Id: r.ID, Token: linktoken.Open(s.box, r.TokenSealed), CreatedAt: r.CreatedAt}
		switch {
		case r.GroupID.Valid:
			out.groups[r.GroupID.UUID] = l
		case r.FriendID.Valid:
			out.friends[r.FriendID.UUID] = l
		}
	}
	return out, nil
}

func (h *Handlers) GetShare(ctx context.Context, req api.GetShareRequestObject) (api.GetShareResponseObject, error) {
	invalid := apperr.New(http.StatusNotFound, "link_invalid", "the link is invalid or revoked")
	if req.Token == "" || len(req.Token) > 128 {
		return nil, invalid
	}
	l, err := h.s.q.GetShareLink(ctx, linktoken.Hash(req.Token))
	if isNoRows(err) {
		return nil, invalid
	}
	if err != nil {
		return nil, err
	}
	if l.GroupID.Valid {
		return h.s.sharedGroup(ctx, l.GroupID.UUID)
	}
	return h.s.sharedFriend(ctx, l.CreatedBy, l.FriendID.UUID)
}

func (s *Service) sharedGroup(ctx context.Context, groupID uuid.UUID) (api.GetShare200JSONResponse, error) {
	g, err := s.q.GetSharedGroup(ctx, groupID)
	if err != nil {
		return api.GetShare200JSONResponse{}, err
	}
	members, err := s.q.ListGroupMembers(ctx, []uuid.UUID{groupID})
	if err != nil {
		return api.GetShare200JSONResponse{}, err
	}
	rows, err := s.q.ListGroupExpenses(ctx, uuid.NullUUID{UUID: groupID, Valid: true})
	if err != nil {
		return api.GetShare200JSONResponse{}, err
	}
	out := api.GetShare200JSONResponse{
		Kind: api.SharedSplittingKindGroup, Name: g.Name, Currency: g.Currency, MinorUnits: MinorUnits(g.Currency),
		Members: make([]api.SharedMember, 0, len(members)),
	}
	for _, m := range members {
		out.Members = append(out.Members, api.SharedMember{
			UserId: m.UserID, DisplayName: m.DisplayName, Paid: m.Paid, Share: m.Share, Balance: m.Paid - m.Share,
		})
	}
	out.Expenses, err = s.sharedEntries(ctx, groupExpenseRows(rows))
	return out, err
}

func (s *Service) sharedFriend(ctx context.Context, userID, friendID uuid.UUID) (api.GetShare200JSONResponse, error) {
	me, err := s.q.GetUserDisplayName(ctx, userID)
	if err != nil {
		return api.GetShare200JSONResponse{}, err
	}
	friend, err := s.q.GetUserDisplayName(ctx, friendID)
	if err != nil {
		return api.GetShare200JSONResponse{}, err
	}
	rows, err := s.q.ListFriendExpenses(ctx, db.ListFriendExpensesParams{UserID: userID, FriendID: friendID})
	if err != nil {
		return api.GetShare200JSONResponse{}, err
	}
	currency := ""
	if len(rows) > 0 {
		currency = rows[0].Currency
	} else if b, err := s.q.GetSplittingBudget(ctx, userID); err == nil {
		currency = b.Currency
	}
	out := api.GetShare200JSONResponse{
		Kind: api.SharedSplittingKindFriend, Name: me + " 和 " + friend, Currency: currency, MinorUnits: MinorUnits(currency),
	}
	out.Expenses, err = s.sharedEntries(ctx, rows)
	if err != nil {
		return out, err
	}
	// Each one's balance from the expenses, the one who shared first.
	totals := map[uuid.UUID]*api.SharedMember{
		userID:   {UserId: userID, DisplayName: me},
		friendID: {UserId: friendID, DisplayName: friend},
	}
	for _, x := range out.Expenses {
		for _, p := range x.Payers {
			if m := totals[p.UserId]; m != nil {
				m.Paid += p.Amount
			}
		}
		for _, sh := range x.Shares {
			if m := totals[sh.UserId]; m != nil {
				m.Share += sh.Amount
			}
		}
	}
	for _, id := range []uuid.UUID{userID, friendID} {
		m := totals[id]
		m.Balance = m.Paid - m.Share
		out.Members = append(out.Members, *m)
	}
	return out, nil
}

// groupExpenseRows reads a group's expenses as a friend's are read.
func groupExpenseRows(rows []db.ListGroupExpensesRow) []db.ListFriendExpensesRow {
	out := make([]db.ListFriendExpensesRow, len(rows))
	for i, r := range rows {
		out[i] = db.ListFriendExpensesRow(r)
	}
	return out
}

// sharedEntries are the expenses as a share link shows them: no notes, no
// one's accounts or categories.
func (s *Service) sharedEntries(ctx context.Context, rows []db.ListFriendExpensesRow) ([]api.SharedEntry, error) {
	ids := make([]uuid.UUID, len(rows))
	for i, r := range rows {
		ids[i] = r.ID
	}
	payers, err := s.q.ListExpensePayers(ctx, ids)
	if err != nil {
		return nil, err
	}
	shares, err := s.q.ListExpenseShares(ctx, ids)
	if err != nil {
		return nil, err
	}
	out := make([]api.SharedEntry, 0, len(rows))
	at := make(map[uuid.UUID]int, len(rows))
	for i, r := range rows {
		at[r.ID] = i
		out = append(out, api.SharedEntry{
			Id: r.ID, Kind: api.SharedKind(r.Kind), Date: openapi_types.Date{Time: r.Date},
			Payee: r.Payee, Description: r.Description, Total: r.TotalAmount, Payers: []api.SharedPayer{}, Shares: []api.SharedPayer{},
		})
	}
	for _, p := range payers {
		x := &out[at[p.ExpenseID]]
		x.Payers = append(x.Payers, api.SharedPayer{UserId: p.UserID, Amount: p.Amount})
	}
	for _, sh := range shares {
		x := &out[at[sh.ExpenseID]]
		x.Shares = append(x.Shares, api.SharedPayer{UserId: sh.UserID, Amount: sh.Amount})
	}
	return out, nil
}
