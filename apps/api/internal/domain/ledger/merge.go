package ledger

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"

	"factual/apps/api/internal/api"
	"factual/apps/api/internal/domain/ledger/internal/db"
)

// Setting a placeholder to the person it really is (M16, ADR-153). The
// placeholder's creator says, in the 設定為 column of the 分帳 page, which
// registered user (`@username`) or which other placeholder of theirs it is;
// the setting is kept on the placeholder's row (`users.becomes`) and its
// rows become the target's part by part, each when the target's side has
// given the consent splitting already asks:
//
//   - the direct expenses with the creator, once the two are friends (at
//     once if they are; otherwise the setting sends the friend request and
//     they move when it is accepted);
//   - its place in each group, once the target is a member (at once if they
//     are, or if the group is archived, whose balances are all zero and
//     whose invites are not listed; otherwise the group invites them and it
//     moves when they accept);
//   - everything at once when the target is another placeholder of the
//     creator's.
//
// Moving changes no one's amounts but the target's: the payers and shares
// become the target's, the creator's friend account for the placeholder
// becomes theirs for the target (or its entries join the one they already
// have), and the target's opening balances take what the expenses from
// before leave them (syncOpenings, as for a claim, ADR-105). When nothing
// is left the placeholder's row is deleted. Declining the request or an
// invite, or the creator clearing the cell, drops the setting for what has
// not moved.

// mergeSetting is a checked 設定為 of the batch.
type mergeSetting struct {
	placeholder uuid.UUID
	// target is the user it becomes; uuid.Nil drops the setting.
	target uuid.UUID
}

// planMerges checks the batch's settings: the caller's own placeholders,
// friends or only group members (ADR-193; not deleted by the batch, and not
// befriended by someone else, whose direct expenses with them would move
// without their consent), set to a registered user by exact username or
// to another placeholder of theirs, never while a live expense names both.
// A placeholder set (or being set) has no claim link made. own says whether
// a user is a placeholder of the caller's, and whether it is theirs.
func (s *Service) planMerges(ctx context.Context, caller uuid.UUID, b *api.SplittingBatch,
	ownPlaceholder func(uuid.UUID) (found, mine bool), probs *problems,
) ([]mergeSetting, error) {
	saved, err := s.q.ListPlaceholderTargets(ctx, uuid.NullUUID{UUID: caller, Valid: true})
	if err != nil {
		return nil, err
	}
	current := map[uuid.UUID]uuid.UUID{}
	for _, t := range saved {
		current[t.ID] = t.TargetID
	}
	// A placeholder set by this batch cannot be another's target in it.
	setHere := map[uuid.UUID]bool{}
	for _, m := range b.Merges {
		if m.Username != nil || m.PlaceholderId != nil {
			setHere[m.FriendId] = true
		}
	}
	own := func(id uuid.UUID) bool {
		found, mine := ownPlaceholder(id)
		return found && mine
	}
	var out []mergeSetting
	seen := map[uuid.UUID]bool{}
	dropped := map[uuid.UUID]bool{}
	for _, m := range b.Merges {
		id := m.FriendId
		if seen[id] {
			probs.add(id, "becomes", "duplicate_id", "the placeholder is set twice")
			continue
		}
		seen[id] = true
		found, mine := ownPlaceholder(id)
		switch {
		case !found:
			probs.add(id, "becomes", "not_placeholder", "the friend already has an account")
			continue
		case !mine:
			probs.add(id, "becomes", "forbidden", "only who added the friend says who they are")
			continue
		}
		if m.Username != nil || m.PlaceholderId != nil {
			others, err := s.q.CountOtherFriendships(ctx, db.CountOtherFriendshipsParams{ID: id, Creator: caller})
			if err != nil {
				return nil, err
			}
			if others > 0 {
				probs.add(id, "becomes", "placeholder_shared", "others split with them directly; send them a link to join instead")
				continue
			}
		}
		if m.Username == nil && m.PlaceholderId == nil {
			if _, set := current[id]; set {
				out = append(out, mergeSetting{placeholder: id})
				dropped[id] = true
			}
			continue
		}
		var target uuid.UUID
		switch {
		case m.Username != nil && m.PlaceholderId != nil:
			probs.add(id, "becomes", "invalid_target", "a registered user or one of your friends without an account")
			continue
		case m.Username != nil:
			username := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(*m.Username), "@"))
			other, err := s.q.FindRegisteredUser(ctx, username)
			if isNoRows(err) {
				probs.add(id, "becomes", "user_not_found", "no user has this username")
				continue
			}
			if err != nil {
				return nil, err
			}
			if other == caller {
				probs.add(id, "becomes", "own_username", "this is your own username")
				continue
			}
			target = other
		default:
			target = *m.PlaceholderId
			if target == id || !own(target) || setHere[target] {
				probs.add(id, "becomes", "invalid_target", "a registered user or one of your friends without an account")
				continue
			}
		}
		if current[id] == target {
			continue
		}
		both, err := s.q.ListExpensesNamingBoth(ctx, db.ListExpensesNamingBothParams{A: id, B: target})
		if err != nil {
			return nil, err
		}
		if len(both) > 0 {
			names := make([]string, 0, len(both))
			for _, e := range both {
				names = append(names, e.Date.Format("1/2")+" "+e.Description)
			}
			probs.add(id, "becomes", "named_twice", "expenses name both: "+strings.Join(names, "、"))
			continue
		}
		out = append(out, mergeSetting{placeholder: id, target: target})
	}
	for _, l := range b.Invites {
		_, set := current[l.FriendId]
		if setHere[l.FriendId] || (set && !dropped[l.FriendId]) {
			probs.add(l.FriendId, "invite", "merge_pending", "the friend is set to someone; no link is needed")
		}
	}
	return out, nil
}

