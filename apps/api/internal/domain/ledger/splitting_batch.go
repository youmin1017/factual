package ledger

import (
	"context"
	"fmt"
	"net/http"
	"time"

	"github.com/google/uuid"

	"factual/apps/api/internal/api"
	"factual/apps/api/internal/domain/ledger/internal/db"
	"factual/apps/api/internal/shared/apperr"
	"factual/apps/api/internal/shared/linktoken"
	"factual/apps/api/internal/shared/reqctx"
)

// The 分帳 page saves its buffer of friends and groups in one request (:w,
// ADR-116), as the accounts page does (ADR-108): new placeholders (friends
// with their friend accounts, or only group members, ADR-193), who of the
// people in the caller's groups are their friends, renames, groups with
// their members and
// whether they are archived, deleting either, the links that let a
// placeholder register as themselves (ADR-132), and friend requests between
// registered users (friend_requests.go, ADR-139). Each change is checked
// as the single-item endpoints check it (friends.go, groups.go), and
// problems are reported per friend or group.

func (h *Handlers) SaveSplitting(ctx context.Context, req api.SaveSplittingRequestObject) (api.SaveSplittingResponseObject, error) {
	caller := reqctx.Caller(ctx).UserID
	b := req.Body
	// Friends and groups have accounts in the default budget; links and
	// friend requests alone need none (an account opens when it is needed).
	var (
		budget db.GetSplittingBudgetRow
		err    error
	)
	if len(b.Friends)+len(b.Groups)+len(b.DeleteFriends)+len(b.DeleteGroups) > 0 {
		if budget, err = h.s.splittingBudget(ctx, caller); err != nil {
			return nil, err
		}
	} else if def, err := h.s.splittingBudget(ctx, caller); err == nil {
		budget = def
	}
	friendRows, err := h.s.q.ListFriends(ctx, db.ListFriendsParams{UserID: caller})
	if err != nil {
		return nil, err
	}
	friends := make(map[uuid.UUID]db.ListFriendsRow, len(friendRows))
	for _, f := range friendRows {
		friends[f.ID] = f
	}
	groupList, err := h.s.groups(ctx, caller, nil)
	if err != nil {
		return nil, err
	}
	groups := make(map[uuid.UUID]api.Group, len(groupList))
	ids := make([]uuid.UUID, 0, len(groupList))
	for _, g := range groupList {
		groups[g.Id] = g
		ids = append(ids, g.Id)
	}
	memberRows, err := h.s.q.ListGroupMembers(ctx, ids)
	if err != nil {
		return nil, err
	}
	members := map[uuid.UUID]map[uuid.UUID]db.ListGroupMembersRow{}
	for _, m := range memberRows {
		if members[m.GroupID] == nil {
			members[m.GroupID] = map[uuid.UUID]db.ListGroupMembersRow{}
		}
		members[m.GroupID][m.UserID] = m
	}
	// The people in the caller's groups (ADR-193): placeholders among them
	// can be added to other groups and befriended as themselves.
	people := peopleOf(caller, memberRows)
	// New ids must not be taken by someone else's user or group.
	var newIDs []uuid.UUID
	for _, f := range b.Friends {
		_, isFriend := friends[f.Id]
		if _, known := people[f.Id]; !isFriend && !known {
			newIDs = append(newIDs, f.Id)
		}
	}
	takenUsers, err := h.s.q.GetUsersExist(ctx, newIDs)
	if err != nil {
		return nil, err
	}
	newIDs = newIDs[:0]
	for _, g := range b.Groups {
		if _, ok := groups[g.Id]; !ok {
			newIDs = append(newIDs, g.Id)
		}
	}
	takenGroups, err := h.s.q.GetGroupsExist(ctx, newIDs)
	if err != nil {
		return nil, err
	}
	taken := map[uuid.UUID]bool{}
	for _, id := range append(takenUsers, takenGroups...) {
		taken[id] = true
	}

	var probs problems
	seen := map[uuid.UUID]bool{}
	once := func(id uuid.UUID) bool {
		if seen[id] {
			probs.add(id, "", "duplicate_id", "it appears twice in the batch")
			return false
		}
		seen[id] = true
		return true
	}
	deletedFriend := map[uuid.UUID]bool{}
	for _, id := range b.DeleteFriends {
		deletedFriend[id] = true
	}
	deletedGroup := map[uuid.UUID]bool{}
	for _, id := range b.DeleteGroups {
		deletedGroup[id] = true
	}

	// People (ADR-193): new placeholders, friends or only group members;
	// renames of the caller's own; people of their groups made friends, and
	// friends who stay only group members.
	type friendPlan struct {
		id   uuid.UUID
		name string
		// new: a new placeholder; otherwise one known, renamed when the name
		// differs (the caller's own placeholders only).
		new    bool
		rename bool
		// friend: a friend after the batch; befriend and unfriend change
		// whether they are.
		friend    bool
		befriend  bool
		unfriend  bool
		wasFriend bool
	}
	var friendPlans []friendPlan
	newFriend := map[uuid.UUID]bool{}  // friends after the batch who were not
	newPerson := map[uuid.UUID]bool{}  // placeholders the batch makes
	unfriended := map[uuid.UUID]bool{} // friends who stay only group members
	for _, f := range b.Friends {
		if !once(f.Id) {
			continue
		}
		name, err := friendName(f.DisplayName)
		if err != nil {
			probs.add(f.Id, "name", "invalid_name", "a name is 1 to 64 characters")
			continue
		}
		want := f.Friend == nil || *f.Friend
		plan := friendPlan{id: f.Id, name: name, friend: want}
		cur, isFriend := friends[f.Id]
		person, known := people[f.Id]
		switch {
		case isFriend:
			plan.wasFriend = true
			plan.rename = cur.DisplayName != name
			if plan.rename && !cur.Placeholder {
				probs.add(f.Id, "name", "not_placeholder", "only a friend without an account can be renamed")
				continue
			}
			if plan.rename && (!cur.CreatedBy.Valid || cur.CreatedBy.UUID != caller) {
				probs.add(f.Id, "name", "not_creator", "only who added them renames them")
				continue
			}
			if !want && cur.ExpenseCount > 0 {
				probs.add(f.Id, "kind", "friend_in_use", "shared expenses with this friend remain")
				continue
			}
			plan.unfriend = !want
		case known:
			mine := person.CreatedBy.Valid && person.CreatedBy.UUID == caller
			plan.rename = person.DisplayName != name
			if want && !person.Placeholder {
				// A registered member is asked by their username (ADR-139).
				probs.add(f.Id, "kind", "not_placeholder", "ask someone with an account by their username")
				continue
			}
			if plan.rename && (!person.Placeholder || !mine) {
				probs.add(f.Id, "name", "not_creator", "only who added them renames them")
				continue
			}
			plan.befriend = want
		case taken[f.Id]:
			probs.add(f.Id, "", "not_found", "friend not found")
			continue
		default:
			plan.new = true
			newPerson[f.Id] = true
		}
		if want && !isFriend {
			newFriend[f.Id] = true
		}
		if plan.unfriend {
			unfriended[f.Id] = true
		}
		friendPlans = append(friendPlans, plan)
	}

	// Groups: the members each will have, checked against the friends the
	// caller will have after this batch and the people of their groups.
	isFriend := func(id uuid.UUID) (placeholder, ok bool) {
		if newFriend[id] {
			if p, known := people[id]; known {
				return p.Placeholder, true
			}
			return true, true
		}
		f, found := friends[id]
		if !found || deletedFriend[id] || unfriended[id] {
			return false, false
		}
		return f.Placeholder, true
	}
	// mayJoin: a friend after the batch, a placeholder it makes, or a
	// placeholder in one of the caller's groups (the same person, ADR-193).
	mayJoin := func(id uuid.UUID) bool {
		if _, ok := isFriend(id); ok || newPerson[id] {
			return true
		}
		p, known := people[id]
		return known && p.Placeholder
	}
	// ownPlaceholder: one the caller added, friend or group member, or one
	// this batch makes.
	ownPlaceholder := func(id uuid.UUID) (found, mine bool) {
		if newPerson[id] {
			return true, true
		}
		if f, ok := friends[id]; ok && !deletedFriend[id] {
			return f.Placeholder, f.Placeholder && f.CreatedBy.Valid && f.CreatedBy.UUID == caller
		}
		if p, ok := people[id]; ok {
			return p.Placeholder, p.Placeholder && p.CreatedBy.Valid && p.CreatedBy.UUID == caller
		}
		return false, false
	}
	type groupPlan struct {
		in      api.GroupUpsert
		name    string
		new     bool
		joining []uuid.UUID
		leaving []uuid.UUID
	}
	var groupPlans []groupPlan
	for _, g := range b.Groups {
		if !once(g.Id) {
			continue
		}
		name, err := groupName(g.Name)
		if err != nil {
			probs.add(g.Id, "name", "invalid_name", "a name is 1 to 64 characters")
			continue
		}
		cur, exists := groups[g.Id]
		if !exists && taken[g.Id] {
			probs.add(g.Id, "", "not_found", "group not found")
			continue
		}
		if exists && !isAdmin(cur, caller) {
			probs.add(g.Id, "", "forbidden", "only the group's admin changes it")
			continue
		}
		current := members[g.Id]
		plan := groupPlan{in: g, name: name, new: !exists}
		want := map[uuid.UUID]bool{}
		bad := ""
		for _, id := range g.Members {
			if id == caller || want[id] {
				bad = "duplicate_member"
				break
			}
			want[id] = true
			if _, already := current[id]; already {
				continue
			}
			// A friend with an account is invited and joins once they accept
			// (M15); a placeholder is a member at once.
			if !mayJoin(id) {
				bad = "not_friend"
			}
			if bad != "" {
				break
			}
			plan.joining = append(plan.joining, id)
		}
		if bad != "" {
			probs.add(g.Id, "members", bad, "the members are your friends or people in your groups, each once")
			continue
		}
		for id, m := range current {
			if id == caller || want[id] {
				continue
			}
			if m.InUse {
				probs.add(g.Id, "members", "member_in_use", m.DisplayName+" is in shared expenses of the group")
				bad = "member_in_use"
				break
			}
			plan.leaving = append(plan.leaving, id)
		}
		if bad != "" {
			continue
		}
		if g.Archived && !cur.Archived {
			for _, m := range current {
				if m.Paid != m.Share {
					probs.add(g.Id, "archived", "group_not_settled", "settle every balance before archiving the group")
					bad = "group_not_settled"
					break
				}
			}
			if bad != "" {
				continue
			}
		}
		groupPlans = append(groupPlans, plan)
	}

	for _, id := range b.DeleteGroups {
		if !once(id) {
			continue
		}
		g, ok := groups[id]
		switch {
		case !ok:
			// Already gone: nothing to do.
		case !isAdmin(g, caller):
			probs.add(id, "", "forbidden", "only the group's admin changes it")
		case g.ExpenseCount > 0:
			probs.add(id, "", "group_in_use", "the group has shared expenses; archive it instead")
		}
	}
	for _, id := range b.DeleteFriends {
		if !once(id) {
			continue
		}
		f, ok := friends[id]
		switch {
		case !ok:
		case f.ExpenseCount > 0:
			probs.add(id, "", "friend_in_use", "shared expenses with this friend remain")
		}
		// One still in a group stays a member there (ADR-193).
	}
	// Claim links (ADR-132): for placeholders the caller added, friends or
	// group members, new ones of this batch included; a new link replaces
	// the open one.
	for _, l := range b.Invites {
		if !once(l.Id) {
			continue
		}
		found, mine := ownPlaceholder(l.FriendId)
		_, person := people[l.FriendId]
		_, friend := friends[l.FriendId]
		switch {
		case !found && (person || friend):
			probs.add(l.FriendId, "", "not_placeholder", "the friend already has an account")
		case !found:
			probs.add(l.FriendId, "", "not_found", "friend not found")
		case !mine:
			probs.add(l.FriendId, "invite", "not_creator", "only who added them invites them")
		}
	}
	for _, id := range b.RevokeInvites {
		once(id)
	}
	requests, err := h.s.planRequests(ctx, caller, *b, &probs, once)
	if err != nil {
		return nil, err
	}
	// Share links (ADR-134): a group the caller administers, or a friend
	// (new ones of this batch included); not one this batch deletes.
	shareGroup := map[uuid.UUID]bool{}
	for _, l := range b.Shares {
		if !once(l.Id) {
			continue
		}
		g, isGroup := groups[l.PartyId]
		_, isFriend := isFriend(l.PartyId)
		switch {
		case isGroup && !deletedGroup[l.PartyId] && isAdmin(g, caller):
			shareGroup[l.PartyId] = true
		case isGroup && !deletedGroup[l.PartyId]:
			probs.add(l.PartyId, "", "forbidden", "only the group's admin shares it")
		case isFriend:
		case newGroupIn(b, l.PartyId) && !deletedGroup[l.PartyId]:
			shareGroup[l.PartyId] = true
		default:
			probs.add(l.PartyId, "", "not_found", "friend or group not found")
		}
	}
	for _, id := range b.RevokeShares {
		once(id)
	}
	chosen, err := h.s.planBudgets(ctx, caller, b, friends, groups, isFriend, &probs)
	if err != nil {
		return nil, err
	}
	// Placeholders set to the person they are (ADR-153).
	merges, err := h.s.planMerges(ctx, caller, b, ownPlaceholder, &probs)
	if err != nil {
		return nil, err
	}
	// Who may change expenses (ADR-128): a registered friend the caller
	// lets change theirs, a group's rule set by its admin.
	seenRule := map[uuid.UUID]bool{}
	for _, r := range b.EditRules {
		if seenRule[r.PartyId] {
			probs.add(r.PartyId, "edit", "duplicate_id", "the rule is given twice")
			continue
		}
		seenRule[r.PartyId] = true
		g, isGroup := groups[r.PartyId]
		placeholder, friend := isFriend(r.PartyId)
		switch {
		case isGroup || newGroupIn(b, r.PartyId):
			if r.Policy == nil || !r.Policy.Valid() {
				probs.add(r.PartyId, "edit", "invalid_policy", "the rule is recorder, recorder_admin or members")
			} else if isGroup && !isAdmin(g, caller) {
				probs.add(r.PartyId, "edit", "forbidden", "only the group's admin changes it")
			}
		case friend:
			if r.Allow == nil {
				probs.add(r.PartyId, "edit", "invalid_policy", "say whether the friend may change your expenses")
			} else if placeholder && *r.Allow {
				probs.add(r.PartyId, "edit", "placeholder_edits", "a friend without an account changes nothing")
			}
		default:
			probs.add(r.PartyId, "edit", "not_found", "friend or group not found")
		}
	}
	// The budget a friend or group is recorded in after the batch, and the
	// one its account is in now (ADR-129).
	accountBudget := func(k partyKey) uuid.UUID {
		if k.group != uuid.Nil {
			if g, ok := groups[k.group]; ok && g.BudgetId != nil {
				return *g.BudgetId
			}
		} else if f, ok := friends[k.friend]; ok && f.BudgetID.Valid {
			return f.BudgetID.UUID
		}
		return budget.ID
	}
	budgetOf := func(k partyKey) uuid.UUID {
		if c, ok := chosen[k]; ok && c.id != uuid.Nil {
			return c.id
		}
		if _, ok := chosen[k]; ok {
			return budget.ID // back to the default budget
		}
		return accountBudget(k)
	}
	if len(probs) > 0 {
		return api.SaveSplitting422JSONResponse{Errors: probs}, nil
	}

	// Links expire by the wall clock, as the identity domain reads them,
	// not by the ledger's day (SetClock).
	now := time.Now().UTC()
	saved := api.SplittingBatchSaved{Invites: []api.CreatedLink{}, Shares: []api.CreatedLink{}}
	var mg *merger
	err = h.s.inTx(ctx, func(q *db.Queries) error {
		mg = h.s.newMerger(q, caller, now)
		creator := uuid.NullUUID{UUID: caller, Valid: true}
		for _, f := range friendPlans {
			friendID := uuid.NullUUID{UUID: f.id, Valid: true}
			switch {
			case f.new:
				if err := q.CreatePlaceholderWithID(ctx, db.CreatePlaceholderWithIDParams{ID: f.id, DisplayName: f.name, CreatedBy: creator}); err != nil {
					return err
				}
			case f.rename:
				if _, err := q.RenamePlaceholder(ctx, db.RenamePlaceholderParams{ID: f.id, CreatedBy: creator, DisplayName: f.name}); err != nil {
					return err
				}
				if cur := friends[f.id]; f.wasFriend && cur.BudgetID.Valid {
					if err := q.RenameFriendAccount(ctx, db.RenameFriendAccountParams{
						BudgetID: cur.BudgetID.UUID, FriendUserID: friendID, Name: f.name,
					}); err != nil {
						return err
					}
				}
			}
			switch {
			case f.new && f.friend:
				if err := q.CreateFriendship(ctx, db.CreateFriendshipParams{UserID: caller, FriendID: f.id}); err != nil {
					return err
				}
				if _, err := q.CreateFriendAccount(ctx, db.CreateFriendAccountParams{
					BudgetID: budgetOf(partyKey{friend: f.id}), Name: f.name, FriendUserID: friendID,
				}); err != nil {
					return err
				}
			case f.befriend:
				// Someone of the caller's groups becomes their friend: the same
				// person, with a friend account under a name free in the budget.
				if err := q.CreateFriendship(ctx, db.CreateFriendshipParams{UserID: caller, FriendID: f.id}); err != nil {
					return err
				}
				if _, err := h.s.splittingAccount(ctx, q, budgetOf(partyKey{friend: f.id}), partyKey{friend: f.id}); err != nil {
					return err
				}
			case f.unfriend:
				// They stay a member of their groups; the friendship and the
				// empty friend accounts go (ADR-193).
				if err := q.PurgeDeletedExpensesWith(ctx, db.PurgeDeletedExpensesWithParams{UserID: caller, FriendID: f.id}); err != nil {
					return err
				}
				if err := q.DeleteEmptyFriendAccounts(ctx, db.DeleteEmptyFriendAccountsParams{UserID: caller, FriendID: f.id}); err != nil {
					return err
				}
				if err := q.RevokeShareLinksOf(ctx, db.RevokeShareLinksOfParams{CreatedBy: caller, FriendID: friendID}); err != nil {
					return err
				}
				if err := q.DeleteFriendship(ctx, db.DeleteFriendshipParams{UserID: caller, FriendID: f.id}); err != nil {
					return err
				}
			}
			saved.Upserted++
		}
		for _, g := range groupPlans {
			group := uuid.NullUUID{UUID: g.in.Id, Valid: true}
			if g.new {
				// The group's currency is that of the budget it is recorded in.
				currency := budget.Currency
				if c, ok := chosen[partyKey{group: g.in.Id}]; ok && c.currency != "" {
					currency = c.currency
				}
				if err := q.CreateGroupWithID(ctx, db.CreateGroupWithIDParams{ID: g.in.Id, Name: g.name, Currency: currency, CreatedBy: caller}); err != nil {
					return err
				}
				if err := q.AddGroupMember(ctx, db.AddGroupMemberParams{GroupID: g.in.Id, UserID: caller, Role: db.GroupRoleAdmin}); err != nil {
					return err
				}
				if _, err := q.CreateGroupAccount(ctx, db.CreateGroupAccountParams{BudgetID: budgetOf(partyKey{group: g.in.Id}), Name: g.name, GroupID: group}); err != nil {
					return err
				}
			} else {
				if err := q.RenameGroup(ctx, db.RenameGroupParams{ID: g.in.Id, Name: g.name}); err != nil {
					return err
				}
			}
			for _, id := range g.leaving {
				if err := q.RemoveGroupMember(ctx, db.RemoveGroupMemberParams{GroupID: g.in.Id, UserID: id}); err != nil {
					return err
				}
			}
			for _, id := range g.joining {
				if err := q.AddGroupMember(ctx, db.AddGroupMemberParams{GroupID: g.in.Id, UserID: id, Role: db.GroupRoleMember}); err != nil {
					return err
				}
			}
			if err := q.SetGroupArchived(ctx, db.SetGroupArchivedParams{ID: g.in.Id, Archived: g.in.Archived}); err != nil {
				return err
			}
			at := accountBudget(partyKey{group: g.in.Id})
			if g.new {
				at = budgetOf(partyKey{group: g.in.Id})
			}
			if err := q.RenameGroupAccount(ctx, db.RenameGroupAccountParams{BudgetID: at, GroupID: group, Name: g.name}); err != nil {
				return err
			}
			if err := q.SetGroupAccountClosed(ctx, db.SetGroupAccountClosedParams{BudgetID: at, GroupID: group, Closed: g.in.Archived}); err != nil {
				return err
			}
			saved.Upserted++
		}
		for _, id := range b.DeleteGroups {
			if _, ok := groups[id]; !ok {
				continue
			}
			group := uuid.NullUUID{UUID: id, Valid: true}
			if err := q.PurgeDeletedGroupExpenses(ctx, group); err != nil {
				return err
			}
			if err := q.DeleteGroupAccount(ctx, db.DeleteGroupAccountParams{BudgetID: accountBudget(partyKey{group: id}), GroupID: group}); err != nil {
				return err
			}
			if err := q.DeleteGroup(ctx, id); err != nil {
				return err
			}
			saved.Deleted++
		}
		for _, id := range b.DeleteFriends {
			f, ok := friends[id]
			if !ok {
				continue
			}
			if err := q.PurgeDeletedExpensesWith(ctx, db.PurgeDeletedExpensesWithParams{UserID: caller, FriendID: id}); err != nil {
				return err
			}
			if f.BudgetID.Valid {
				if err := q.DeleteFriendAccount(ctx, db.DeleteFriendAccountParams{BudgetID: f.BudgetID.UUID, FriendUserID: uuid.NullUUID{UUID: id, Valid: true}}); err != nil {
					return err
				}
			}
			if err := q.RevokeShareLinksOf(ctx, db.RevokeShareLinksOfParams{CreatedBy: caller, FriendID: uuid.NullUUID{UUID: id, Valid: true}}); err != nil {
				return err
			}
			if err := q.DeleteFriendship(ctx, db.DeleteFriendshipParams{UserID: caller, FriendID: id}); err != nil {
				return err
			}
			// A placeholder still in a group stays a member there; one that
			// is no longer anyone's goes at the end (ADR-193).
			saved.Deleted++
		}
		for _, id := range b.RevokeInvites {
			n, err := q.RevokeClaimLink(ctx, db.RevokeClaimLinkParams{ID: id, CreatedBy: caller, Now: now})
			if err != nil {
				return err
			}
			saved.Revoked += int32(n)
		}
		for _, l := range b.Invites {
			friend := uuid.NullUUID{UUID: l.FriendId, Valid: true}
			if err := q.RevokeClaimLinksFor(ctx, db.RevokeClaimLinksForParams{UserID: friend, Now: now}); err != nil {
				return err
			}
			token, hash := linktoken.New()
			if err := q.CreateClaimLink(ctx, db.CreateClaimLinkParams{
				ID: l.Id, TokenHash: hash, TokenSealed: linktoken.Seal(h.s.box, token), UserID: friend,
				CreatedBy: caller, ExpiresAt: now.Add(linktoken.TTL), Now: now,
			}); err != nil {
				return err
			}
			saved.Invites = append(saved.Invites, api.CreatedLink{Id: l.Id, Token: token})
		}
		for _, id := range b.RevokeShares {
			if _, err := q.RevokeShareLink(ctx, db.RevokeShareLinkParams{ID: id, CreatedBy: caller}); err != nil {
				return err
			}
		}
		for _, l := range b.Shares {
			party := uuid.NullUUID{UUID: l.PartyId, Valid: true}
			params := db.CreateShareLinkParams{ID: l.Id, CreatedBy: caller}
			revoke := db.RevokeShareLinksOfParams{CreatedBy: caller}
			if shareGroup[l.PartyId] {
				params.GroupID, revoke.GroupID = party, party
			} else {
				params.FriendID, revoke.FriendID = party, party
			}
			if err := q.RevokeShareLinksOf(ctx, revoke); err != nil {
				return err
			}
			token, hash := linktoken.New()
			params.TokenHash, params.TokenSealed = hash, linktoken.Seal(h.s.box, token)
			if err := q.CreateShareLink(ctx, params); err != nil {
				return err
			}
			saved.Shares = append(saved.Shares, api.CreatedLink{Id: l.Id, Token: token})
		}
		if err := h.s.applyRequests(ctx, q, caller, budget.ID, &requests, &saved); err != nil {
			return err
		}
		for _, r := range b.EditRules {
			var err error
			if r.Policy != nil {
				err = q.SetGroupEditPolicy(ctx, db.SetGroupEditPolicyParams{ID: r.PartyId, EditPolicy: string(*r.Policy)})
			} else {
				err = q.SetFriendAllow(ctx, db.SetFriendAllowParams{UserID: caller, FriendID: r.PartyId, Allow: *r.Allow})
			}
			if err != nil {
				return err
			}
		}
		for k, c := range chosen {
			budget := uuid.NullUUID{UUID: c.id, Valid: c.id != uuid.Nil}
			var err error
			if k.group != uuid.Nil {
				err = q.SetGroupBudget(ctx, db.SetGroupBudgetParams{UserID: caller, GroupID: k.group, BudgetID: budget})
			} else {
				err = q.SetFriendBudget(ctx, db.SetFriendBudgetParams{UserID: caller, FriendID: k.friend, BudgetID: budget})
			}
			if err != nil {
				return err
			}
		}
		// Expenses recorded while the caller was invited reach their budget
		// now, into the one just picked (ADR-220).
		for _, id := range requests.acceptGroups {
			if err := h.s.writeMissing(ctx, q, caller, partyKey{group: id}); err != nil {
				return err
			}
		}
		// The settings of placeholders, and what the answers to requests and
		// invites make ready to move (ADR-153).
		if err := mg.apply(ctx, caller, merges); err != nil {
			return err
		}
		if err := mg.answered(ctx, caller, requests); err != nil {
			return err
		}
		saved.Merged = mg.moved
		if err := mg.finish(ctx); err != nil {
			return err
		}
		// Placeholders nothing refers to any more: unfriended and in no
		// group, or taken out of their last group (ADR-193).
		if err := deleteOrphans(ctx, q, caller); err != nil {
			return err
		}
		if len(chosen) == 0 {
			return nil
		}
		// Accounts move to their budgets with opening balances (ADR-129).
		return h.s.syncOpenings(ctx, q, caller, caller, false)
	})
	if err == nil {
		mg.send(ctx)
		var invited []invitation
		for _, g := range groupPlans {
			for _, id := range g.joining {
				invited = append(invited, invitation{user: id, group: g.name})
			}
		}
		h.s.notifySplitting(ctx, friends, invited, requests)
	}
	if isUniqueViolationOn(err, "links") || isUniqueViolationOn(err, "share_links") {
		return nil, apperr.New(http.StatusConflict, "duplicate", "a link with this id exists")
	}
	if isUniqueViolation(err) {
		return nil, nameTaken()
	}
	if err != nil {
		return nil, err
	}
	return api.SaveSplitting200JSONResponse(saved), nil
}

