package ledger

import (
	"context"
	"fmt"
	"math/big"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"factual/apps/api/internal/api"
	"factual/apps/api/internal/domain/ledger/internal/db"
	"factual/apps/api/internal/shared/reqctx"
)

// Shared expenses between the caller and one friend (M12, ADR-034..036,
// ADR-106) or among a group's members (M13, ADR-037, ADR-115). The expense
// lives outside any budget; the caller's side is one transaction in their
// default budget, on the friend or group account, written again from the
// expense whenever it is saved:
//
//	their share      (friend account, category, -share)
//	what they paid   (paying account, -paid) + (friend account, +paid)
//	a settlement     (friend account, paid - share) + (account, share - paid)
//
// so the account's balance is what the friend (or the group) owes them. An
// expense that does not involve the caller leaves them nothing.

const (
	maxDescriptionLen = 200
	maxSharedNoteLen  = 1000
)

func (h *Handlers) ListFriendExpenses(ctx context.Context, req api.ListFriendExpensesRequestObject) (api.ListFriendExpensesResponseObject, error) {
	caller := reqctx.Caller(ctx).UserID
	f, err := h.s.friend(ctx, caller, req.FriendId)
	if err != nil {
		return nil, err
	}
	rows, err := h.s.q.ListFriendExpenses(ctx, db.ListFriendExpensesParams{UserID: caller, FriendID: f.Id})
	if err != nil {
		return nil, err
	}
	out, err := h.s.expensesResponse(ctx, f.BudgetId, rows, friendEditor(caller, f))
	if err != nil {
		return nil, err
	}
	return api.ListFriendExpenses200JSONResponse{Friend: f, Expenses: out}, nil
}

// expensesResponse is the expenses with their payers and shares, and the
// caller's side in their budget. Shares come by user id, not in the order
// they were divided in: the browser always sends them in member order.
func (s *Service) expensesResponse(ctx context.Context, budgetID *uuid.UUID, rows []db.ListFriendExpensesRow, canEdit func(uuid.UUID) bool) ([]api.SharedExpense, error) {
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
	mine := map[uuid.UUID]*api.MySide{}
	if budgetID != nil {
		entries, err := s.q.ListMySharedEntries(ctx, db.ListMySharedEntriesParams{BudgetID: *budgetID, Ids: ids})
		if err != nil {
			return nil, err
		}
		for _, e := range entries {
			m := mine[e.SharedExpenseID.UUID]
			if m == nil {
				m = &api.MySide{TransactionId: &e.TransactionID}
				mine[e.SharedExpenseID.UUID] = m
			}
			switch {
			case e.AccountKind != db.AccountKindFriend:
				m.AccountId = &e.AccountID
			case e.CategoryID.Valid:
				m.CategoryId = &e.CategoryID.UUID
			}
		}
	}

	out := make([]api.SharedExpense, 0, len(rows))
	byID := make(map[uuid.UUID]int, len(rows))
	for i, r := range rows {
		x := api.SharedExpense{
			Id: r.ID, Kind: api.SharedKind(r.Kind), Date: openapi_types.Date{Time: r.Date},
			Payee: r.Payee, Description: r.Description, Note: r.Note, Currency: r.Currency, Total: r.TotalAmount,
			SplitMethod: api.SplitMethod(r.SplitMethod), RecordedBy: r.CreatedBy,
			Payers: []api.SharedPayer{}, Shares: []api.SharedShare{}, Editable: canEdit(r.CreatedBy),
		}
		if r.UpdatedBy.Valid && r.UpdatedBy.UUID != r.CreatedBy {
			x.UpdatedBy = &r.UpdatedBy.UUID
		}
		if r.Settles.Valid {
			x.Settles = &r.Settles.UUID
		}
		if r.OrigCurrency.Valid {
			fx := &api.ForeignAmount{Currency: r.OrigCurrency.String, Amount: r.OrigAmount.Int64}
			if v, err := r.FxRate.Value(); err == nil && v != nil {
				s := fmt.Sprint(v)
				fx.Rate = &s
			}
			x.Foreign = fx
		}
		if m := mine[r.ID]; m != nil {
			x.Mine = *m
		}
		out = append(out, x)
		byID[r.ID] = i
	}
	for _, p := range payers {
		x := &out[byID[p.ExpenseID]]
		x.Payers = append(x.Payers, api.SharedPayer{UserId: p.UserID, Amount: p.Amount})
	}
	for _, s := range shares {
		x := &out[byID[s.ExpenseID]]
		share := api.SharedShare{UserId: s.UserID, Amount: s.Amount}
		if w, err := s.Weight.Float64Value(); err == nil && w.Valid {
			share.Weight = &w.Float64
		}
		x.Shares = append(x.Shares, share)
	}
	return out, nil
}

