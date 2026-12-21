package server

// The connector's splitting tools beyond add_shared_expense (ADR-233):
// settling up, changing or deleting a shared expense (a friend's or
// group's expense batch, as their pages send it), and the people and
// groups themselves, friend requests and group invites (the 分帳 page's
// batch, POST /splitting/batch). The server writes every participant's
// transaction (participants.go); a tool only turns names into ids.

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"github.com/google/uuid"
	"github.com/modelcontextprotocol/go-sdk/mcp"

	"factual/apps/api/internal/api"
)

type settleIn struct {
	Friend      string `json:"friend,omitempty" jsonschema:"the friend's id or name (give this or group)"`
	Group       string `json:"group,omitempty" jsonschema:"the group's id or name (give this or friend)"`
	Amount      int64  `json:"amount,omitempty" jsonschema:"the amount paid back, positive, minor units; with settles it may be left out for all that is still owed on the expense"`
	PaidBy      string `json:"paidBy,omitempty" jsonschema:"who paid it back: me (the default) or a member's name"`
	To          string `json:"to,omitempty" jsonschema:"who received it: a member's name, or me; with a friend it is the other one, with settles the one who paid the expense, and may be left out"`
	Account     string `json:"account,omitempty" jsonschema:"the caller's account the money left or came into, by id or name; needed when the caller pays or receives, except that a repayment to the caller on an expense goes into the account they paid it from"`
	Date        string `json:"date,omitempty" jsonschema:"YYYY-MM-DD; today when left out"`
	Description string `json:"description,omitempty" jsonschema:"what it was; 還款, or 還款：<the expense> with settles, when left out"`
	Settles     string `json:"settles,omitempty" jsonschema:"the id of the expense it repays (list_shared_expenses), as 已還 on the expense's member line: a member pays back the one who paid it"`
}

type updateSharedIn struct {
	Friend      string    `json:"friend,omitempty" jsonschema:"the friend's id or name (give this or group)"`
	Group       string    `json:"group,omitempty" jsonschema:"the group's id or name (give this or friend)"`
	ID          string    `json:"id" jsonschema:"the expense's id (list_shared_expenses)"`
	Date        *string   `json:"date,omitempty" jsonschema:"a new date, YYYY-MM-DD"`
	Total       *int64    `json:"total,omitempty" jsonschema:"a new whole amount (with exact shares, give shares too)"`
	Payee       *string   `json:"payee,omitempty"`
	Description *string   `json:"description,omitempty"`
	Note        *string   `json:"note,omitempty"`
	PaidBy      string    `json:"paidBy,omitempty" jsonschema:"who paid all of it: me or a member's name"`
	Among       []string  `json:"among,omitempty" jsonschema:"who share it equally, by name (me for the caller)"`
	Shares      []shareIn `json:"shares,omitempty" jsonschema:"each one's exact share, summing to the total"`
	Account     string    `json:"account,omitempty" jsonschema:"the caller's account it was paid from; kept when left out"`
	Category    string    `json:"category,omitempty" jsonschema:"the category of the caller's share; kept when left out"`
}

type deleteSharedIn struct {
	Friend string   `json:"friend,omitempty" jsonschema:"the friend's id or name (give this or group)"`
	Group  string   `json:"group,omitempty" jsonschema:"the group's id or name (give this or friend)"`
	IDs    []string `json:"ids" jsonschema:"the expenses' ids (list_shared_expenses)"`
}

type addFriendIn struct {
	Name     string `json:"name,omitempty" jsonschema:"a new person without an account (a placeholder only the caller sees), by the name to call them"`
	Username string `json:"username,omitempty" jsonschema:"or a registered user's exact username: a friend request is sent (it accepts theirs when they asked first)"`
}

type updateFriendIn struct {
	Friend string `json:"friend" jsonschema:"the friend's id or name (get_splitting)"`
	Name   string `json:"name" jsonschema:"the new name (only for a placeholder the caller added)"`
}

type friendIn struct {
	Friend string `json:"friend" jsonschema:"the friend's id or name (get_splitting)"`
}

type saveGroupIn struct {
	Group    string   `json:"group,omitempty" jsonschema:"the group's id or name to change it; left out to make a new one"`
	Name     string   `json:"name,omitempty" jsonschema:"its name (needed for a new one)"`
	Members  []string `json:"members,omitempty" jsonschema:"everyone besides the caller, by name: friends, or new names, which become people without an account; a registered friend is invited. Left out, the members stay"`
	Archived *bool    `json:"archived,omitempty" jsonschema:"archive or unarchive it"`
}