// newGroupIn reports whether the batch makes a group of that id.
func newGroupIn(b *api.SplittingBatch, id uuid.UUID) bool {
	for _, g := range b.Groups {
		if g.Id == id {
			return true
		}
	}
	return false
}

func isAdmin(g api.Group, userID uuid.UUID) bool {
	for _, m := range g.Members {
		if m.UserId == userID && m.Role == api.GroupRoleAdmin {
			return true
		}
	}
	return false
}

// chosenBudget is a budget picked for a friend or group (ADR-129); the nil
// id is the default budget.
type chosenBudget struct {
	id       uuid.UUID
	currency string
}

// planBudgets checks the budgets the batch picks: one the caller can write
// in, of the currency of the friend's expenses or the group's (a new
// group takes its budget's), for a friend or group of theirs after the
// batch.
func (s *Service) planBudgets(ctx context.Context, caller uuid.UUID, b *api.SplittingBatch,
	friends map[uuid.UUID]db.ListFriendsRow, groups map[uuid.UUID]api.Group,
	isFriend func(uuid.UUID) (bool, bool), probs *problems,
) (map[partyKey]chosenBudget, error) {
	out := map[partyKey]chosenBudget{}
	if len(b.Budgets) == 0 {
		return out, nil
	}
	writable, err := s.q.ListWritableBudgets(ctx, caller)
	if err != nil {
		return nil, err
	}
	currencyOf := map[uuid.UUID]string{}
	for _, w := range writable {
		currencyOf[w.ID] = w.Currency
	}
	nets, err := s.q.ListNetPositions(ctx, caller)
	if err != nil {
		return nil, err
	}
	expenses := map[uuid.UUID]string{} // a friend's expenses' currency
	for _, n := range nets {
		if !n.GroupID.Valid {
			expenses[n.FriendID] = n.Currency
		}
	}
	def, _ := s.q.GetSplittingBudget(ctx, caller)
	// A group the caller is invited to takes the budget they accept it into.
	invites, err := s.q.ListGroupInvites(ctx, caller)
	if err != nil {
		return nil, err
	}
	invited := map[uuid.UUID]string{}
	for _, g := range invites {
		invited[g.ID] = g.Currency
	}
	newGroup := map[uuid.UUID]bool{}
	for _, g := range b.Groups {
		if _, ok := groups[g.Id]; !ok {
			newGroup[g.Id] = true
		}
	}
	seen := map[uuid.UUID]bool{}
	for _, c := range b.Budgets {
		if seen[c.PartyId] {
			probs.add(c.PartyId, "budget", "duplicate_id", "the budget is picked twice")
			continue
		}
		seen[c.PartyId] = true
		currency := def.Currency // null: the default budget
		if c.BudgetId != nil {
			cur, ok := currencyOf[*c.BudgetId]
			if !ok {
				probs.add(c.PartyId, "budget", "budget_not_writable", "pick a budget you can record in")
				continue
			}
			currency = cur
		}
		g, isGroup := groups[c.PartyId]
		_, friend := isFriend(c.PartyId)
		inviteCurrency, isInvite := invited[c.PartyId]
		var want string
		switch {
		case isInvite:
			want = inviteCurrency
		case isGroup:
			// Every member picks their own side's budget.
			want = g.Currency
		case newGroup[c.PartyId]:
		case friend:
			want = expenses[c.PartyId]
		default:
			probs.add(c.PartyId, "budget", "not_found", "friend or group not found")
			continue
		}
		if want != "" && currency != "" && want != currency {
			probs.add(c.PartyId, "budget", "budget_currency", "pick a budget in "+want)
			continue
		}
		k := partyKey{friend: c.PartyId}
		if isGroup || isInvite || newGroup[c.PartyId] {
			k = partyKey{group: c.PartyId}
		}
		chosen := chosenBudget{currency: currency}
		if c.BudgetId != nil {
			chosen.id = *c.BudgetId
		}
		out[k] = chosen
	}
	return out, nil
}