// expensePlan is a valid upsert worked out: what to store and the caller's
// transaction.
type expensePlan struct {
	in      api.SharedExpenseInput
	method  db.SplitMethod
	foreign *api.ForeignAmount
	payers  []db.CreateExpensePayerParams
	shares  []db.CreateExpenseShareParams
	paid    int64 // by the caller
	share   int64 // the caller's
}

func (h *Handlers) SaveFriendExpenses(ctx context.Context, req api.SaveFriendExpensesRequestObject) (api.SaveFriendExpensesResponseObject, error) {
	caller := reqctx.Caller(ctx).UserID
	f, err := h.s.friend(ctx, caller, req.FriendId)
	if err != nil {
		return nil, err
	}
	budget, err := h.s.partyBudget(ctx, caller, partyKey{friend: f.Id})
	if err != nil {
		return nil, err
	}
	saved, probs, err := h.s.saveExpenses(ctx, caller, budget, h.s.friendPlace(ctx, caller, f, budget), *req.Body)
	if err != nil {
		return nil, err
	}
	if len(probs) > 0 {
		return api.SaveFriendExpenses422JSONResponse{Errors: probs}, nil
	}
	return api.SaveFriendExpenses200JSONResponse(saved), nil
}

// friendPlace is where expenses with a friend are saved; budget is the one
// the caller's side with them is recorded in.
func (s *Service) friendPlace(ctx context.Context, caller uuid.UUID, f api.Friend, budget db.GetSplittingBudgetRow) expensePlace {
	return expensePlace{
		where:   "你們的分帳",
		canEdit: friendEditor(caller, f),
		scope:   splitScope{members: map[uuid.UUID]bool{caller: true, f.Id: true}, friend: f.Id},
		heads: func(ids []uuid.UUID) (map[uuid.UUID]expenseHead, error) {
			rows, err := s.q.GetExpenseHeads(ctx, db.GetExpenseHeadsParams{UserID: caller, FriendID: f.Id, Ids: ids})
			if err != nil {
				return nil, err
			}
			out := make(map[uuid.UUID]expenseHead, len(rows))
			for _, x := range rows {
				out[x.ID] = expenseHead{createdBy: x.CreatedBy, deleted: x.Deleted, kind: x.Kind, here: !x.GroupID.Valid && x.WithUser && x.WithFriend}
			}
			return out, nil
		},
		account: func(q *db.Queries) (uuid.UUID, error) { return s.ensureFriendAccount(ctx, q, budget.ID, f) },
	}
}

// expensePlace is where a batch of shared expenses is saved: with a friend
// or in a group.
type expensePlace struct {
	scope splitScope
	// where the expenses are, as a notification says it.
	where string
	// canEdit says whether the caller may change an expense its recorder
	// recorded (ADR-128).
	canEdit func(recorder uuid.UUID) bool
	group   uuid.NullUUID
	// heads reports the expenses of the ids that already exist.
	heads func(ids []uuid.UUID) (map[uuid.UUID]expenseHead, error)
	// account is the friend or group account, created when missing.
	account func(q *db.Queries) (uuid.UUID, error)
}

// expenseHead is what the batch needs to know about an existing expense.
type expenseHead struct {
	createdBy uuid.UUID
	kind      db.SharedKind
	// here: it belongs to this friend or group.
	here, deleted bool
}

// saveExpenses applies a batch of upserts and deletes in one database
// transaction, or reports the problems of each expense and saves nothing.
func (s *Service) saveExpenses(ctx context.Context, caller uuid.UUID, budget db.GetSplittingBudgetRow, place expensePlace, b api.SharedExpenseBatch) (api.SharedExpenseBatchSaved, problems, error) {
	var saved api.SharedExpenseBatchSaved
	work, probs, err := s.checkExpenses(ctx, caller, budget, place, b)
	if err != nil || len(probs) > 0 {
		return saved, probs, err
	}
	err = s.inTx(ctx, func(q *db.Queries) error {
		var err error
		saved, err = s.writeExpenses(ctx, q, caller, budget, place, work)
		return err
	})
	if isUniqueViolation(err) {
		return saved, nil, nameTaken()
	}
	if err == nil && (saved.Upserted > 0 || saved.Deleted > 0) {
		s.notifyExpenses(ctx, caller, place, work.plans, int(saved.Deleted))
	}
	return saved, nil, err
}