type splitSettingsIn struct {
	Friend     string `json:"friend,omitempty" jsonschema:"the friend's id or name (give this or group)"`
	Group      string `json:"group,omitempty" jsonschema:"the group's id or name (give this or friend)"`
	AllowEdits *bool  `json:"allowEdits,omitempty" jsonschema:"for a friend with an account (可修改): whether they may change and delete the expenses the caller recorded; they say the same for theirs"`
	EditPolicy string `json:"editPolicy,omitempty" jsonschema:"for a group, set by its admin (可修改): who may change and delete its expenses, recorder (記錄者), recorder_admin (記錄者和管理者) or members (所有成員)"`
	Budget     string `json:"budget,omitempty" jsonschema:"the caller's budget it is recorded in (帳本), by id or name (list_budgets); its account moves there with an opening balance"`
}

type groupIn struct {
	Group string `json:"group" jsonschema:"the group's id or name (get_splitting)"`
}

type answerIn struct {
	From   string `json:"from,omitempty" jsonschema:"the user whose friend request it is, by display name or username (give this or group)"`
	Group  string `json:"group,omitempty" jsonschema:"the group whose invite it is, by name or id"`
	Accept bool   `json:"accept" jsonschema:"true accepts, false declines (or withdraws a request the caller sent)"`
}

func addSplittingTools(srv *mcp.Server, m *mcpCaller, tool func(name, title, description string) *mcp.Tool, write bool) {
	mcp.AddTool(srv, tool("list_invitations", "Friend requests and group invites",
		"The friend requests the caller sent and received, and the groups they are invited to and have not answered (with how many expenses already name them and what those leave them), to answer with answer_invitation."),
		answer(m.invitations))
	if !write {
		return
	}
	writes := func(name, title, description string, destructive bool) *mcp.Tool {
		return &mcp.Tool{Name: name, Title: title, Description: description, Annotations: &mcp.ToolAnnotations{
			DestructiveHint: &destructive, OpenWorldHint: new(false),
		}}
	}
	mcp.AddTool(srv, writes("settle_up", "Record a settlement",
		"Record money paid back between the caller and a friend, or between members of a group (還款, 結清): who paid, who received, how much, and the caller's account the money left or came into. Balances follow; get_splitting shows what is left.", false),
		answer(m.settleUp))
	mcp.AddTool(srv, writes("update_shared_expense", "Change a shared expense",
		"Change a shared expense or settlement with a friend or in a group, as its page does: date, total, payee, description, note, who paid, how it is divided (among some equally, or exact shares), the caller's account and category. What is left out stays. Only expenses the caller may change (editable in list_shared_expenses).", false),
		answer(m.updateShared))
	mcp.AddTool(srv, writes("delete_shared_expenses", "Delete shared expenses",
		"Delete shared expenses or settlements with a friend or in a group, and the transactions written for them. All are deleted or none.", true),
		answer(m.deleteShared))
	mcp.AddTool(srv, writes("add_friend", "Add a friend",
		"Add someone to split expenses with: a person without an account by name (only the caller sees them), or a registered user by username (a friend request is sent).", false),
		answer(m.addFriend))
	mcp.AddTool(srv, writes("rename_friend", "Rename a friend",
		"Rename a person without an account whom the caller added (registered users keep their own names).", false),
		answer(m.renameFriend))
	mcp.AddTool(srv, writes("remove_friend", "Remove a friend",
		"Remove a friend with whom the caller has no shared expenses or settlements.", true),
		answer(m.removeFriend))
	mcp.AddTool(srv, writes("save_group", "Make or change a group",
		"Make a group of the caller and some people, or change one: rename it, set its members (new names become people without an account; registered friends are invited), archive or unarchive it.", false),
		answer(m.saveGroup))
	mcp.AddTool(srv, writes("delete_group", "Delete a group",
		"Delete a group that has no shared expenses (archive it otherwise).", true),
		answer(m.deleteGroup))
	mcp.AddTool(srv, writes("set_split_settings", "Set who may change expenses and where they are recorded",
		"Set a friend's or group's settings, as the 分帳 page's 可修改 and 帳本 columns do: whether a friend may change the expenses the caller recorded, a group's rule for who may change its expenses (its admin only), and which of the caller's budgets the friend's or group's account is in. What is left out stays.", false),
		answer(m.splitSettings))
	mcp.AddTool(srv, writes("answer_invitation", "Answer a friend request or group invite",
		"Accept or decline a friend request or a group invite (list_invitations), or withdraw a request the caller sent. Accepting an invite writes the group's expenses that name the caller into their budget.", false),
		answer(m.answerInvitation))
}