// merger applies settings and moves what is ready, inside the batch's
// database transaction; what it did is told to the people it concerns after
// the commit.
type merger struct {
	s     *Service
	q     *db.Queries
	actor uuid.UUID
	now   time.Time
	moved int32
	sync  map[uuid.UUID]bool // users whose opening balances to bring in step
	// write are the targets' friends and groups whose moved expenses are
	// written into their budget one by one (ADR-221).
	write  []movedTo
	notes  []note
	sentTo map[uuid.UUID]bool // friend requests the settings sent
}

// movedTo is a registered target's friend or group that expenses moved to.
type movedTo struct {
	user uuid.UUID
	k    partyKey
}

// note is a notification to send after the commit.
type note struct {
	users []uuid.UUID
	kind  string
	text  string
}

func (s *Service) newMerger(q *db.Queries, actor uuid.UUID, now time.Time) *merger {
	return &merger{s: s, q: q, actor: actor, now: now, sync: map[uuid.UUID]bool{}, sentTo: map[uuid.UUID]bool{}}
}

func (m *merger) tell(user uuid.UUID, kind, text string) {
	if user == m.actor {
		return
	}
	m.notes = append(m.notes, note{users: []uuid.UUID{user}, kind: kind, text: text})
}

// apply writes the batch's settings and moves what they make ready.
func (m *merger) apply(ctx context.Context, caller uuid.UUID, settings []mergeSetting) error {
	for _, st := range settings {
		if st.target == uuid.Nil {
			if err := m.drop(ctx, st.placeholder, true); err != nil {
				return err
			}
			continue
		}
		p, err := m.q.GetPlaceholder(ctx, st.placeholder)
		if err != nil {
			return err
		}
		if p.Becomes.Valid {
			// Set to someone else before: what that sent is withdrawn.
			if err := m.drop(ctx, st.placeholder, true); err != nil {
				return err
			}
		}
		if err := m.q.SetPlaceholderBecomes(ctx, db.SetPlaceholderBecomesParams{
			ID: st.placeholder, Becomes: uuid.NullUUID{UUID: st.target, Valid: true},
		}); err != nil {
			return err
		}
		if err := m.q.RevokeClaimLinksFor(ctx, db.RevokeClaimLinksForParams{
			UserID: uuid.NullUUID{UUID: st.placeholder, Valid: true}, Now: m.now,
		}); err != nil {
			return err
		}
		t, err := m.q.GetUserKind(ctx, st.target)
		if err != nil {
			return err
		}
		direct, err := m.direct(ctx, caller, st.placeholder)
		if err != nil {
			return err
		}
		if !t.Placeholder && direct {
			if err := m.befriend(ctx, caller, st.target, p.DisplayName); err != nil {
				return err
			}
		}
		if err := m.advance(ctx, st.placeholder); err != nil {
			return err
		}
	}
	return nil
}