// expenseWork is a batch of a friend's or group's expenses checked and
// ready to write.
type expenseWork struct {
	plans   []expensePlan
	deletes []uuid.UUID
}

// checkExpenses checks a batch of upserts and deletes, reporting the
// problems of each expense; nothing is written.
func (s *Service) checkExpenses(ctx context.Context, caller uuid.UUID, budget db.GetSplittingBudgetRow, place expensePlace, b api.SharedExpenseBatch) (expenseWork, problems, error) {
	var work expenseWork
	accounts, err := s.q.ListAccountRefs(ctx, budget.ID)
	if err != nil {
		return work, nil, err
	}
	paysFrom := map[uuid.UUID]bool{}
	known := map[uuid.UUID]bool{}
	for _, a := range accounts {
		if a.ByHand {
			known[a.ID] = true
			paysFrom[a.ID] = a.OnBudget && !a.Closed
		}
	}
	cats, err := s.q.ListCategoryRefs(ctx, budget.ID)
	if err != nil {
		return work, nil, err
	}
	isCategory := map[uuid.UUID]bool{}
	for _, c := range cats {
		isCategory[c.ID] = !c.IsSystem
	}

	ids := make([]uuid.UUID, 0, len(b.Upserts)+len(b.Deletes))
	for _, u := range b.Upserts {
		ids = append(ids, u.Id)
	}
	ids = append(ids, b.Deletes...)
	// The expenses settlements say they repay (ADR-158).
	upserting := make(map[uuid.UUID]api.SharedKind, len(b.Upserts))
	for _, u := range b.Upserts {
		upserting[u.Id] = u.Kind
		if u.Settles != nil {
			ids = append(ids, *u.Settles)
		}
	}
	head, err := place.heads(ids)
	if err != nil {
		return work, nil, err
	}
	// An existing expense must be this friend's or group's, not deleted, and
	// the caller's to change (ADR-106: only the recorder edits).
	checkHead := func(p *problems, id uuid.UUID) bool {
		x, ok := head[id]
		if !ok {
			return true
		}
		if !x.here || x.deleted {
			p.add(id, "", "not_found", "shared expense not found")
			return false
		}
		if !place.canEdit(x.createdBy) {
			p.add(id, "", "not_allowed", "you may not change this shared expense")
			return false
		}
		return true
	}

	var probs problems
	plans := make([]expensePlan, 0, len(b.Upserts))
	seen := make(map[uuid.UUID]bool, len(ids))
	for _, u := range b.Upserts {
		if seen[u.Id] {
			probs.add(u.Id, "", "duplicate_id", "the expense appears twice in the batch")
			continue
		}
		seen[u.Id] = true
		if !checkHead(&probs, u.Id) {
			continue
		}
		plan, ok := planExpense(&probs, u, caller, place.scope, budget.Currency)
		if !ok {
			continue
		}
		// A settlement may repay an expense of this friend or group, saved
		// already or in this batch (ADR-158).
		if t := u.Settles; t != nil {
			x, saved := head[*t]
			kind, sent := upserting[*t]
			switch {
			case u.Kind != api.SharedKindSettlement:
				probs.add(u.Id, "split", "invalid_settles", "only a settlement repays an expense")
				continue
			case sent && kind != api.SharedKindExpense,
				!sent && (!saved || !x.here || x.deleted || x.kind != db.SharedKindExpense):
				probs.add(u.Id, "split", "invalid_settles", "the expense it repays is not one of these")
				continue
			}
		}
		// The caller says which account when money moves on their side.
		owes := plan.paid != 0 || (plan.in.Kind == api.SharedKindSettlement && plan.share != 0)
		switch {
		case owes && u.AccountId == nil:
			probs.add(u.Id, "account", "account_required", "say which account paid or was paid")
			continue
		case owes && !known[*u.AccountId]:
			probs.add(u.Id, "account", "unknown_account", "the account does not exist in this budget")
			continue
		case owes && !paysFrom[*u.AccountId]:
			probs.add(u.Id, "account", "account_not_on_budget", "pay from an open account on the budget")
			continue
		}
		if plan.in.Kind == api.SharedKindExpense && plan.share > 0 {
			if u.CategoryId == nil {
				probs.add(u.Id, "category", "category_required", "your share needs a category")
				continue
			}
			if !isCategory[*u.CategoryId] {
				probs.add(u.Id, "category", "unknown_category", "the category does not exist in this budget")
				continue
			}
		}
		plans = append(plans, plan)
	}
	for _, id := range b.Deletes {
		if seen[id] {
			probs.add(id, "", "duplicate_id", "the expense is both saved and deleted")
			continue
		}
		seen[id] = true
		if _, ok := head[id]; ok {
			checkHead(&probs, id)
		}
	}
	return expenseWork{plans: plans, deletes: b.Deletes}, probs, nil
}