func (m *mcpCaller) splitSettings(ctx context.Context, in splitSettingsIn) (any, error) {
	p, err := m.party(ctx, in.Friend, in.Group)
	if err != nil {
		return nil, err
	}
	id := p.friend
	if id == nil {
		id = p.group
	}
	batch := emptySplittingBatch()
	switch {
	case p.friend != nil && strings.TrimSpace(in.EditPolicy) != "":
		return nil, toolError{"editPolicy is a group's; for a friend give allowEdits"}
	case p.group != nil && in.AllowEdits != nil:
		return nil, toolError{"allowEdits is a friend's; for a group give editPolicy"}
	case in.AllowEdits != nil:
		batch.EditRules = append(batch.EditRules, api.EditRule{PartyId: *id, Allow: in.AllowEdits})
	case strings.TrimSpace(in.EditPolicy) != "":
		policy := api.EditPolicy(strings.TrimSpace(in.EditPolicy))
		if !policy.Valid() {
			return nil, toolError{"editPolicy is recorder, recorder_admin or members"}
		}
		batch.EditRules = append(batch.EditRules, api.EditRule{PartyId: *id, Policy: &policy})
	}
	if t := strings.TrimSpace(in.Budget); t != "" {
		var budgets []api.Budget
		if err := m.get(ctx, "/budgets", nil, &budgets); err != nil {
			return nil, err
		}
		i := slices.IndexFunc(budgets, func(b api.Budget) bool { return b.Id.String() == t || strings.EqualFold(b.Name, t) })
		if i < 0 {
			return nil, toolError{"no such budget: call list_budgets for the names"}
		}
		batch.Budgets = append(batch.Budgets, api.PartyBudget{PartyId: *id, BudgetId: &budgets[i].Id})
	}
	if len(batch.EditRules) == 0 && len(batch.Budgets) == 0 {
		return nil, toolError{"give allowEdits (a friend), editPolicy (a group) or budget"}
	}
	if _, err := m.splitting(ctx, batch); err != nil {
		return nil, err
	}
	return map[string]any{"saved": true}, nil
}

func emptySplittingBatch() api.SplittingBatch {
	return api.SplittingBatch{
		AcceptRequests: []uuid.UUID{}, Budgets: []api.PartyBudget{}, DeclineRequests: []uuid.UUID{},
		DeleteFriends: []uuid.UUID{}, DeleteGroups: []uuid.UUID{}, EditRules: []api.EditRule{},
		Friends: []api.FriendUpsert{}, Groups: []api.GroupUpsert{}, Invites: []api.InviteUpsert{},
		Merges: []api.PlaceholderSetting{}, Requests: []api.FriendRequestInput{}, RevokeInvites: []uuid.UUID{},
		RevokeShares: []uuid.UUID{}, Shares: []api.ShareUpsert{},
	}
}

func (m *mcpCaller) splitting(ctx context.Context, batch api.SplittingBatch) (api.SplittingBatchSaved, error) {
	var out api.SplittingBatchSaved
	return out, m.call(ctx, "POST", "/splitting/batch", nil, batch, &out)
}

func (m *mcpCaller) invitations(ctx context.Context, _ noIn) (any, error) {
	var requests []api.FriendRequest
	if err := m.get(ctx, "/friend-requests", nil, &requests); err != nil {
		return nil, err
	}
	var invites []api.GroupInvite
	if err := m.get(ctx, "/group-invites", nil, &invites); err != nil {
		return nil, err
	}
	return map[string]any{"friendRequests": requests, "groupInvites": invites}, nil
}

func (m *mcpCaller) saveExpenses(ctx context.Context, p party, batch api.SharedExpenseBatch) error {
	if batch.Upserts == nil {
		batch.Upserts = []api.SharedExpenseInput{}
	}
	if batch.Deletes == nil {
		batch.Deletes = []uuid.UUID{}
	}
	return m.call(ctx, "POST", p.path+"/expenses/batch", nil, batch, nil)
}

