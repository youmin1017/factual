package ledger

import (
	"context"
	"log/slog"
	"strings"

	"github.com/google/uuid"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"factual/apps/api/internal/api"
	"factual/apps/api/internal/domain/ledger/internal/db"
	"factual/apps/api/internal/shared/reqctx"
)

// Friend requests between registered users (ADR-132, ADR-139). A user asks
// another by their exact username, so nobody can list who is on the
// instance; the other accepts or declines. Accepting opens a friend account
// in the caller's default budget when they have one (otherwise, as the
// requester's, it opens when an expense needs it).
// Requests are made, accepted and declined through the 分帳 page's batch.

func (h *Handlers) ListFriendRequests(ctx context.Context, _ api.ListFriendRequestsRequestObject) (api.ListFriendRequestsResponseObject, error) {
	caller := reqctx.Caller(ctx).UserID
	rows, err := h.s.q.ListFriendRequests(ctx, caller)
	if err != nil {
		return nil, err
	}
	replaced, _, err := h.s.replacedBy(ctx, caller)
	if err != nil {
		return nil, err
	}
	out := make(api.ListFriendRequests200JSONResponse, 0, len(rows))
	for _, r := range rows {
		req := api.FriendRequest{
			UserId: r.UserID, Username: r.Username, DisplayName: r.DisplayName, Incoming: r.Incoming, CreatedAt: r.CreatedAt,
		}
		if r.Incoming {
			req.Replaces = replaced[r.UserID]
		}
		out = append(out, req)
	}
	return out, nil
}

func (h *Handlers) ListGroupInvites(ctx context.Context, _ api.ListGroupInvitesRequestObject) (api.ListGroupInvitesResponseObject, error) {
	caller := reqctx.Caller(ctx).UserID
	rows, err := h.s.q.ListGroupInvites(ctx, caller)
	if err != nil {
		return nil, err
	}
	_, replaced, err := h.s.replacedBy(ctx, caller)
	if err != nil {
		return nil, err
	}
	out := make(api.ListGroupInvites200JSONResponse, 0, len(rows))
	for _, r := range rows {
		out = append(out, api.GroupInvite{
			GroupId: r.ID, Name: r.Name, Currency: r.Currency, InvitedBy: r.InvitedBy, CreatedAt: r.JoinedAt,
			Replaces: replaced[r.ID], ExpenseCount: r.ExpenseCount, Net: r.Net,
		})
	}
	return out, nil
}

// requestPlan is what the batch does with friend requests and group invites.
type requestPlan struct {
	send    []uuid.UUID // users to ask
	accept  []uuid.UUID // users whose request to accept
	decline []uuid.UUID // users whose request to decline, or who were asked
	// Group invites (M15) to accept or decline, by group.
	acceptGroups, declineGroups []uuid.UUID
	// kept are the groups whose expenses named the caller when they
	// declined: a placeholder of theirs took the place (ADR-220).
	kept []keptPlace
}

// keptPlace is a declined invite whose place a placeholder took.
type keptPlace struct {
	group   uuid.UUID
	name    string // the group's
	creator uuid.UUID
}

// planRequests checks the batch's friend requests against the open ones and
// the friendships the caller has.
func (s *Service) planRequests(ctx context.Context, caller uuid.UUID, b api.SplittingBatch, probs *problems, once func(uuid.UUID) bool) (requestPlan, error) {
	var plan requestPlan
	open, err := s.q.ListFriendRequests(ctx, caller)
	if err != nil {
		return plan, err
	}
	incoming := map[uuid.UUID]bool{}
	pending := map[uuid.UUID]bool{}
	for _, r := range open {
		pending[r.UserID] = true
		incoming[r.UserID] = r.Incoming
	}
	invites, err := s.q.ListGroupInvites(ctx, caller)
	if err != nil {
		return plan, err
	}
	invited := map[uuid.UUID]bool{}
	for _, g := range invites {
		invited[g.ID] = true
	}
	asked := map[uuid.UUID]bool{}
	for _, r := range b.Requests {
		if !once(r.Id) {
			continue
		}
		username := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(r.Username), "@"))
		other, err := s.q.FindRegisteredUser(ctx, username)
		if isNoRows(err) {
			probs.add(r.Id, "name", "user_not_found", "no user has this username")
			continue
		}
		if err != nil {
			return plan, err
		}
		if other == caller {
			probs.add(r.Id, "name", "own_username", "this is your own username")
			continue
		}
		if asked[other] {
			probs.add(r.Id, "name", "duplicate_request", "this user is asked twice")
			continue
		}
		asked[other] = true
		f, err := s.q.GetFriendship(ctx, db.GetFriendshipParams{UserID: caller, FriendID: other})
		switch {
		case isNoRows(err):
			plan.send = append(plan.send, other)
		case err != nil:
			return plan, err
		case f.Status == db.FriendshipStatusAccepted:
			probs.add(r.Id, "name", "already_friends", "you are friends already")
		case f.RequestedBy == caller:
			probs.add(r.Id, "name", "already_requested", "you asked this user already")
		default:
			// They asked first: asking back accepts.
			plan.accept = append(plan.accept, other)
		}
	}
	for _, id := range b.AcceptRequests {
		if !once(id) {
			continue
		}
		if invited[id] {
			plan.acceptGroups = append(plan.acceptGroups, id)
			continue
		}
		if !pending[id] || !incoming[id] {
			probs.add(id, "", "not_found", "friend request not found")
			continue
		}
		plan.accept = append(plan.accept, id)
	}
	for _, id := range b.DeclineRequests {
		if !once(id) {
			continue
		}
		if invited[id] {
			plan.declineGroups = append(plan.declineGroups, id)
			continue
		}
		if !pending[id] {
			probs.add(id, "", "not_found", "friend request not found")
			continue
		}
		plan.decline = append(plan.decline, id)
	}
	return plan, nil
}