// writeExpenses writes a checked batch in the database transaction of q:
// the deletes, then each expense with every participant's transaction.
func (s *Service) writeExpenses(ctx context.Context, q *db.Queries, caller uuid.UUID, budget db.GetSplittingBudgetRow, place expensePlace, work expenseWork) (api.SharedExpenseBatchSaved, error) {
	var saved api.SharedExpenseBatchSaved
	units := MinorUnits(budget.Currency)
	for _, id := range work.deletes {
		n, err := q.SoftDeleteSharedExpense(ctx, db.SoftDeleteSharedExpenseParams{ID: id, UpdatedBy: uuid.NullUUID{UUID: caller, Valid: true}})
		if err != nil {
			return saved, err
		}
		saved.Deleted += int32(n)
		if n == 0 {
			continue
		}
		// Every participant's transaction goes with it.
		if err := q.DeleteAllSharedTransactions(ctx, uuid.NullUUID{UUID: id, Valid: true}); err != nil {
			return saved, err
		}
	}
	if len(work.plans) == 0 {
		return saved, s.syncAll(ctx, q, caller, place.scope)
	}
	account, err := place.account(q)
	if err != nil {
		return saved, err
	}
	w, err := s.newSides(ctx, q, caller, budget, account, place.group, work.plans)
	if err != nil {
		return saved, err
	}
	for _, p := range work.plans {
		u := p.in
		row := db.UpsertSharedExpenseParams{
			ID: u.Id, Kind: db.SharedKind(u.Kind), GroupID: place.group, Date: u.Date.Time,
			Description: strings.TrimSpace(u.Description), Payee: payeeIn(u), Note: strings.TrimSpace(u.Note),
			Currency: budget.Currency, TotalAmount: u.Total, SplitMethod: p.method, CreatedBy: caller,
		}
		if u.Settles != nil {
			row.Settles = uuid.NullUUID{UUID: *u.Settles, Valid: true}
		}
		if hint := w.hintOf(p); hint != "" {
			row.CategoryHint = pgtype.Text{String: hint, Valid: true}
		}
		if p.foreign != nil {
			row.OrigCurrency = pgtype.Text{String: p.foreign.Currency, Valid: true}
			row.OrigAmount = pgtype.Int8{Int64: p.foreign.Amount, Valid: true}
			if err := row.FxRate.Scan(fxRate(u.Total, units, p.foreign.Amount, MinorUnits(p.foreign.Currency))); err != nil {
				return saved, err
			}
		}
		if err := q.UpsertSharedExpense(ctx, row); err != nil {
			return saved, err
		}
		if err := q.DeleteExpensePayers(ctx, u.Id); err != nil {
			return saved, err
		}
		if err := q.DeleteExpenseShares(ctx, u.Id); err != nil {
			return saved, err
		}
		for _, x := range p.payers {
			if err := q.CreateExpensePayer(ctx, x); err != nil {
				return saved, err
			}
		}
		for _, x := range p.shares {
			if err := q.CreateExpenseShare(ctx, x); err != nil {
				return saved, err
			}
		}
		if err := w.write(ctx, p); err != nil {
			return saved, err
		}
		saved.Upserted++
	}
	return saved, s.syncAll(ctx, q, caller, place.scope)
}

// notifyExpenses tells the other registered people of the friend or group
// what the caller saved (M15).
func (s *Service) notifyExpenses(ctx context.Context, caller uuid.UUID, place expensePlace, plans []expensePlan, deleted int) {
	ids := make([]uuid.UUID, 0, len(place.scope.members))
	for id := range place.scope.members {
		if id != caller {
			ids = append(ids, id)
		}
	}
	users, err := s.q.ListRegisteredIDs(ctx, ids)
	if err != nil || len(users) == 0 {
		return
	}
	names := make([]string, 0, len(plans))
	for _, p := range plans {
		names = append(names, "「"+expenseLabel(p.in)+"」")
	}
	s.notify(ctx, users, "expenses", expensesText(reqctx.Caller(ctx).DisplayName, place.where, names, deleted))
}

