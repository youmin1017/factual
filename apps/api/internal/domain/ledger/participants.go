package ledger

import (
	"context"
	"log/slog"
	"strings"

	"github.com/google/uuid"

	"factual/apps/api/internal/api"
	"factual/apps/api/internal/domain/ledger/internal/db"
)

// Every participant's transaction (M15, ADR-035, ADR-038, ADR-039). Saving
// a shared expense writes one transaction into the budget of each
// registered participant who has one (the budget their side with that
// friend or group is recorded in, ADR-129): the caller's from what they
// typed, everyone else's generated and marked for review:
//
//   - their share is categorized as they last chose; a new one takes the
//     default category of their friend or group account, else their own
//     mapping of the recorder's category path (remembered when they
//     recategorize in the register), else a category of that path, else
//     the inbox category 待分類;
//   - what they paid comes from the account they last said, or from their
//     budget's suspense account until they say (ADR-038);
//   - their note is kept unless it still says what the expense said, and
//     so is their payee (ADR-162): the expense's, or with a settlement the
//     other one's name, always.
//
// Placeholders and users without a budget have no transaction (a claimed
// placeholder's first budget opens from what the expenses leave it,
// ADR-105). Their accounts' opening balances then cover only what their
// transactions do not (ADR-138).

// inboxName is the category a participant's share goes to when nothing
// says which (ADR-039).
const inboxName = "待分類"

// suspenseName is the account a participant's payment comes from until
// they say which (ADR-038).
const suspenseName = "待確認付款"

// side is one participant's transaction of an expense.
type side struct {
	budgetID uuid.UUID
	// account is their friend or group account.
	account uuid.UUID
	// paysFrom is where their payment came from (or a settlement went).
	paysFrom uuid.UUID
	category *uuid.UUID
	paid     int64
	share    int64
	note     string
	// payee is the transaction's payee by name, made in their budget when
	// missing; empty for none.
	payee  string
	review bool
}

// writeSide writes a participant's transaction of the expense, keeping
// what they cleared and the card statements its entries are billed in
// (ADR-088); it reports whether one is left (an expense that leaves them
// nothing to record has none).
func writeSide(ctx context.Context, q *db.Queries, u api.SharedExpenseInput, by uuid.UUID, sd side) (bool, error) {
	type line struct {
		account  uuid.UUID
		category *uuid.UUID
		amount   int64
	}
	var lines []line
	if u.Kind == api.SharedKindSettlement {
		if net := sd.paid - sd.share; sd.paid != 0 || sd.share != 0 {
			lines = []line{{sd.account, nil, net}, {sd.paysFrom, nil, -net}}
		}
	} else {
		if sd.share > 0 {
			lines = append(lines, line{sd.account, sd.category, -sd.share})
		}
		if sd.paid > 0 {
			lines = append(lines, line{sd.paysFrom, nil, -sd.paid}, line{sd.account, nil, sd.paid})
		}
	}
	expense := uuid.NullUUID{UUID: u.Id, Valid: true}
	budgetID := sd.budgetID

	txID, err := q.GetSharedTransaction(ctx, db.GetSharedTransactionParams{BudgetID: budgetID, SharedExpenseID: expense})
	exists := err == nil
	if err != nil && !isNoRows(err) {
		return false, err
	}
	if len(lines) == 0 {
		if exists {
			return false, q.DeleteSharedTransaction(ctx, db.DeleteSharedTransactionParams{BudgetID: budgetID, SharedExpenseID: expense})
		}
		return false, nil
	}

	payee := uuid.NullUUID{}
	if sd.payee != "" {
		id, err := q.UpsertPayee(ctx, db.UpsertPayeeParams{BudgetID: budgetID, Name: sd.payee})
		if err != nil {
			return false, err
		}
		payee = uuid.NullUUID{UUID: id, Valid: true}
	}

	type key struct {
		account       uuid.UUID
		uncategorized bool
	}
	cleared := map[key]db.ClearedState{}
	var billed []db.ListEntryStatementsRow
	if exists {
		old, err := q.ListEntryCleared(ctx, txID)
		if err != nil {
			return false, err
		}
		for _, e := range old {
			cleared[key{e.AccountID, e.Uncategorized}] = e.Cleared
		}
		if billed, err = q.ListEntryStatements(ctx, []uuid.UUID{txID}); err != nil {
			return false, err
		}
		if err := q.UpdateSharedTransaction(ctx, db.UpdateSharedTransactionParams{
			BudgetID: budgetID, ID: txID, Date: u.Date.Time, PayeeID: payee, Note: sd.note, NeedsReview: sd.review,
		}); err != nil {
			return false, err
		}
		if err := q.DeleteEntriesOf(ctx, db.DeleteEntriesOfParams{BudgetID: budgetID, TransactionID: txID}); err != nil {
			return false, err
		}
	} else {
		txID, err = q.CreateSharedTransaction(ctx, db.CreateSharedTransactionParams{
			BudgetID: budgetID, Date: u.Date.Time, PayeeID: payee, Note: sd.note, SharedExpenseID: expense,
			CreatedBy: uuid.NullUUID{UUID: by, Valid: true}, NeedsReview: sd.review,
		})
		if err != nil {
			return false, err
		}
	}
	for _, l := range lines {
		state, ok := cleared[key{l.account, l.category == nil}]
		if !ok {
			state = db.ClearedStateUncleared
		}
		if err := q.CreateEntry(ctx, db.CreateEntryParams{
			BudgetID: budgetID, TransactionID: txID, AccountID: l.account, CategoryID: nullID(l.category),
			Amount: l.amount, Cleared: state,
		}); err != nil {
			return false, err
		}
	}
	for _, e := range billed {
		if err := q.RestoreEntryStatement(ctx, db.RestoreEntryStatementParams{
			TransactionID: txID, AccountID: e.AccountID, StatementID: e.StatementID, PaysStatementID: e.PaysStatementID,
		}); err != nil {
			return false, err
		}
	}
	return true, nil
}