func (m *mcpCaller) settleUp(ctx context.Context, in settleIn) (any, error) {
	settles := strings.TrimSpace(in.Settles)
	if in.Amount < 0 || (in.Amount == 0 && settles == "") {
		return nil, toolError{"amount is what was paid back, more than 0"}
	}
	p, err := m.party(ctx, in.Friend, in.Group)
	if err != nil {
		return nil, err
	}
	date, err := parseDate(in.Date)
	if err != nil {
		return nil, err
	}
	payer := p.me.Id
	if strings.TrimSpace(in.PaidBy) != "" {
		if payer, err = p.find(in.PaidBy); err != nil {
			return nil, err
		}
	}
	var receiver uuid.UUID
	if strings.TrimSpace(in.To) != "" {
		if receiver, err = p.find(in.To); err != nil {
			return nil, err
		}
	}
	amount, description, account := in.Amount, strings.TrimSpace(in.Description), strings.TrimSpace(in.Account)
	var settled *uuid.UUID
	if settles != "" {
		// Paid back on one expense (ADR-158), as the page's 已還 does
		// (repaidTo and repaidPatch in split-lines.ts): to whoever paid it,
		// all that is still owed unless an amount is given, into the
		// account the caller paid it from when it comes back to them.
		list, err := m.partyExpenses(ctx, p)
		if err != nil {
			return nil, err
		}
		i := slices.IndexFunc(list, func(e api.SharedExpense) bool { return e.Id.String() == settles })
		if i < 0 {
			return nil, toolError{"no such expense: call list_shared_expenses for the ids"}
		}
		e := list[i]
		to, err := repaidTo(p, e, payer)
		if err != nil {
			return nil, err
		}
		if receiver != uuid.Nil && receiver != to {
			return nil, toolError{fmt.Sprintf("a repayment on an expense goes to who paid it, %s", p.name(to))}
		}
		receiver = to
		if amount == 0 {
			if amount = owingOn(list)[e.Id][payer].Left; amount == 0 {
				return nil, toolError{fmt.Sprintf("%s owes nothing more on this expense", p.name(payer))}
			}
		}
		if description == "" {
			what := strings.TrimSpace(e.Description)
			if what == "" {
				what = strings.TrimSpace(e.Payee)
			}
			description = "還款"
			if what != "" {
				// A description is at most 200 characters.
				description = string([]rune("還款：" + what)[:min(200, 3+len([]rune(what)))])
			}
		}
		if account == "" && receiver == p.me.Id && e.Mine.AccountId != nil {
			account = e.Mine.AccountId.String()
		}
		settled = &e.Id
	}
	if receiver == uuid.Nil {
		switch {
		case p.friend != nil && payer == p.me.Id:
			receiver = *p.friend
		case p.friend != nil:
			receiver = p.me.Id
		default:
			return nil, toolError{"say who received it (to)"}
		}
	}
	if receiver == payer {
		return nil, toolError{"a settlement is paid to someone else"}
	}
	if description == "" {
		description = "還款"
	}
	input := api.SharedExpenseInput{
		Id: uuid.New(), Kind: api.SharedKindSettlement, Date: date, Description: description, Total: amount,
		SplitMethod: api.Exact, Payers: []api.SharedPayer{{UserId: payer, Amount: amount}},
		Shares: []api.SharedShareInput{{UserId: receiver}}, Settles: settled,
	}
	if payer == p.me.Id || receiver == p.me.Id {
		if err := m.mySide(ctx, p, &input, true, false, account, ""); err != nil {
			if account == "" {
				return nil, toolError{"say which of your accounts the money left or came into (account)"}
			}
			return nil, err
		}
	}
	if err := m.saveExpenses(ctx, p, api.SharedExpenseBatch{Upserts: []api.SharedExpenseInput{input}}); err != nil {
		return nil, err
	}
	return map[string]any{"saved": true, "id": input.Id, "amount": amount, "note": "get_splitting shows the balances now"}, nil
}