// splitScope is who may take part in an expense.
type splitScope struct {
	members map[uuid.UUID]bool
	// friend is set for an expense with a friend: the two always have a
	// share each, and a settlement's receiver may be left to be the other.
	friend uuid.UUID
}

func (sc splitScope) withFriend() bool { return sc.friend != uuid.Nil }

// planExpense checks an upsert and works out its payers and shares among
// the scope's members, dividing in the order the shares are given.
func planExpense(p *problems, u api.SharedExpenseInput, caller uuid.UUID, scope splitScope, currency string) (expensePlan, bool) {
	plan := expensePlan{in: u, method: db.SplitMethod(u.SplitMethod)}
	n := len(*p)
	desc := strings.TrimSpace(u.Description)
	payee := payeeIn(u)
	switch {
	// An expense says whom it was paid to, what it was, or both (ADR-162).
	case desc == "" && (payee == "" || u.Kind == api.SharedKindSettlement):
		p.add(u.Id, "description", "description_required", "say what the expense was")
	case utf8.RuneCountInString(desc) > maxDescriptionLen:
		p.add(u.Id, "description", "too_long", fmt.Sprintf("a description is at most %d characters", maxDescriptionLen))
	}
	if utf8.RuneCountInString(payee) > maxPayeeLen {
		p.add(u.Id, "payee", "too_long", fmt.Sprintf("a payee is at most %d characters", maxPayeeLen))
	}
	if utf8.RuneCountInString(u.Note) > maxSharedNoteLen {
		p.add(u.Id, "note", "too_long", fmt.Sprintf("a note is at most %d characters", maxSharedNoteLen))
	}
	if u.Total <= 0 {
		p.add(u.Id, "amount", "invalid_amount", "the total must be more than zero")
	}
	if u.Kind != api.SharedKindExpense && u.Kind != api.SharedKindSettlement {
		p.add(u.Id, "kind", "invalid_kind", "an expense or a settlement")
	}
	if !plan.method.Valid() {
		p.add(u.Id, "shares", "invalid_split", "unknown split method")
	}
	if f := u.Foreign; f != nil && f.Currency != currency {
		plan.foreign = f
	}
	if len(*p) > n {
		return plan, false
	}

	var paid int64
	payers := map[uuid.UUID]bool{}
	for _, x := range u.Payers {
		if !scope.members[x.UserId] || payers[x.UserId] || x.Amount <= 0 {
			p.add(u.Id, "payers", "invalid_payers", "the payers are members, each once, paying more than zero")
			return plan, false
		}
		payers[x.UserId] = true
		paid += x.Amount
		plan.payers = append(plan.payers, db.CreateExpensePayerParams{ExpenseID: u.Id, UserID: x.UserId, Amount: x.Amount})
		if x.UserId == caller {
			plan.paid = x.Amount
		}
	}
	if paid != u.Total {
		p.add(u.Id, "payers", "payers_total", "what was paid must add up to the total")
		return plan, false
	}

	share := func(user uuid.UUID, amount int64, weight pgtype.Numeric) {
		plan.shares = append(plan.shares, db.CreateExpenseShareParams{ExpenseID: u.Id, UserID: user, Amount: amount, Weight: weight})
		if user == caller {
			plan.share = amount
		}
	}

	// A settlement: the payer pays the whole amount and the receiver
	// receives it (ADR-034). With a friend the receiver is the other one.
	if u.Kind == api.SharedKindSettlement {
		if len(plan.payers) != 1 {
			p.add(u.Id, "payers", "invalid_payers", "a settlement has one payer")
			return plan, false
		}
		payer := plan.payers[0].UserID
		var receiver uuid.UUID
		switch {
		case len(u.Shares) == 1:
			receiver = u.Shares[0].UserId
		case len(u.Shares) == 0 && scope.withFriend():
			receiver = scope.friend
			if payer == scope.friend {
				receiver = caller
			}
		}
		if receiver == uuid.Nil || receiver == payer || !scope.members[receiver] {
			p.add(u.Id, "shares", "invalid_shares", "a settlement is paid to one other member")
			return plan, false
		}
		plan.method = db.SplitMethodExact
		share(payer, 0, pgtype.Numeric{})
		share(receiver, u.Total, pgtype.Numeric{})
		return plan, true
	}

	sharing := make(map[uuid.UUID]bool, len(u.Shares))
	for _, x := range u.Shares {
		if !scope.members[x.UserId] || sharing[x.UserId] {
			p.add(u.Id, "shares", "invalid_shares", "the shares are members, each once")
			return plan, false
		}
		sharing[x.UserId] = true
	}
	switch {
	case len(u.Shares) == 0:
		p.add(u.Id, "shares", "invalid_shares", "somebody needs a share")
		return plan, false
	case scope.withFriend() && len(u.Shares) != 2:
		p.add(u.Id, "shares", "invalid_shares", "both of you have a share")
		return plan, false
	}
	switch plan.method {
	case db.SplitMethodExact:
		var sum int64
		for _, x := range u.Shares {
			if x.Amount == nil || *x.Amount < 0 {
				p.add(u.Id, "shares", "invalid_shares", "each share is an amount of zero or more")
				return plan, false
			}
			sum += *x.Amount
		}
		if sum != u.Total {
			p.add(u.Id, "shares", "shares_total", "the shares must add up to the total")
			return plan, false
		}
		for _, x := range u.Shares {
			share(x.UserId, *x.Amount, pgtype.Numeric{})
		}
	case db.SplitMethodEqual:
		ones := make([]int64, len(u.Shares))
		for i := range ones {
			ones[i] = 1
		}
		parts := divide(u.Total, ones)
		for i, x := range u.Shares {
			share(x.UserId, parts[i], pgtype.Numeric{})
		}
	default: // percent, shares
		weights := make([]int64, len(u.Shares))
		var sum int64
		for i, x := range u.Shares {
			w, ok := int64(0), x.Weight != nil
			if ok {
				w, ok = scaledWeight(*x.Weight)
			}
			if !ok {
				p.add(u.Id, "shares", "invalid_shares", "each share needs a percentage or a number of shares")
				return plan, false
			}
			weights[i] = w
			sum += w
		}
		if plan.method == db.SplitMethodPercent && sum != 100*weightScale {
			p.add(u.Id, "shares", "percent_total", "the percentages must add up to 100")
			return plan, false
		}
		if sum == 0 {
			p.add(u.Id, "shares", "invalid_shares", "somebody needs a share")
			return plan, false
		}
		parts := divide(u.Total, weights)
		for i, x := range u.Shares {
			share(x.UserId, parts[i], pgtype.Numeric{Int: big.NewInt(weights[i]), Exp: -4, Valid: true})
		}
	}
	return plan, true
}