// existingSide is what a participant's transaction of an expense says now.
type existingSide struct {
	found    bool
	note     string
	payee    string
	category *uuid.UUID
	paysFrom uuid.UUID
}

func readSide(ctx context.Context, q *db.Queries, budgetID, expense uuid.UUID) (existingSide, error) {
	var out existingSide
	info, err := q.GetSharedTransactionInfo(ctx, db.GetSharedTransactionInfoParams{
		BudgetID: budgetID, SharedExpenseID: uuid.NullUUID{UUID: expense, Valid: true},
	})
	if isNoRows(err) {
		return out, nil
	}
	if err != nil {
		return out, err
	}
	out.found, out.note, out.payee = true, info.Note, info.Payee
	entries, err := q.ListMySharedEntries(ctx, db.ListMySharedEntriesParams{BudgetID: budgetID, Ids: []uuid.UUID{expense}})
	if err != nil {
		return out, err
	}
	for _, e := range entries {
		switch {
		case e.AccountKind != db.AccountKindFriend:
			out.paysFrom = e.AccountID
		case e.CategoryID.Valid:
			c := e.CategoryID.UUID
			out.category = &c
		}
	}
	return out, nil
}

// noteOf is the note a transaction keeps: its own, unless it still says
// what the expense said before (or it is new).
func noteOf(old existingSide, before, description string) string {
	if old.found && old.note != before {
		return old.note
	}
	return strings.TrimSpace(description)
}

// payeeOf is the payee a transaction keeps (ADR-162): its own, unless it
// still says what the expense said before (or it is new); a settlement's
// is always the other one's name (`other`).
func payeeOf(old existingSide, before, payee string, settlement bool, other string) string {
	if settlement {
		return other
	}
	if old.found && old.payee != before {
		return old.payee
	}
	return payee
}

// said is what an expense said before a save.
type said struct {
	description string
	payee       string
}

// sides writes every participant's transaction of a saved expense and
// takes away those of budgets no longer concerned; the caller's account,
// paying account and category are those they chose.
type sides struct {
	s        *Service
	q        *db.Queries
	caller   uuid.UUID
	budget   db.GetSplittingBudgetRow
	account  uuid.UUID
	group    uuid.NullUUID
	before   map[uuid.UUID]said   // what the expenses said before the save
	names    map[uuid.UUID]string // people's names, for settlements' payees
	paths    map[uuid.UUID]string // the caller's categories' paths
	register map[uuid.UUID]bool   // participants whose budgets are written
}

// hintOf is the caller's category path of the expense (ADR-039).
func (w *sides) hintOf(p expensePlan) string {
	if p.in.Kind != api.SharedKindExpense || p.in.CategoryId == nil {
		return ""
	}
	return w.paths[*p.in.CategoryId]
}