// applyRequests writes the plan; accepting opens the friend account.
func (s *Service) applyRequests(ctx context.Context, q *db.Queries, caller, budgetID uuid.UUID, plan *requestPlan, saved *api.SplittingBatchSaved) error {
	for _, id := range plan.send {
		if err := q.RequestFriendship(ctx, db.RequestFriendshipParams{UserID: caller, FriendID: id}); err != nil {
			return err
		}
		saved.Requested++
	}
	for _, id := range plan.accept {
		n, err := q.AcceptFriendship(ctx, db.AcceptFriendshipParams{UserID: caller, FriendID: id})
		if err != nil {
			return err
		}
		if n == 0 {
			continue
		}
		if budgetID != uuid.Nil {
			if _, err := s.splittingAccount(ctx, q, budgetID, partyKey{friend: id}); err != nil {
				return err
			}
		}
		saved.Accepted++
	}
	for _, id := range plan.decline {
		n, err := q.DeletePendingFriendship(ctx, db.DeletePendingFriendshipParams{UserID: caller, FriendID: id})
		if err != nil {
			return err
		}
		saved.Declined += int32(n)
	}
	for _, id := range plan.acceptGroups {
		n, err := q.AcceptGroupInvite(ctx, db.AcceptGroupInviteParams{GroupID: id, UserID: caller})
		if err != nil {
			return err
		}
		saved.Accepted += int32(n)
	}
	for _, id := range plan.declineGroups {
		kept, err := s.keepDeclinedPlace(ctx, q, caller, id)
		if err != nil {
			return err
		}
		if kept != nil {
			plan.kept = append(plan.kept, *kept)
		}
		n, err := q.DeclineGroupInvite(ctx, db.DeclineGroupInviteParams{GroupID: id, UserID: caller})
		if err != nil {
			return err
		}
		saved.Declined += int32(n)
	}
	return nil
}