// direct reports whether the creator splits with the placeholder directly
// (they are friends): only then do their direct expenses wait for the
// creator and the target to be friends. A placeholder only in groups
// (ADR-193) has nothing direct to move.
func (m *merger) direct(ctx context.Context, creator, placeholder uuid.UUID) (bool, error) {
	_, err := m.q.GetFriendship(ctx, db.GetFriendshipParams{UserID: creator, FriendID: placeholder})
	if isNoRows(err) {
		return false, nil
	}
	return err == nil, err
}

// befriend makes the caller and the target friends for a setting: nothing
// when they are or the caller asked already, accepting the target's request,
// or asking them.
func (m *merger) befriend(ctx context.Context, caller, target uuid.UUID, name string) error {
	f, err := m.q.GetFriendship(ctx, db.GetFriendshipParams{UserID: caller, FriendID: target})
	by := m.s.displayName(ctx, m.q, caller)
	switch {
	case isNoRows(err):
		if err := m.q.RequestFriendship(ctx, db.RequestFriendshipParams{UserID: caller, FriendID: target}); err != nil {
			return err
		}
		if !m.sentTo[target] {
			m.sentTo[target] = true
			m.tell(target, "friend_request", fmt.Sprintf("%s 想加你為朋友，並把帳上的「%s」設定為你", by, name))
		}
		return nil
	case err != nil:
		return err
	case f.Status == db.FriendshipStatusPending && f.RequestedBy == target:
		if _, err := m.q.AcceptFriendship(ctx, db.AcceptFriendshipParams{UserID: caller, FriendID: target}); err != nil {
			return err
		}
		m.tell(target, "friend_accepted", by+" 接受了你的朋友邀請")
	}
	return nil
}

// answered moves or drops what the caller's answers to requests and
// invites concern: accepting a request makes the two friends (the direct
// expenses of either's placeholders set to the other move), accepting a
// group invite makes the caller a member (the places of placeholders set to
// them move); declining or withdrawing drops those settings.
func (m *merger) answered(ctx context.Context, caller uuid.UUID, plan requestPlan) error {
	between := func(other uuid.UUID) ([]uuid.UUID, error) {
		a, err := m.q.ListPlaceholdersBecoming(ctx, db.ListPlaceholdersBecomingParams{CreatedBy: caller, Target: other})
		if err != nil {
			return nil, err
		}
		b, err := m.q.ListPlaceholdersBecoming(ctx, db.ListPlaceholdersBecomingParams{CreatedBy: other, Target: caller})
		return append(a, b...), err
	}
	for _, other := range plan.accept {
		ids, err := between(other)
		if err != nil {
			return err
		}
		for _, id := range ids {
			if err := m.advance(ctx, id); err != nil {
				return err
			}
		}
	}
	for _, other := range plan.decline {
		ids, err := between(other)
		if err != nil {
			return err
		}
		for _, id := range ids {
			if err := m.drop(ctx, id, true); err != nil {
				return err
			}
		}
	}
	if len(plan.acceptGroups)+len(plan.declineGroups) == 0 {
		return nil
	}
	becoming, err := m.q.ListBecoming(ctx, uuid.NullUUID{UUID: caller, Valid: true})
	if err != nil {
		return err
	}
	for _, p := range becoming {
		groups, err := m.q.ListMemberGroups(ctx, p.ID)
		if err != nil {
			return err
		}
		in := func(ids []uuid.UUID) bool {
			return slices.ContainsFunc(groups, func(g db.ListMemberGroupsRow) bool { return slices.Contains(ids, g.GroupID) })
		}
		switch {
		case in(plan.declineGroups):
			if err := m.drop(ctx, p.ID, true); err != nil {
				return err
			}
		case in(plan.acceptGroups):
			if err := m.advance(ctx, p.ID); err != nil {
				return err
			}
		}
	}
	return nil
}