// repaidTo is whom `member` pays back on an expense: the one who paid it
// (with a friend, the other one), as repaidTo in split-lines.ts.
func repaidTo(p party, e api.SharedExpense, member uuid.UUID) (uuid.UUID, error) {
	if e.Kind == api.SharedKindSettlement {
		return uuid.Nil, toolError{"settles names an expense, not a settlement"}
	}
	paidAll := len(e.Payers) == 1 && e.Payers[0].UserId == member
	if p.friend != nil {
		if paidAll {
			return uuid.Nil, toolError{fmt.Sprintf("%s paid all of it: it is the other one who pays back", p.name(member))}
		}
		if member == p.me.Id {
			return *p.friend, nil
		}
		return p.me.Id, nil
	}
	if len(e.Payers) != 1 {
		return uuid.Nil, toolError{"several paid this expense: record who paid whom without settles"}
	}
	if paidAll {
		return uuid.Nil, toolError{fmt.Sprintf("%s paid it: it is the others who pay back", p.name(member))}
	}
	return e.Payers[0].UserId, nil
}

// owing is what a member still owes on an expense (ADR-163).
type owing struct {
	Owed   int64 `json:"owed"`
	Repaid int64 `json:"repaid"`
	Left   int64 `json:"left"`
}

// owingOn is what each member still owes on each expense, by expense and
// member: their share less what they paid, less what was paid back on that
// expense (settlements naming it). Repayments naming no expense only move
// the balance. Kept in step with owingOn in the web app's split-lines.ts.
func owingOn(list []api.SharedExpense) map[uuid.UUID]map[uuid.UUID]owing {
	type key struct{ expense, member uuid.UUID }
	repaid := map[key]int64{}
	for _, e := range list {
		if e.Kind == api.SharedKindSettlement && e.Settles != nil && len(e.Payers) == 1 {
			repaid[key{*e.Settles, e.Payers[0].UserId}] += e.Total
		}
	}
	out := map[uuid.UUID]map[uuid.UUID]owing{}
	for _, e := range list {
		if e.Kind == api.SharedKindSettlement {
			continue
		}
		net := map[uuid.UUID]int64{}
		for _, s := range e.Shares {
			net[s.UserId] += s.Amount
		}
		for _, x := range e.Payers {
			net[x.UserId] -= x.Amount
		}
		for member, owed := range net {
			if owed <= 0 {
				continue
			}
			r := repaid[key{e.Id, member}]
			if out[e.Id] == nil {
				out[e.Id] = map[uuid.UUID]owing{}
			}
			out[e.Id][member] = owing{Owed: owed, Repaid: r, Left: max(0, owed-r)}
		}
	}
	return out
}

// partyExpenses is every expense and settlement with a friend or in a group.
func (m *mcpCaller) partyExpenses(ctx context.Context, p party) ([]api.SharedExpense, error) {
	var list struct {
		Expenses []api.SharedExpense `json:"expenses"`
	}
	return list.Expenses, m.get(ctx, p.path+"/expenses", nil, &list)
}

// sharedExpense finds one expense of a friend or group.
func (m *mcpCaller) sharedExpense(ctx context.Context, p party, text string) (api.SharedExpense, error) {
	id, err := parseID(text, "expense")
	if err != nil {
		return api.SharedExpense{}, err
	}
	list, err := m.partyExpenses(ctx, p)
	if err != nil {
		return api.SharedExpense{}, err
	}
	for _, e := range list {
		if e.Id == id {
			return e, nil
		}
	}
	return api.SharedExpense{}, toolError{"no such expense: call list_shared_expenses for the ids"}
}