// writeMissing writes the user's transaction of every live expense of the
// friend or group that names them and that no budget of theirs has one of
// yet, generated for review as any participant's (ADR-140): those recorded
// while they were invited, when they accept (ADR-220); and, rather than an
// opening balance, those recorded before a claim when the claimed user's
// first budget opens, and those a merge gives them (ADR-221). q sees the
// membership or friendship and the budget it is recorded in; without a
// budget to write in nothing is written, as for any participant, and the
// opening balance (syncOpenings) still covers what is not.
func (s *Service) writeMissing(ctx context.Context, q *db.Queries, userID uuid.UUID, k partyKey) error {
	rows, err := q.ListUnwrittenExpenses(ctx, db.ListUnwrittenExpensesParams{
		GroupID: uuid.NullUUID{UUID: k.group, Valid: k.group != uuid.Nil}, FriendID: k.friend, UserID: userID,
	})
	if err != nil || len(rows) == 0 {
		return err
	}
	var b db.GetSplittingBudgetRow
	if k.group != uuid.Nil {
		gb, err := q.GetGroupBudget(ctx, db.GetGroupBudgetParams{UserID: userID, GroupID: k.group})
		b, err = writableBudget(db.GetSplittingBudgetRow(gb), err)
		if err != nil {
			return nil //nolint:nilerr // no budget of theirs to write in
		}
	} else {
		fb, err := q.GetFriendBudget(ctx, db.GetFriendBudgetParams{UserID: userID, FriendID: k.friend})
		b, err = writableBudget(db.GetSplittingBudgetRow(fb), err)
		if err != nil {
			return nil //nolint:nilerr // no budget of theirs to write in
		}
	}
	ids := make([]uuid.UUID, len(rows))
	for i, r := range rows {
		ids[i] = r.ID
	}
	payers, err := q.ListExpensePayers(ctx, ids)
	if err != nil {
		return err
	}
	shares, err := q.ListExpenseShares(ctx, ids)
	if err != nil {
		return err
	}
	type part struct {
		paid, share int64
		// other is the first one else named, a settlement's other side.
		other uuid.UUID
	}
	parts := map[uuid.UUID]*part{}
	for _, id := range ids {
		parts[id] = &part{}
	}
	for _, p := range payers {
		x := parts[p.ExpenseID]
		if p.UserID == userID {
			x.paid += p.Amount
		} else if x.other == uuid.Nil {
			x.other = p.UserID
		}
	}
	for _, sh := range shares {
		x := parts[sh.ExpenseID]
		if sh.UserID == userID {
			x.share += sh.Amount
		} else if x.other == uuid.Nil {
			x.other = sh.UserID
		}
	}
	for _, r := range rows {
		if r.Currency != b.Currency {
			slog.Warn("a participant's budget is in another currency", "user", userID, "expense", r.ID)
			continue
		}
		x := parts[r.ID]
		payee := r.Payee
		u := api.SharedExpenseInput{
			Id: r.ID, Kind: api.SharedKind(r.Kind), Date: openapi_types.Date{Time: r.Date},
			Description: r.Description, Payee: &payee,
		}
		other := ""
		if u.Kind == api.SharedKindSettlement && x.other != uuid.Nil {
			other = s.displayName(ctx, q, x.other)
		}
		if _, err := s.writeOther(ctx, q, b.ID, userID, k, otherSide{
			u: u, before: said{description: r.Description, payee: r.Payee}, hint: r.Hint, other: other,
			paid: x.paid, share: x.share, by: r.CreatedBy,
		}); err != nil {
			return err
		}
	}
	return nil
}

// writeAllMissing is writeMissing for every friend and group of the user
// (a claimed placeholder's first budget, ADR-221); archived groups, whose
// balances are all zero, are left to the opening balances.
func (s *Service) writeAllMissing(ctx context.Context, q *db.Queries, userID uuid.UUID) error {
	friends, err := q.ListFriends(ctx, db.ListFriendsParams{UserID: userID})
	if err != nil {
		return err
	}
	for _, f := range friends {
		if err := s.writeMissing(ctx, q, userID, partyKey{friend: f.ID}); err != nil {
			return err
		}
	}
	groups, err := q.ListGroups(ctx, db.ListGroupsParams{UserID: userID})
	if err != nil {
		return err
	}
	for _, g := range groups {
		if g.Archived {
			continue
		}
		if err := s.writeMissing(ctx, q, userID, partyKey{group: g.ID}); err != nil {
			return err
		}
	}
	return nil
}

// keepDeclinedPlace keeps, as the user declines a group's invite, the place
// the group's expenses give them (ADR-220): a placeholder of their name,
// made by the group's creator (who may invite it or set it to someone,
// ADR-153), takes it in every expense of the group, so no amount changes.
// It returns nil when no expense names them.
func (s *Service) keepDeclinedPlace(ctx context.Context, q *db.Queries, userID, groupID uuid.UUID) (*keptPlace, error) {
	named, err := q.NamedInGroup(ctx, db.NamedInGroupParams{GroupID: groupID, UserID: userID})
	if err != nil || !named {
		return nil, err
	}
	g, err := q.GetGroupCreator(ctx, groupID)
	if err != nil {
		return nil, err
	}
	name := s.displayName(ctx, q, userID)
	id, err := q.CreatePlaceholder(ctx, db.CreatePlaceholderParams{
		DisplayName: name, CreatedBy: uuid.NullUUID{UUID: g.CreatedBy, Valid: true},
	})
	if err != nil {
		return nil, err
	}
	if err := q.AddGroupMember(ctx, db.AddGroupMemberParams{GroupID: groupID, UserID: id, Role: db.GroupRoleMember}); err != nil {
		return nil, err
	}
	group := uuid.NullUUID{UUID: groupID, Valid: true}
	if err := q.CopyPayers(ctx, db.CopyPayersParams{FromUser: userID, ToUser: id, GroupID: group}); err != nil {
		return nil, err
	}
	if err := q.DeletePayersOf(ctx, db.DeletePayersOfParams{UserID: userID, GroupID: group}); err != nil {
		return nil, err
	}
	if err := q.CopyShares(ctx, db.CopySharesParams{FromUser: userID, ToUser: id, GroupID: group}); err != nil {
		return nil, err
	}
	if err := q.DeleteSharesOf(ctx, db.DeleteSharesOfParams{UserID: userID, GroupID: group}); err != nil {
		return nil, err
	}
	return &keptPlace{group: groupID, name: g.Name, creator: g.CreatedBy}, nil
}