// drop forgets a placeholder's setting; withdraw also takes back the friend
// request and the group invites it sent that are still open.
func (m *merger) drop(ctx context.Context, id uuid.UUID, withdraw bool) error {
	p, err := m.q.GetPlaceholder(ctx, id)
	if isNoRows(err) {
		return nil
	}
	if err != nil || !p.Becomes.Valid {
		return err
	}
	target := p.Becomes.UUID
	if withdraw && p.CreatedBy.Valid {
		f, err := m.q.GetFriendship(ctx, db.GetFriendshipParams{UserID: p.CreatedBy.UUID, FriendID: target})
		switch {
		case err == nil && f.Status == db.FriendshipStatusPending && f.RequestedBy == p.CreatedBy.UUID:
			if _, err := m.q.DeletePendingFriendship(ctx, db.DeletePendingFriendshipParams{UserID: p.CreatedBy.UUID, FriendID: target}); err != nil {
				return err
			}
		case err != nil && !isNoRows(err):
			return err
		}
		groups, err := m.q.ListMemberGroups(ctx, id)
		if err != nil {
			return err
		}
		for _, g := range groups {
			if err := m.q.WithdrawGroupInvite(ctx, db.WithdrawGroupInviteParams{GroupID: g.GroupID, UserID: target}); err != nil {
				return err
			}
		}
	}
	return m.q.SetPlaceholderBecomes(ctx, db.SetPlaceholderBecomesParams{ID: id})
}