func (m *mcpCaller) updateShared(ctx context.Context, in updateSharedIn) (any, error) {
	p, err := m.party(ctx, in.Friend, in.Group)
	if err != nil {
		return nil, err
	}
	e, err := m.sharedExpense(ctx, p, in.ID)
	if err != nil {
		return nil, err
	}
	if !e.Editable {
		return nil, toolError{"you may not change this expense: who recorded it decides"}
	}
	input := api.SharedExpenseInput{
		Id: e.Id, Kind: e.Kind, Date: e.Date, Description: e.Description, Note: e.Note, Total: e.Total,
		Foreign: e.Foreign, SplitMethod: e.SplitMethod, Payers: e.Payers, Settles: e.Settles,
		AccountId: e.Mine.AccountId, CategoryId: e.Mine.CategoryId,
	}
	if e.Payee != "" {
		payee := e.Payee
		input.Payee = &payee
	}
	for _, s := range e.Shares {
		share := api.SharedShareInput{UserId: s.UserId, Weight: s.Weight}
		if e.SplitMethod == api.Exact {
			amount := s.Amount
			share.Amount = &amount
		}
		input.Shares = append(input.Shares, share)
	}
	if in.Date != nil {
		if input.Date, err = parseDate(*in.Date); err != nil {
			return nil, err
		}
	}
	if in.Payee != nil {
		payee := strings.TrimSpace(*in.Payee)
		input.Payee = &payee
	}
	if in.Description != nil {
		input.Description = strings.TrimSpace(*in.Description)
	}
	if in.Note != nil {
		input.Note = strings.TrimSpace(*in.Note)
	}
	if in.Total != nil {
		if *in.Total <= 0 {
			return nil, toolError{"total is more than 0"}
		}
		input.Total = *in.Total
		input.Foreign = nil
		if len(input.Payers) == 1 {
			input.Payers = []api.SharedPayer{{UserId: input.Payers[0].UserId, Amount: input.Total}}
		} else if strings.TrimSpace(in.PaidBy) == "" {
			return nil, toolError{"several paid it: say who paid the new total (paidBy)"}
		}
		if e.SplitMethod == api.Exact && e.Kind == api.SharedKindExpense && len(in.Shares) == 0 && len(in.Among) == 0 {
			return nil, toolError{"it is divided in exact shares: give the new shares"}
		}
		if e.Kind == api.SharedKindSettlement {
			for i := range input.Shares {
				input.Shares[i].Amount = nil
			}
		}
	}
	if strings.TrimSpace(in.PaidBy) != "" {
		payer, err := p.find(in.PaidBy)
		if err != nil {
			return nil, err
		}
		input.Payers = []api.SharedPayer{{UserId: payer, Amount: input.Total}}
	}
	paid := slices.ContainsFunc(input.Payers, func(x api.SharedPayer) bool { return x.UserId == p.me.Id })
	mine := slices.ContainsFunc(e.Shares, func(s api.SharedShare) bool { return s.UserId == p.me.Id && s.Amount != 0 })
	if e.Kind == api.SharedKindExpense && (len(in.Among) > 0 || len(in.Shares) > 0) {
		if mine, err = p.divide(&input, in.Among, in.Shares); err != nil {
			return nil, err
		}
	}
	if e.Kind == api.SharedKindSettlement {
		mine = false
		paid = paid || slices.ContainsFunc(e.Shares, func(s api.SharedShare) bool { return s.UserId == p.me.Id && s.Amount != 0 })
	}
	// What was given, or what the expense had.
	account, category := strings.TrimSpace(in.Account), strings.TrimSpace(in.Category)
	keepAccount, keepCategory := input.AccountId, input.CategoryId
	if account == "" && keepAccount != nil {
		account = keepAccount.String()
	}
	if category == "" && keepCategory != nil {
		category = keepCategory.String()
	}
	if err := m.mySide(ctx, p, &input, paid, mine, account, category); err != nil {
		return nil, err
	}
	if err := m.saveExpenses(ctx, p, api.SharedExpenseBatch{Upserts: []api.SharedExpenseInput{input}}); err != nil {
		return nil, err
	}
	return map[string]any{"saved": true, "id": input.Id, "note": "see list_shared_expenses for how it is divided now"}, nil
}

func (m *mcpCaller) deleteShared(ctx context.Context, in deleteSharedIn) (any, error) {
	if len(in.IDs) == 0 {
		return nil, toolError{"give the ids of the expenses to delete"}
	}
	p, err := m.party(ctx, in.Friend, in.Group)
	if err != nil {
		return nil, err
	}
	batch := api.SharedExpenseBatch{}
	for _, text := range in.IDs {
		e, err := m.sharedExpense(ctx, p, text)
		if err != nil {
			return nil, err
		}
		if !e.Editable {
			return nil, toolError{fmt.Sprintf("you may not delete %s: who recorded it decides; nothing was deleted", e.Id)}
		}
		batch.Deletes = append(batch.Deletes, e.Id)
	}
	if err := m.saveExpenses(ctx, p, batch); err != nil {
		return nil, err
	}
	return map[string]any{"deleted": len(batch.Deletes)}, nil
}

// friend finds one of the caller's friends by id or name.
func (m *mcpCaller) friend(ctx context.Context, text string) (api.Friend, error) {
	var friends []api.Friend
	if err := m.get(ctx, "/friends", nil, &friends); err != nil {
		return api.Friend{}, err
	}
	text = strings.TrimSpace(text)
	var found []api.Friend
	for _, f := range friends {
		if f.Id.String() == text {
			return f, nil
		}
		if strings.EqualFold(f.DisplayName, text) {
			found = append(found, f)
		}
	}
	switch len(found) {
	case 1:
		return found[0], nil
	case 0:
		return api.Friend{}, toolError{fmt.Sprintf("no friend is called %q: call get_splitting for their names", text)}
	}
	return api.Friend{}, toolError{fmt.Sprintf("%d friends are called %q: give the id", len(found), text)}
}