// invitation is a friend asked into a group by the batch.
type invitation struct {
	user  uuid.UUID
	group string
}

// notifySplitting tells the people the batch concerns (M15): friend
// requests sent and accepted, and friends with an account invited into a
// group.
func (s *Service) notifySplitting(ctx context.Context, friends map[uuid.UUID]db.ListFriendsRow, invited []invitation, plan requestPlan) {
	by := reqctx.Caller(ctx).DisplayName
	s.notify(ctx, plan.send, "friend_request", by+" 想加你為朋友")
	s.notify(ctx, plan.accept, "friend_accepted", by+" 接受了你的朋友邀請")
	for _, i := range invited {
		if f, ok := friends[i.user]; ok && !f.Placeholder {
			s.notify(ctx, []uuid.UUID{i.user}, "group_invite", by+" 邀請你加入「"+i.group+"」")
		}
	}
	// A declined invite whose place a placeholder took (ADR-220): the
	// group's registered members hear of it.
	caller := reqctx.Caller(ctx).UserID
	for _, k := range plan.kept {
		members, err := s.q.ListGroupMembers(ctx, []uuid.UUID{k.group})
		if err != nil {
			continue
		}
		var ids []uuid.UUID
		for _, m := range members {
			if !m.Placeholder && !m.Pending && m.UserID != caller {
				ids = append(ids, m.UserID)
			}
		}
		s.notify(ctx, ids, "group_declined", fmt.Sprintf("%s 沒有加入「%s」：分帳裡的 %s 改成沒有帳號的成員", by, k.name, by))
	}
}