func (w *sides) write(ctx context.Context, p expensePlan) error {
	u := p.in
	before := w.before[u.Id]
	settlement := u.Kind == api.SharedKindSettlement
	keep := []uuid.UUID{}

	mine, err := readSide(ctx, w.q, w.budget.ID, u.Id)
	if err != nil {
		return err
	}
	my := side{
		budgetID: w.budget.ID, account: w.account, category: u.CategoryId, paid: p.paid, share: p.share,
		note:  noteOf(mine, before.description, u.Description),
		payee: payeeOf(mine, before.payee, payeeIn(u), settlement, w.otherOf(ctx, p, w.caller)),
	}
	if u.AccountId != nil {
		my.paysFrom = *u.AccountId
	}
	written, err := writeSide(ctx, w.q, u, w.caller, my)
	if err != nil {
		return err
	}
	if written {
		keep = append(keep, w.budget.ID)
	}

	paid := map[uuid.UUID]int64{}
	share := map[uuid.UUID]int64{}
	var people []uuid.UUID
	seen := map[uuid.UUID]bool{w.caller: true}
	for _, x := range p.payers {
		paid[x.UserID] += x.Amount
		if !seen[x.UserID] {
			seen[x.UserID] = true
			people = append(people, x.UserID)
		}
	}
	for _, x := range p.shares {
		share[x.UserID] += x.Amount
		if !seen[x.UserID] {
			seen[x.UserID] = true
			people = append(people, x.UserID)
		}
	}
	hint := w.hintOf(p)
	for _, id := range people {
		if !w.register[id] {
			continue
		}
		k := partyKey{group: w.group.UUID}
		if !w.group.Valid {
			k = partyKey{friend: w.caller}
		}
		b, err := w.s.partyBudget(ctx, id, k)
		if err != nil {
			continue // no budget of theirs to write in
		}
		if b.Currency != w.budget.Currency {
			slog.Warn("a participant's budget is in another currency", "user", id, "expense", u.Id)
			continue
		}
		written, err := w.s.writeOther(ctx, w.q, b.ID, id, k, otherSide{
			u: u, before: before, hint: hint, other: w.otherOf(ctx, p, id), paid: paid[id], share: share[id], by: w.caller,
		})
		if err != nil {
			return err
		}
		if written {
			keep = append(keep, b.ID)
		}
	}
	return w.q.DeleteSharedTransactionsExcept(ctx, db.DeleteSharedTransactionsExceptParams{SharedExpenseID: u.Id, Keep: keep})
}

// otherSide is what a registered participant's generated transaction of an
// expense is written from.
type otherSide struct {
	// u is the expense (its id, kind, date, description and payee).
	u api.SharedExpenseInput
	// before is what the expense said before this save.
	before said
	// hint is the recorder's category path (ADR-039).
	hint string
	// other is, in a settlement, the other one's name (ADR-162).
	other       string
	paid, share int64
	// by is who caused the write.
	by uuid.UUID
}

// writeOther writes the participant's transaction of the expense into
// their budget, marked for review, keeping what they chose before (their
// category, paying account, note and payee); it reports whether one is
// left.
func (s *Service) writeOther(ctx context.Context, q *db.Queries, budgetID, id uuid.UUID, k partyKey, o otherSide) (bool, error) {
	u := o.u
	account, err := s.splittingAccount(ctx, q, budgetID, k)
	if err != nil {
		return false, err
	}
	old, err := readSide(ctx, q, budgetID, u.Id)
	if err != nil {
		return false, err
	}
	settlement := u.Kind == api.SharedKindSettlement
	sd := side{
		budgetID: budgetID, account: account, paid: o.paid, share: o.share, category: old.category,
		paysFrom: old.paysFrom, note: noteOf(old, o.before.description, u.Description), review: true,
		payee: payeeOf(old, o.before.payee, payeeIn(u), settlement, o.other),
	}
	if u.Kind == api.SharedKindExpense && sd.share > 0 && sd.category == nil {
		if sd.category, err = categoryFor(ctx, q, budgetID, id, account, o.hint); err != nil {
			return false, err
		}
	}
	moves := sd.paid != 0 || (settlement && sd.share != 0)
	if moves && sd.paysFrom == uuid.Nil {
		if sd.paysFrom, err = suspenseAccount(ctx, q, budgetID); err != nil {
			return false, err
		}
	}
	return writeSide(ctx, q, u, o.by, sd)
}