func (m *mcpCaller) addFriend(ctx context.Context, in addFriendIn) (any, error) {
	name, username := strings.TrimSpace(in.Name), strings.TrimSpace(in.Username)
	batch := emptySplittingBatch()
	switch {
	case name != "" && username == "":
		batch.Friends = append(batch.Friends, api.FriendUpsert{Id: uuid.New(), DisplayName: name})
	case username != "" && name == "":
		batch.Requests = append(batch.Requests, api.FriendRequestInput{Id: uuid.New(), Username: username})
	default:
		return nil, toolError{"give name (a person without an account) or username (a registered user), one of them"}
	}
	out, err := m.splitting(ctx, batch)
	if err != nil {
		return nil, err
	}
	if username != "" {
		return map[string]any{"requested": out.Requested, "accepted": out.Accepted}, nil
	}
	return map[string]any{"added": name, "id": batch.Friends[0].Id}, nil
}

func (m *mcpCaller) renameFriend(ctx context.Context, in updateFriendIn) (any, error) {
	f, err := m.friend(ctx, in.Friend)
	if err != nil {
		return nil, err
	}
	if !f.Placeholder || !f.Mine {
		return nil, toolError{"only a person without an account whom you added can be renamed"}
	}
	batch := emptySplittingBatch()
	batch.Friends = append(batch.Friends, api.FriendUpsert{Id: f.Id, DisplayName: strings.TrimSpace(in.Name)})
	if _, err := m.splitting(ctx, batch); err != nil {
		return nil, err
	}
	return map[string]any{"renamed": f.DisplayName, "to": strings.TrimSpace(in.Name)}, nil
}

func (m *mcpCaller) removeFriend(ctx context.Context, in friendIn) (any, error) {
	f, err := m.friend(ctx, in.Friend)
	if err != nil {
		return nil, err
	}
	if f.ExpenseCount > 0 {
		return nil, toolError{fmt.Sprintf("%s has %d shared expenses or settlements with you: they stay", f.DisplayName, f.ExpenseCount)}
	}
	batch := emptySplittingBatch()
	batch.DeleteFriends = append(batch.DeleteFriends, f.Id)
	if _, err := m.splitting(ctx, batch); err != nil {
		return nil, err
	}
	return map[string]any{"removed": f.DisplayName}, nil
}

// group finds one of the caller's groups by id or name.
func (m *mcpCaller) group(ctx context.Context, text string) (api.Group, error) {
	var groups []api.Group
	if err := m.get(ctx, "/groups", nil, &groups); err != nil {
		return api.Group{}, err
	}
	text = strings.TrimSpace(text)
	for _, g := range groups {
		if g.Id.String() == text || strings.EqualFold(g.Name, text) {
			return g, nil
		}
	}
	return api.Group{}, toolError{fmt.Sprintf("no group is called %q: call get_splitting for their names", text)}
}