// advance moves whatever of a set placeholder is ready, asks the target
// into the groups they are not in yet, and deletes the placeholder when
// nothing is left.
func (m *merger) advance(ctx context.Context, id uuid.UUID) error {
	p, err := m.q.GetPlaceholder(ctx, id)
	if isNoRows(err) {
		return nil
	}
	if err != nil {
		return err
	}
	if !p.Becomes.Valid || !p.CreatedBy.Valid {
		return nil
	}
	creator, target := p.CreatedBy.UUID, p.Becomes.UUID
	t, err := m.q.GetUserKind(ctx, target)
	if err != nil {
		return err
	}
	by := m.s.displayName(ctx, m.q, creator)
	m.sync[creator] = true
	if !t.Placeholder {
		m.sync[target] = true
	}
	direct, err := m.direct(ctx, creator, id)
	if err != nil {
		return err
	}
	friends := t.Placeholder || !direct
	if !friends {
		f, err := m.q.GetFriendship(ctx, db.GetFriendshipParams{UserID: creator, FriendID: target})
		if err != nil && !isNoRows(err) {
			return err
		}
		friends = err == nil && f.Status == db.FriendshipStatusAccepted
	}
	if friends {
		moved, err := m.moveDirect(ctx, id, creator, target)
		if err != nil {
			return err
		}
		if moved && !t.Placeholder {
			m.write = append(m.write, movedTo{user: target, k: partyKey{friend: creator}})
			m.moved++
			m.tell(target, "placeholder_set", fmt.Sprintf("%s 帳上的「%s」設定為你了：你們之間的分帳移到你這裡", by, p.DisplayName))
			m.tell(creator, "placeholder_set", fmt.Sprintf("「%s」和你的分帳已移到 %s", p.DisplayName, t.DisplayName))
		} else if moved {
			m.moved++
		}
	}
	groups, err := m.q.ListMemberGroups(ctx, id)
	if err != nil {
		return err
	}
	left := 0
	for _, g := range groups {
		pending, err := m.q.GetGroupMembership(ctx, db.GetGroupMembershipParams{GroupID: g.GroupID, UserID: target})
		member := err == nil
		if err != nil && !isNoRows(err) {
			return err
		}
		if !t.Placeholder && (!member || pending) && g.Archived {
			// An archived group lists no invites and its balances are all
			// zero: the target takes the place at once.
			if err := m.q.JoinArchivedGroup(ctx, db.JoinArchivedGroupParams{GroupID: g.GroupID, UserID: target}); err != nil {
				return err
			}
			member, pending = true, false
		}
		if !t.Placeholder && (!member || pending) {
			if !member {
				if err := m.q.InviteToGroup(ctx, db.InviteToGroupParams{GroupID: g.GroupID, UserID: target}); err != nil {
					return err
				}
				m.tell(target, "group_invite", fmt.Sprintf("%s 邀請你加入「%s」（取代「%s」）", by, g.Name, p.DisplayName))
			}
			left++
			continue
		}
		if err := m.moveRows(ctx, id, target, uuid.NullUUID{UUID: g.GroupID, Valid: true}); err != nil {
			return err
		}
		// An archived group's balances are all zero: nothing to write.
		if !t.Placeholder && !g.Archived {
			m.write = append(m.write, movedTo{user: target, k: partyKey{group: g.GroupID}})
		}
		if member {
			err = m.q.DeleteGroupMember(ctx, db.DeleteGroupMemberParams{GroupID: g.GroupID, UserID: id})
		} else {
			err = m.q.MoveGroupMember(ctx, db.MoveGroupMemberParams{GroupID: g.GroupID, FromUser: id, ToUser: target})
		}
		if err != nil {
			return err
		}
		m.moved++
		if err := m.tellGroup(ctx, g, p.DisplayName, t.DisplayName, target); err != nil {
			return err
		}
	}
	if !friends || left > 0 {
		return nil
	}
	// Nothing is left: the placeholder goes (its friendship, and share
	// links of it, with its row).
	if err := m.q.DeleteClaimLinks(ctx, uuid.NullUUID{UUID: id, Valid: true}); err != nil {
		return err
	}
	return m.q.DeleteMergedPlaceholder(ctx, id)
}

// tellGroup tells a group's registered members (but the actor) that a
// placeholder's place is the target's now.
func (m *merger) tellGroup(ctx context.Context, g db.ListMemberGroupsRow, from, to string, target uuid.UUID) error {
	rows, err := m.q.ListGroupMembers(ctx, []uuid.UUID{g.GroupID})
	if err != nil {
		return err
	}
	for _, r := range rows {
		if r.Placeholder || r.Pending {
			continue
		}
		text := fmt.Sprintf("「%s」裡的「%s」現在是 %s", g.Name, from, to)
		if r.UserID == target {
			text = fmt.Sprintf("你在「%s」取代了「%s」，「%s」的分帳移到你這裡", g.Name, from, from)
		}
		m.tell(r.UserID, "placeholder_set", text)
	}
	return nil
}