// categoryFor is a participant's category for a new share (ADR-039): their
// friend or group account's default category, their mapping of the hint, a
// category of the hint's path, or the inbox category (made when missing).
func categoryFor(ctx context.Context, q *db.Queries, budgetID, userID, account uuid.UUID, hint string) (*uuid.UUID, error) {
	def, err := q.GetAccountDefaultCategory(ctx, db.GetAccountDefaultCategoryParams{BudgetID: budgetID, ID: account})
	if err != nil {
		return nil, err
	}
	if def.Valid {
		return &def.UUID, nil
	}
	if hint != "" {
		mapped, err := q.GetCategoryMapping(ctx, db.GetCategoryMappingParams{BudgetID: budgetID, UserID: userID, Hint: hint})
		if err == nil {
			return &mapped, nil
		}
		if !isNoRows(err) {
			return nil, err
		}
	}
	paths, err := q.ListCategoryPaths(ctx, budgetID)
	if err != nil {
		return nil, err
	}
	for _, want := range []string{hint, inboxName} {
		for _, c := range paths {
			if want != "" && c.Path == want && c.Kind == db.CategoryKindExpense && !c.IsSystem && !c.Archived {
				return &c.ID, nil
			}
		}
	}
	id, err := q.CreateCategory(ctx, db.CreateCategoryParams{BudgetID: budgetID, Name: inboxName, Kind: db.CategoryKindExpense})
	if err != nil {
		return nil, err
	}
	return &id, nil
}

// suspenseAccount is the budget's suspense account, opened when missing.
func suspenseAccount(ctx context.Context, q *db.Queries, budgetID uuid.UUID) (uuid.UUID, error) {
	id, err := q.GetSuspenseAccount(ctx, budgetID)
	if err == nil || !isNoRows(err) {
		return id, err
	}
	names, err := q.ListAccountNames(ctx, budgetID)
	if err != nil {
		return uuid.Nil, err
	}
	return q.CreateSuspenseAccount(ctx, db.CreateSuspenseAccountParams{BudgetID: budgetID, Name: freeName(suspenseName, names)})
}

// newSides prepares writing the transactions of a batch's expenses: what
// they said before, the caller's category paths, and which participants
// have budgets to write in.
func (s *Service) newSides(ctx context.Context, q *db.Queries, caller uuid.UUID, budget db.GetSplittingBudgetRow,
	account uuid.UUID, group uuid.NullUUID, plans []expensePlan,
) (*sides, error) {
	w := &sides{
		s: s, q: q, caller: caller, budget: budget, account: account, group: group,
		before: map[uuid.UUID]said{}, names: map[uuid.UUID]string{}, paths: map[uuid.UUID]string{}, register: map[uuid.UUID]bool{},
	}
	ids := make([]uuid.UUID, 0, len(plans))
	var people []uuid.UUID
	for _, p := range plans {
		ids = append(ids, p.in.Id)
		for _, x := range p.payers {
			people = append(people, x.UserID)
		}
		for _, x := range p.shares {
			people = append(people, x.UserID)
		}
	}
	before, err := q.ListExpenseDescriptions(ctx, ids)
	if err != nil {
		return nil, err
	}
	for _, b := range before {
		w.before[b.ID] = said{description: b.Description, payee: b.Payee}
	}
	paths, err := q.ListCategoryPaths(ctx, budget.ID)
	if err != nil {
		return nil, err
	}
	for _, c := range paths {
		w.paths[c.ID] = c.Path
	}
	registered, err := q.ListSplittingUsers(ctx, people)
	if err != nil {
		return nil, err
	}
	for _, id := range registered {
		if id != caller {
			w.register[id] = true
		}
	}
	return w, nil
}

// otherOf is, in a settlement, the name of the one `id` paid or was paid
// by: the receiver for the payer, the payer for the receiver (ADR-162).
func (w *sides) otherOf(ctx context.Context, p expensePlan, id uuid.UUID) string {
	if p.in.Kind != api.SharedKindSettlement {
		return ""
	}
	var other uuid.UUID
	for _, x := range p.payers {
		if x.UserID != id {
			other = x.UserID
		}
	}
	for _, x := range p.shares {
		if x.UserID != id && other == uuid.Nil {
			other = x.UserID
		}
	}
	if other == uuid.Nil {
		return ""
	}
	if name, ok := w.names[other]; ok {
		return name
	}
	name := w.s.displayName(ctx, w.q, other)
	w.names[other] = name
	return name
}
