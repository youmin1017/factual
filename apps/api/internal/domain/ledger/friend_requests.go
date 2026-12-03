package ledger

import (
	"context"
	"strings"

	"github.com/google/uuid"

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
			Replaces: replaced[r.ID],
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
func (s *Service) applyRequests(ctx context.Context, q *db.Queries, caller, budgetID uuid.UUID, plan requestPlan, saved *api.SplittingBatchSaved) error {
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
		n, err := q.DeclineGroupInvite(ctx, db.DeclineGroupInviteParams{GroupID: id, UserID: caller})
		if err != nil {
			return err
		}
		saved.Declined += int32(n)
	}
	return nil
}