// moveDirect moves the placeholder's direct expenses (with its creator) to
// the target, with the creator's friend accounts for it; it reports whether
// there was anything to move.
func (m *merger) moveDirect(ctx context.Context, id, creator, target uuid.UUID) (bool, error) {
	parts, err := m.q.CountPlaceholderParts(ctx, id)
	if err != nil {
		return false, err
	}
	if err := m.moveRows(ctx, id, target, uuid.NullUUID{}); err != nil {
		return false, err
	}
	accounts, err := m.q.ListFriendAccountsOf(ctx, db.ListFriendAccountsOfParams{UserID: creator, FriendID: id})
	if err != nil {
		return false, err
	}
	for _, a := range accounts {
		into, err := m.q.GetSplittingAccount(ctx, db.GetSplittingAccountParams{
			BudgetID: a.BudgetID, FriendID: uuid.NullUUID{UUID: target, Valid: true},
		})
		if isNoRows(err) {
			// The account is the target's now, under the name it has.
			if err := m.q.SetAccountFriend(ctx, db.SetAccountFriendParams{BudgetID: a.BudgetID, ID: a.ID, FriendID: target}); err != nil {
				return false, err
			}
			continue
		}
		if err != nil {
			return false, err
		}
		// The budget has an account for the target already: the entries
		// join it (its opening balance is worked out again), and the
		// placeholder's account goes.
		openings, err := m.q.ListAccountOpenings(ctx, db.ListAccountOpeningsParams{BudgetID: a.BudgetID, AccountID: a.ID})
		if err != nil {
			return false, err
		}
		for _, tx := range openings {
			if err := m.q.DeleteOpening(ctx, db.DeleteOpeningParams{BudgetID: a.BudgetID, ID: tx}); err != nil {
				return false, err
			}
		}
		if err := m.q.MoveAccountEntries(ctx, db.MoveAccountEntriesParams{BudgetID: a.BudgetID, FromAccount: a.ID, ToAccount: into}); err != nil {
			return false, err
		}
		if err := m.q.MoveScheduleEntriesAccount(ctx, db.MoveScheduleEntriesAccountParams{BudgetID: a.BudgetID, FromAccount: a.ID, ToAccount: into}); err != nil {
			return false, err
		}
		if err := m.q.MoveGoalsLinkedAccount(ctx, db.MoveGoalsLinkedAccountParams{BudgetID: a.BudgetID, FromAccount: a.ID, ToAccount: into}); err != nil {
			return false, err
		}
		if _, err := m.q.DeleteAccount(ctx, db.DeleteAccountParams{BudgetID: a.BudgetID, ID: a.ID}); err != nil {
			return false, err
		}
	}
	// A share link of the splitting with the placeholder would show the
	// target's name, which making it did not say (ADR-134).
	if err := m.q.RevokeShareLinksOf(ctx, db.RevokeShareLinksOfParams{
		CreatedBy: creator, FriendID: uuid.NullUUID{UUID: id, Valid: true},
	}); err != nil {
		return false, err
	}
	return parts.Direct > 0 || len(accounts) > 0, nil
}

// moveRows gives the placeholder's payments and shares in a group's
// expenses (direct ones when the group is null) to the target.
func (m *merger) moveRows(ctx context.Context, from, to uuid.UUID, group uuid.NullUUID) error {
	if err := m.q.CopyPayers(ctx, db.CopyPayersParams{FromUser: from, ToUser: to, GroupID: group}); err != nil {
		return err
	}
	if err := m.q.DeletePayersOf(ctx, db.DeletePayersOfParams{UserID: from, GroupID: group}); err != nil {
		return err
	}
	if err := m.q.CopyShares(ctx, db.CopySharesParams{FromUser: from, ToUser: to, GroupID: group}); err != nil {
		return err
	}
	return m.q.DeleteSharesOf(ctx, db.DeleteSharesOfParams{UserID: from, GroupID: group})
}

// finish brings the opening balances of everyone a move touched in step:
// the actor's as they did it, the others' marked for review.
func (m *merger) finish(ctx context.Context) error {
	// The moved expenses reach the targets' budgets one by one, for review
	// (ADR-221); the opening balances then cover only what they do not.
	for _, w := range m.write {
		if err := m.s.writeMissing(ctx, m.q, w.user, w.k); err != nil {
			return err
		}
	}
	ids := make([]uuid.UUID, 0, len(m.sync))
	for id := range m.sync {
		ids = append(ids, id)
	}
	if len(ids) == 0 {
		return nil
	}
	users, err := m.q.ListSplittingUsers(ctx, ids)
	if err != nil {
		return err
	}
	slices.SortFunc(users, func(a, b uuid.UUID) int { return slices.Compare(a[:], b[:]) })
	for _, id := range users {
		if err := m.s.syncOpenings(ctx, m.q, id, m.actor, id != m.actor); err != nil {
			return err
		}
	}
	return nil
}