// ensureFriendAccount is the friend account in the budget, created when it
// is missing (the budget became the default after the friend was added, or
// the friend was added through a group).
func (s *Service) ensureFriendAccount(ctx context.Context, q *db.Queries, budgetID uuid.UUID, f api.Friend) (uuid.UUID, error) {
	if f.AccountId != nil && f.BudgetId != nil && *f.BudgetId == budgetID {
		return *f.AccountId, nil
	}
	// A registered friend's name may be an account's already (ADR-139).
	return s.splittingAccount(ctx, q, budgetID, partyKey{friend: f.Id})
}

// friendEditor says who may change an expense with a friend (ADR-128): its
// recorder, or the caller when the friend who recorded it allows them.
func friendEditor(caller uuid.UUID, f api.Friend) func(uuid.UUID) bool {
	return func(recorder uuid.UUID) bool {
		return recorder == caller || (recorder == f.Id && f.AllowsMe)
	}
}

// groupEditor says who may change a group's expense under its rule
// (ADR-128): its recorder; also the admin; or every member.
func groupEditor(caller uuid.UUID, g api.Group) func(uuid.UUID) bool {
	member, admin := false, false
	for _, m := range g.Members {
		if m.UserId == caller && !m.Pending {
			member, admin = true, m.Role == api.GroupRoleAdmin
		}
	}
	return func(recorder uuid.UUID) bool {
		switch {
		case recorder == caller:
			return true
		case !member:
			return false
		case g.EditPolicy == api.Members:
			return true
		case g.EditPolicy == api.RecorderAdmin:
			return admin
		}
		return false
	}
}

// payeeIn is an expense's payee as saved (ADR-162): a settlement has none,
// its transactions naming the other one.
func payeeIn(u api.SharedExpenseInput) string {
	if u.Payee == nil || u.Kind == api.SharedKindSettlement {
		return ""
	}
	return strings.TrimSpace(*u.Payee)
}

// expenseLabel is how a notification names an expense: what it was, else
// whom it was paid to.
func expenseLabel(u api.SharedExpenseInput) string {
	if desc := strings.TrimSpace(u.Description); desc != "" {
		return desc
	}
	return payeeIn(u)
}