func (m *mcpCaller) saveGroup(ctx context.Context, in saveGroupIn) (any, error) {
	batch := emptySplittingBatch()
	upsert := api.GroupUpsert{Id: uuid.New(), Members: []uuid.UUID{}}
	var me api.CurrentUser
	if err := m.get(ctx, "/me", nil, &me); err != nil {
		return nil, err
	}
	// People the caller can name: their friends, and the members of their
	// groups.
	var friends []api.Friend
	if err := m.get(ctx, "/friends", nil, &friends); err != nil {
		return nil, err
	}
	var groups []api.Group
	if err := m.get(ctx, "/groups", nil, &groups); err != nil {
		return nil, err
	}
	known := map[string][]uuid.UUID{}
	addKnown := func(id uuid.UUID, name string) {
		key := strings.ToLower(strings.TrimSpace(name))
		if id != me.Id && !slices.Contains(known[key], id) {
			known[key] = append(known[key], id)
		}
	}
	for _, f := range friends {
		addKnown(f.Id, f.DisplayName)
	}
	for _, g := range groups {
		for _, mem := range g.Members {
			addKnown(mem.UserId, mem.DisplayName)
		}
	}
	if t := strings.TrimSpace(in.Group); t != "" {
		g, err := m.group(ctx, t)
		if err != nil {
			return nil, err
		}
		upsert = api.GroupUpsert{Id: g.Id, Name: g.Name, Archived: g.Archived, Members: []uuid.UUID{}}
		for _, mem := range g.Members {
			if mem.UserId != me.Id {
				upsert.Members = append(upsert.Members, mem.UserId)
			}
		}
	} else if strings.TrimSpace(in.Name) == "" {
		return nil, toolError{"a new group needs its name"}
	}
	if strings.TrimSpace(in.Name) != "" {
		upsert.Name = strings.TrimSpace(in.Name)
	}
	if in.Archived != nil {
		upsert.Archived = *in.Archived
	}
	var added []string
	if in.Members != nil {
		upsert.Members = []uuid.UUID{}
		for _, name := range in.Members {
			name = strings.TrimSpace(name)
			if name == "" {
				continue
			}
			ids := known[strings.ToLower(name)]
			if id, err := uuid.Parse(name); err == nil {
				ids = []uuid.UUID{id}
			}
			switch len(ids) {
			case 0:
				// A new person, only a member of the group.
				id := uuid.New()
				batch.Friends = append(batch.Friends, api.FriendUpsert{Id: id, DisplayName: name, Friend: new(false)})
				upsert.Members = append(upsert.Members, id)
				added = append(added, name)
			case 1:
				if !slices.Contains(upsert.Members, ids[0]) {
					upsert.Members = append(upsert.Members, ids[0])
				}
			default:
				return nil, toolError{fmt.Sprintf("%d people are called %q: give the id", len(ids), name)}
			}
		}
	}
	batch.Groups = append(batch.Groups, upsert)
	if _, err := m.splitting(ctx, batch); err != nil {
		return nil, err
	}
	out := map[string]any{"saved": upsert.Name, "id": upsert.Id}
	if len(added) > 0 {
		out["newPeople"] = added
	}
	return out, nil
}

func (m *mcpCaller) deleteGroup(ctx context.Context, in groupIn) (any, error) {
	g, err := m.group(ctx, in.Group)
	if err != nil {
		return nil, err
	}
	if g.ExpenseCount > 0 {
		return nil, toolError{fmt.Sprintf("%s has %d shared expenses: archive it instead (save_group with archived)", g.Name, g.ExpenseCount)}
	}
	batch := emptySplittingBatch()
	batch.DeleteGroups = append(batch.DeleteGroups, g.Id)
	if _, err := m.splitting(ctx, batch); err != nil {
		return nil, err
	}
	return map[string]any{"deleted": g.Name}, nil
}

func (m *mcpCaller) answerInvitation(ctx context.Context, in answerIn) (any, error) {
	var id uuid.UUID
	switch from, group := strings.TrimSpace(in.From), strings.TrimSpace(in.Group); {
	case from != "" && group == "":
		var requests []api.FriendRequest
		if err := m.get(ctx, "/friend-requests", nil, &requests); err != nil {
			return nil, err
		}
		for _, r := range requests {
			if r.UserId.String() == from || strings.EqualFold(r.Username, from) || strings.EqualFold(r.DisplayName, from) {
				if in.Accept && !r.Incoming {
					return nil, toolError{"you sent this request: they accept it"}
				}
				id = r.UserId
			}
		}
		if id == uuid.Nil {
			return nil, toolError{"no friend request from or to them: call list_invitations"}
		}
	case group != "" && from == "":
		var invites []api.GroupInvite
		if err := m.get(ctx, "/group-invites", nil, &invites); err != nil {
			return nil, err
		}
		for _, inv := range invites {
			if inv.GroupId.String() == group || strings.EqualFold(inv.Name, group) {
				id = inv.GroupId
			}
		}
		if id == uuid.Nil {
			return nil, toolError{"no invite to that group: call list_invitations"}
		}
	default:
		return nil, toolError{"give from (a friend request) or group (a group invite), one of them"}
	}
	batch := emptySplittingBatch()
	if in.Accept {
		batch.AcceptRequests = append(batch.AcceptRequests, id)
	} else {
		batch.DeclineRequests = append(batch.DeclineRequests, id)
	}
	out, err := m.splitting(ctx, batch)
	if err != nil {
		return nil, err
	}
	return map[string]any{"accepted": out.Accepted, "declined": out.Declined}, nil
}