// send tells the people concerned, after the commit.
func (m *merger) send(ctx context.Context) {
	for _, n := range m.notes {
		m.s.notify(ctx, n.users, n.kind, n.text)
	}
}

// displayName is a user's name, or empty.
func (s *Service) displayName(ctx context.Context, q *db.Queries, id uuid.UUID) string {
	name, err := q.GetUserDisplayName(ctx, id)
	if err != nil {
		return ""
	}
	return name
}

// placeholderTargets is what the user's placeholders are set to, with what
// waits for the target (ADR-153), by placeholder.
func (s *Service) placeholderTargets(ctx context.Context, userID uuid.UUID) (map[uuid.UUID]*api.PlaceholderTarget, error) {
	rows, err := s.q.ListPlaceholderTargets(ctx, uuid.NullUUID{UUID: userID, Valid: true})
	if err != nil {
		return nil, err
	}
	out := make(map[uuid.UUID]*api.PlaceholderTarget, len(rows))
	for _, r := range rows {
		t := &api.PlaceholderTarget{
			UserId: r.TargetID, DisplayName: r.DisplayName, Username: r.Username, Placeholder: r.Placeholder,
			WaitingGroups: []string{},
		}
		if !r.Placeholder {
			// Only a placeholder the user splits with directly waits for the
			// two to be friends (ADR-193).
			_, err := s.q.GetFriendship(ctx, db.GetFriendshipParams{UserID: userID, FriendID: r.ID})
			if err != nil && !isNoRows(err) {
				return nil, err
			}
			direct := err == nil
			f, err := s.q.GetFriendship(ctx, db.GetFriendshipParams{UserID: userID, FriendID: r.TargetID})
			if err != nil && !isNoRows(err) {
				return nil, err
			}
			t.WaitingFriend = direct && (err != nil || f.Status != db.FriendshipStatusAccepted)
			groups, err := s.q.ListMemberGroups(ctx, r.ID)
			if err != nil {
				return nil, err
			}
			for _, g := range groups {
				t.WaitingGroups = append(t.WaitingGroups, g.Name)
			}
		}
		out[r.ID] = t
	}
	return out, nil
}

// replacedBy is what the placeholders set to the user bring them, for the
// requests and invites those settings sent (ADR-153): by the placeholder's
// creator (their direct expenses) and by group.
func (s *Service) replacedBy(ctx context.Context, userID uuid.UUID) (byCreator, byGroup map[uuid.UUID]*api.PlaceholderReplaced, err error) {
	byCreator, byGroup = map[uuid.UUID]*api.PlaceholderReplaced{}, map[uuid.UUID]*api.PlaceholderReplaced{}
	rows, err := s.q.ListBecoming(ctx, uuid.NullUUID{UUID: userID, Valid: true})
	if err != nil {
		return nil, nil, err
	}
	for _, p := range rows {
		parts, err := s.q.CountPlaceholderParts(ctx, p.ID)
		if err != nil {
			return nil, nil, err
		}
		if byCreator[p.CreatedBy] == nil {
			byCreator[p.CreatedBy] = &api.PlaceholderReplaced{Name: p.DisplayName, Expenses: parts.Direct, Net: parts.DirectNet}
		}
		groups, err := s.q.ListMemberGroups(ctx, p.ID)
		if err != nil {
			return nil, nil, err
		}
		for _, g := range groups {
			part, err := s.q.GetGroupPart(ctx, db.GetGroupPartParams{GroupID: g.GroupID, UserID: p.ID})
			if err != nil {
				return nil, nil, err
			}
			byGroup[g.GroupID] = &api.PlaceholderReplaced{Name: p.DisplayName, Expenses: part.Expenses, Net: part.Net}
		}
	}
	return byCreator, byGroup, nil
}
