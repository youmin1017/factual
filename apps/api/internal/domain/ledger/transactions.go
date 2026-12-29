package ledger

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"factual/apps/api/internal/api"
	"factual/apps/api/internal/domain/ledger/internal/db"
	"factual/apps/api/internal/shared/apperr"
	"factual/apps/api/internal/shared/reqctx"
)

const (
	maxPayeeLen = 64
	maxNoteLen  = 255
	maxMemoLen  = 255
)

func (h *Handlers) GetRegister(ctx context.Context, req api.GetRegisterRequestObject) (api.GetRegisterResponseObject, error) {
	if _, err := h.s.q.GetAccount(ctx, db.GetAccountParams{BudgetID: req.BudgetId, ID: req.AccountId}); err != nil {
		if isNoRows(err) {
			return nil, notFound("account")
		}
		return nil, err
	}
	txs, err := h.s.q.ListRegisterTransactions(ctx, db.ListRegisterTransactionsParams{BudgetID: req.BudgetId, AccountID: req.AccountId})
	if err != nil {
		return nil, err
	}
	entries, err := h.s.q.ListRegisterEntries(ctx, db.ListRegisterEntriesParams{BudgetID: req.BudgetId, AccountID: req.AccountId})
	if err != nil {
		return nil, err
	}
	return api.GetRegister200JSONResponse(transactionsOut(txs, entries)), nil
}

func (h *Handlers) GetScopeRegister(ctx context.Context, req api.GetScopeRegisterRequestObject) (api.GetScopeRegisterResponseObject, error) {
	var onBudget pgtype.Bool
	switch req.Params.Scope {
	case api.RegisterScopeOnBudget:
		onBudget = pgtype.Bool{Bool: true, Valid: true}
	case api.RegisterScopeOffBudget:
		onBudget = pgtype.Bool{Bool: false, Valid: true}
	case api.RegisterScopeAll:
	default:
		return nil, apperr.BadRequest("invalid_scope", "scope is all, onBudget or offBudget")
	}
	txs, err := h.s.q.ListScopeTransactions(ctx, db.ListScopeTransactionsParams{BudgetID: req.BudgetId, OnBudget: onBudget})
	if err != nil {
		return nil, err
	}
	entries, err := h.s.q.ListScopeEntries(ctx, db.ListScopeEntriesParams{BudgetID: req.BudgetId, OnBudget: onBudget})
	if err != nil {
		return nil, err
	}
	rows := make([]db.ListRegisterTransactionsRow, len(txs))
	for i, t := range txs {
		rows[i] = db.ListRegisterTransactionsRow(t)
	}
	es := make([]db.ListRegisterEntriesRow, len(entries))
	for i, e := range entries {
		es[i] = db.ListRegisterEntriesRow(e)
	}
	return api.GetScopeRegister200JSONResponse(transactionsOut(rows, es)), nil
}

// transactionsOut groups entries under their transactions, keeping the order of txs.
func transactionsOut(txs []db.ListRegisterTransactionsRow, entries []db.ListRegisterEntriesRow) []api.Transaction {
	byTx := make(map[uuid.UUID][]api.Entry, len(txs))
	for _, e := range entries {
		byTx[e.TransactionID] = append(byTx[e.TransactionID], api.Entry{
			Id: e.ID, AccountId: e.AccountID, CategoryId: idPtr(e.CategoryID), Amount: e.Amount,
			Memo: e.Memo, Cleared: api.ClearedState(e.Cleared), StatementId: idPtr(e.StatementID),
		})
	}
	out := make([]api.Transaction, 0, len(txs))
	for _, t := range txs {
		tx := api.Transaction{
			Id: t.ID, Date: openapi_types.Date{Time: t.Date}, PayeeId: idPtr(t.PayeeID), Note: t.Note,
			NeedsReview: t.NeedsReview, IsOpening: t.IsOpening, SharedExpenseId: idPtr(t.SharedExpenseID),
			Entries: byTx[t.ID],
		}
		if t.PayeeName.Valid {
			tx.PayeeName = &t.PayeeName.String
		}
		if t.AnchorBalance.Valid {
			tx.AnchorBalance = &t.AnchorBalance.Int64
		}
		if t.DayOrder.Valid {
			tx.DayOrder = &t.DayOrder.Int32
		}
		tx.ScheduleId = idPtr(t.ScheduleID)
		tx.InvoiceNumbers = orEmpty(t.InvoiceNumbers)
		if t.OccurrenceDate.Valid {
			tx.OccurrenceDate = &openapi_types.Date{Time: t.OccurrenceDate.Time}
		}
		out = append(out, tx)
	}
	return out
}

// problems collects what is wrong with a batch, per transaction.
type problems []api.BatchProblem

func (p *problems) add(id uuid.UUID, field, code, message string) {
	*p = append(*p, api.BatchProblem{Id: id, Field: field, Code: code, Message: message})
}

// has reports whether a problem was already found for id.
func (p problems) has(id uuid.UUID) bool {
	for _, x := range p {
		if x.Id == id {
			return true
		}
	}
	return false
}

func (h *Handlers) SaveTransactions(ctx context.Context, req api.SaveTransactionsRequestObject) (api.SaveTransactionsResponseObject, error) {
	budgetID := req.BudgetId
	b := req.Body

	accounts, err := h.s.q.ListAccountRefs(ctx, budgetID)
	if err != nil {
		return nil, err
	}
	// Friend accounts appear only in the transactions shared expenses
	// generate (ADR-106).
	onBudget := make(map[uuid.UUID]bool, len(accounts))
	withFriends := make(map[uuid.UUID]bool, len(accounts))
	anchorable := make(map[uuid.UUID]bool, len(accounts))
	for _, a := range accounts {
		if a.ByHand {
			onBudget[a.ID] = a.OnBudget
		}
		withFriends[a.ID] = a.OnBudget
		anchorable[a.ID] = a.Anchorable
	}
	cats, err := h.s.q.ListCategoryRefs(ctx, budgetID)
	if err != nil {
		return nil, err
	}
	isCategory := make(map[uuid.UUID]bool, len(cats))
	// The system categories kept balances are recorded in (ADR-200).
	system := map[string]uuid.UUID{}
	for _, c := range cats {
		isCategory[c.ID] = true
		if c.SystemKey.Valid {
			system[c.SystemKey.String] = c.ID
		}
	}

	var orders []api.DayOrder
	if b.Orders != nil {
		orders = *b.Orders
	}
	ids := make([]uuid.UUID, 0, len(b.Upserts)+len(b.Deletes)+len(orders))
	for _, u := range b.Upserts {
		ids = append(ids, u.Id)
	}
	ids = append(ids, b.Deletes...)
	for _, o := range orders {
		ids = append(ids, o.Id)
	}
	owners, err := h.s.q.GetTransactionOwners(ctx, ids)
	if err != nil {
		return nil, err
	}
	owner := make(map[uuid.UUID]uuid.UUID, len(owners))
	// Transactions generated from shared expenses change with the expense
	// (ADR-106), never in the register.
	shared := map[uuid.UUID]bool{}
	var sharedIDs []uuid.UUID
	// Opening balances and adjustments that keep a balance (ADR-150).
	anchored := map[uuid.UUID]bool{}
	opening := map[uuid.UUID]bool{}
	for _, o := range owners {
		owner[o.ID] = o.BudgetID
		if o.SharedExpenseID.Valid && o.BudgetID == budgetID {
			shared[o.ID] = true
			sharedIDs = append(sharedIDs, o.ID)
		}
		if o.AnchorBalance.Valid && o.BudgetID == budgetID {
			anchored[o.ID] = true
		}
		if o.IsOpening && o.BudgetID == budgetID {
			opening[o.ID] = true
		}
	}
	shapes, err := h.s.q.ListTransactionShapes(ctx, sharedIDs)
	if err != nil {
		return nil, err
	}
	shapeOf := map[uuid.UUID][]db.ListTransactionShapesRow{}
	for _, r := range shapes {
		shapeOf[r.ID] = append(shapeOf[r.ID], r)
	}

	var probs problems
	if err := h.s.checkOccurrences(ctx, budgetID, b.Upserts, owner, &probs); err != nil {
		return nil, err
	}
	seen := make(map[uuid.UUID]bool, len(ids))
	// Adjustments picked as a category, their balance worked out when written.
	keepsBalance := map[uuid.UUID]bool{}
	// The invoice numbers the batch sets, tidied (ADR-209, ADR-217); none
	// takes them off.
	invoiceOf := map[uuid.UUID][]string{}
	// u shares its entries with b.Upserts, so a category set here is saved.
	for _, u := range b.Upserts {
		if seen[u.Id] {
			probs.add(u.Id, "", "duplicate_id", "the transaction appears twice in the batch")
			continue
		}
		seen[u.Id] = true
		if o, ok := owner[u.Id]; ok && o != budgetID {
			probs.add(u.Id, "", "not_found", "transaction not found")
			continue
		}
		if u.InvoiceNumbers != nil {
			numbers, ok := normalizeInvoiceNumbers(*u.InvoiceNumbers)
			if !ok {
				probs.add(u.Id, "invoice", "invalid_invoice", "an invoice number is two letters and eight digits")
				continue
			}
			invoiceOf[u.Id] = numbers
		}
		if shared[u.Id] {
			// It may be cleared, recategorized, given a note or its payment's
			// account (instead of the suspense account) here; anything else is
			// changed through its shared expense.
			if !sameShape(u, shapeOf[u.Id], onBudget) || u.AnchorBalance != nil {
				probs.add(u.Id, "", "shared_transaction", "a shared expense's transaction is changed on the friend's page")
				continue
			}
			validateTransaction(&probs, u, withFriends, isCategory)
			continue
		}
		if u.AnchorBalance != nil || anchored[u.Id] {
			if !checkAnchor(&probs, u, onBudget, anchorable) {
				continue
			}
			if onBudget[u.Entries[0].AccountId] {
				// What it adds goes to the pool: an opening balance in 期初餘額,
				// an adjustment in 餘額調整 (ADR-200).
				key := balanceAdjustmentKey
				if opening[u.Id] {
					key = openingBalanceKey
				}
				category, ok := system[key]
				if !ok {
					category = system[openingBalanceKey]
				}
				u.Entries[0].CategoryId = &category
			}
		} else if adjustment, ok := system[balanceAdjustmentKey]; ok && usesCategory(u, adjustment) {
			// Picked as a category without a balance (the phone, a transaction
			// the connector recategorizes): it keeps the balance its account
			// has at the end of its day with it, worked out when it is written
			// (ADR-204).
			if !checkAnchor(&probs, u, onBudget, anchorable) {
				continue
			}
			if !onBudget[u.Entries[0].AccountId] {
				probs.add(u.Id, "category", "category_not_allowed", "entries on tracking accounts have no category")
				continue
			}
			keepsBalance[u.Id] = true
		}
		validateTransaction(&probs, u, onBudget, isCategory)
	}
	for _, id := range b.Deletes {
		if seen[id] {
			probs.add(id, "", "duplicate_id", "the transaction is both saved and deleted")
			continue
		}
		seen[id] = true
		if o, ok := owner[id]; ok && o != budgetID {
			probs.add(id, "", "not_found", "transaction not found")
		} else if shared[id] {
			probs.add(id, "", "shared_transaction", "a shared expense's transaction is changed on the friend's page")
		}
	}
	// Only a transaction's place within its day (ADR-178); any transaction
	// of the budget, a shared expense's too.
	for _, o := range orders {
		if seen[o.Id] {
			probs.add(o.Id, "", "duplicate_id", "the transaction appears twice in the batch")
			continue
		}
		seen[o.Id] = true
		if own, ok := owner[o.Id]; !ok || own != budgetID {
			probs.add(o.Id, "", "not_found", "transaction not found")
		} else if o.DayOrder < 0 {
			probs.add(o.Id, "dayOrder", "invalid", "a day order is not negative")
		}
	}
	if err := h.s.checkInvoiceNumbers(ctx, budgetID, b.Upserts, b.Deletes, invoiceOf, &probs); err != nil {
		return nil, err
	}
	if err := h.s.checkPhoneNotifications(ctx, reqctx.Caller(ctx).UserID, b, &probs); err != nil {
		return nil, err
	}
	if len(probs) > 0 {
		return api.SaveTransactions422JSONResponse{Errors: probs}, nil
	}

	caller := uuid.NullUUID{UUID: reqctx.Caller(ctx).UserID, Valid: true}
	// Entries keep the statement they were billed in (ADR-088).
	upserted := make([]uuid.UUID, 0, len(b.Upserts))
	for _, u := range b.Upserts {
		upserted = append(upserted, u.Id)
	}
	billed, err := h.s.q.ListEntryStatements(ctx, upserted)
	if err != nil {
		return nil, err
	}
	billedIn := make(map[uuid.UUID][]db.ListEntryStatementsRow, len(billed))
	for _, e := range billed {
		billedIn[e.TransactionID] = append(billedIn[e.TransactionID], e)
	}
	var deleted int32
	// Occurrences whose transaction is deleted, brought back after the save
	// when their date has not come (ADR-208).
	var unposted []db.DeleteTransactionRow
	err = h.s.inTx(ctx, func(q *db.Queries) error {
		for _, id := range b.Deletes {
			rows, err := q.DeleteTransaction(ctx, db.DeleteTransactionParams{BudgetID: budgetID, ID: id})
			if err != nil {
				return err
			}
			deleted += int32(len(rows))
			for _, r := range rows {
				if r.ScheduleID.Valid && r.OccurrenceDate.Valid {
					unposted = append(unposted, r)
				}
			}
		}
		// Numbers moving between transactions are taken off first (ADR-209).
		changing := make([]uuid.UUID, 0, len(invoiceOf))
		for id := range invoiceOf {
			changing = append(changing, id)
		}
		if len(changing) > 0 {
			if err := q.ClearInvoiceNumbers(ctx, db.ClearInvoiceNumbersParams{BudgetID: budgetID, Ids: changing}); err != nil {
				return err
			}
		}
		// The payee of each transaction saved, to learn sellers from (ADR-215).
		payeeOf := map[uuid.UUID]uuid.UUID{}
		payees := map[string]uuid.UUID{}
		for _, u := range b.Upserts {
			payee := uuid.NullUUID{}
			if name := strings.TrimSpace(u.Payee); name != "" {
				id, ok := payees[name]
				if !ok {
					var err error
					if id, err = q.UpsertPayee(ctx, db.UpsertPayeeParams{BudgetID: budgetID, Name: name}); err != nil {
						return err
					}
					payees[name] = id
				}
				payee = uuid.NullUUID{UUID: id, Valid: true}
			}
			err := q.UpsertTransaction(ctx, db.UpsertTransactionParams{
				ID: u.Id, BudgetID: budgetID, Date: u.Date.Time, PayeeID: payee,
				Note: strings.TrimSpace(u.Note), CreatedBy: caller, DayOrder: nullInt4(u.DayOrder),
			})
			if err != nil {
				return err
			}
			if numbers := invoiceOf[u.Id]; len(numbers) > 0 {
				err := q.AddTransactionInvoices(ctx, db.AddTransactionInvoicesParams{BudgetID: budgetID, TransactionID: u.Id, Numbers: numbers})
				if err != nil {
					return err
				}
			}
			if payee.Valid {
				payeeOf[u.Id] = payee.UUID
			}
			if err := q.DeleteEntriesOf(ctx, db.DeleteEntriesOfParams{BudgetID: budgetID, TransactionID: u.Id}); err != nil {
				return err
			}
			for _, e := range u.Entries {
				err := q.CreateEntry(ctx, db.CreateEntryParams{
					BudgetID: budgetID, TransactionID: u.Id, AccountID: e.AccountId, CategoryID: nullID(e.CategoryId),
					Amount: e.Amount, Memo: strings.TrimSpace(e.Memo), Cleared: db.ClearedState(e.Cleared),
				})
				if err != nil {
					return err
				}
			}
			// An adjustment picked as a category keeps the balance its account
			// has at the end of its day with its amount (ADR-204), from what is
			// written so far.
			if keepsBalance[u.Id] {
				through, err := q.AccountBalanceThrough(ctx, db.AccountBalanceThroughParams{
					AccountID: u.Entries[0].AccountId, Date: u.Date.Time, ID: u.Id,
				})
				if err != nil {
					return err
				}
				kept := through + u.Entries[0].Amount
				u.AnchorBalance = &kept
			}
			// The amount just written follows the balance when committed
			// (the transactions_anchors and entries_anchors triggers).
			if u.AnchorBalance != nil {
				err := q.SetTransactionAnchor(ctx, db.SetTransactionAnchorParams{
					BudgetID: budgetID, ID: u.Id, AnchorBalance: pgtype.Int8{Int64: *u.AnchorBalance, Valid: true},
				})
				if err != nil {
					return err
				}
			}
			if err := recordPhoneNotifications(ctx, q, caller.UUID, u); err != nil {
				return err
			}
			for _, e := range billedIn[u.Id] {
				err := q.RestoreEntryStatement(ctx, db.RestoreEntryStatementParams{
					TransactionID: u.Id, AccountID: e.AccountID, StatementID: e.StatementID, PaysStatementID: e.PaysStatementID,
				})
				if err != nil {
					return err
				}
			}
			// A participant's category for a shared expense's hint is
			// remembered (ADR-039).
			if shared[u.Id] {
				if err := rememberCategory(ctx, q, budgetID, caller.UUID, u); err != nil {
					return err
				}
				// Saved without the account that paid, it still waits (ADR-239).
				if err := q.KeepPaymentWaiting(ctx, db.KeepPaymentWaitingParams{BudgetID: budgetID, ID: u.Id}); err != nil {
					return err
				}
			}
			if o := u.Occurrence; o != nil {
				_, err := q.SetTransactionOccurrence(ctx, db.SetTransactionOccurrenceParams{
					ID: u.Id, ScheduleID: uuid.NullUUID{UUID: o.ScheduleId, Valid: true}, OccurrenceDate: pgDate(day(o.Occurrence.Time)),
				})
				if isUniqueViolation(err) {
					return postedTwice{id: u.Id}
				}
				if err != nil {
					return err
				}
			}
		}
		for _, o := range orders {
			err := q.SetDayOrder(ctx, db.SetDayOrderParams{
				BudgetID: budgetID, ID: o.Id, DayOrder: pgtype.Int4{Int32: o.DayOrder, Valid: true},
			})
			if err != nil {
				return err
			}
		}
		return learnSellers(ctx, q, budgetID, caller.UUID, payeeOf)
	})
	var twice postedTwice
	if errors.As(err, &twice) {
		var p problems
		p.add(twice.id, "", "already_posted", "this scheduled occurrence has been posted")
		return api.SaveTransactions422JSONResponse{Errors: p}, nil
	}
	if id, ok := unbalancedTransaction(err); ok {
		// The database's own check (ADR-023) caught what validation missed.
		var p problems
		p.add(id, "amount", "unbalanced", "uncategorized entries on budget accounts must sum to zero")
		return api.SaveTransactions422JSONResponse{Errors: p}, nil
	}
	if isInvoiceTaken(err) {
		// Another save took the number meanwhile.
		return nil, invoiceTakenError()
	}
	if err != nil {
		return nil, err
	}
	for _, r := range unposted {
		if err := h.s.restoreOccurrence(ctx, r.ScheduleID.UUID, day(r.OccurrenceDate.Time)); err != nil {
			return nil, err
		}
	}
	for _, u := range b.Upserts {
		if u.Occurrence != nil {
			if err := h.s.advanceNext(ctx, *u.Occurrence, u.Entries); err != nil {
				return nil, err
			}
		}
	}
	return api.SaveTransactions200JSONResponse{Upserted: int32(len(b.Upserts)), Deleted: deleted}, nil
}

// sameShape reports whether an edit of a shared expense's transaction keeps
// its date and entries (account, whether categorized, amount), so that it
// only changes cleared states, categories, memos, the note or the payee; a
// payment from the suspense account may name the account it came from
// instead (ADR-038), one of the budget's own on-budget accounts (byHand).
func sameShape(u api.TransactionInput, stored []db.ListTransactionShapesRow, byHand map[uuid.UUID]bool) bool {
	if len(stored) == 0 || len(u.Entries) != len(stored) || !u.Date.Equal(stored[0].Date) {
		return false
	}
	type key struct {
		account     uuid.UUID
		categorized bool
		amount      int64
	}
	left := map[key]int{}
	suspense := map[int64]int{} // uncategorized suspense entries, by amount
	for _, r := range stored {
		if r.Suspense && !r.Categorized {
			suspense[r.Amount]++
			continue
		}
		left[key{r.AccountID, r.Categorized, r.Amount}]++
	}
	for _, e := range u.Entries {
		k := key{e.AccountId, e.CategoryId != nil, e.Amount}
		if left[k] > 0 {
			left[k]--
			continue
		}
		if e.CategoryId == nil && suspense[e.Amount] > 0 {
			if byHand[e.AccountId] || isSuspense(stored, e.AccountId) {
				suspense[e.Amount]--
				continue
			}
		}
		return false
	}
	return true
}

func isSuspense(stored []db.ListTransactionShapesRow, account uuid.UUID) bool {
	for _, r := range stored {
		if r.AccountID == account && r.Suspense {
			return true
		}
	}
	return false
}

// checkAnchor checks a transaction that keeps a balance (ADR-150): one entry,
// on a cash, bank, credit card or investment account kept by hand.
func checkAnchor(p *problems, u api.TransactionInput, byHand, anchorable map[uuid.UUID]bool) bool {
	if len(u.Entries) != 1 {
		p.add(u.Id, "amount", "anchor_shape", "an opening balance or a balance adjustment is one entry on one account")
		return false
	}
	account := u.Entries[0].AccountId
	if _, ok := byHand[account]; !ok || !anchorable[account] {
		p.add(u.Id, "account", "anchor_account", "a balance is kept only on cash, bank, credit card and investment accounts")
		return false
	}
	return true
}

// usesCategory reports whether an entry of the transaction is in the category.
func usesCategory(u api.TransactionInput, category uuid.UUID) bool {
	for _, e := range u.Entries {
		if e.CategoryId != nil && *e.CategoryId == category {
			return true
		}
	}
	return false
}

// rememberCategory keeps the participant's category of a shared expense's
// share as their mapping of its category hint (ADR-039).
func rememberCategory(ctx context.Context, q *db.Queries, budgetID, userID uuid.UUID, u api.TransactionInput) error {
	var category *uuid.UUID
	for _, e := range u.Entries {
		if e.CategoryId != nil {
			category = e.CategoryId
		}
	}
	if category == nil {
		return nil
	}
	hints, err := q.ListSharedHints(ctx, []uuid.UUID{u.Id})
	if err != nil || len(hints) == 0 || hints[0].Hint == "" {
		return err
	}
	return q.UpsertCategoryMapping(ctx, db.UpsertCategoryMappingParams{
		BudgetID: budgetID, UserID: userID, Hint: hints[0].Hint, CategoryID: *category,
	})
}

// validateTransaction checks one transaction against the rules the database
// enforces (ADR-023), so that problems are reported per transaction and
// field instead of failing the whole commit.
func validateTransaction(p *problems, u api.TransactionInput, onBudget map[uuid.UUID]bool, isCategory map[uuid.UUID]bool) {
	if utf8.RuneCountInString(strings.TrimSpace(u.Payee)) > maxPayeeLen {
		p.add(u.Id, "payee", "too_long", fmt.Sprintf("a payee is at most %d characters", maxPayeeLen))
	}
	if utf8.RuneCountInString(u.Note) > maxNoteLen {
		p.add(u.Id, "note", "too_long", fmt.Sprintf("a note is at most %d characters", maxNoteLen))
	}
	if len(u.Entries) == 0 {
		p.add(u.Id, "entries", "no_entries", "a transaction needs at least one entry")
		return
	}

	var unbalanced int64
	uncategorizedOnBudget := 0
	for _, e := range u.Entries {
		on, ok := onBudget[e.AccountId]
		if !ok {
			p.add(u.Id, "account", "unknown_account", "the account does not exist in this budget")
			return
		}
		if e.CategoryId != nil {
			if !isCategory[*e.CategoryId] {
				p.add(u.Id, "category", "unknown_category", "the category does not exist in this budget")
				return
			}
			if !on {
				p.add(u.Id, "category", "category_not_allowed", "entries on tracking accounts have no category")
				return
			}
		} else if on {
			unbalanced += e.Amount
			uncategorizedOnBudget++
		}
		if utf8.RuneCountInString(e.Memo) > maxMemoLen {
			p.add(u.Id, "note", "too_long", fmt.Sprintf("a memo is at most %d characters", maxMemoLen))
		}
	}
	if unbalanced != 0 {
		if uncategorizedOnBudget == 1 {
			// One budget account entry without a category: an ordinary
			// income or expense, or money moving to a tracking account,
			// which has to say what it is for.
			p.add(u.Id, "category", "category_required", "transactions on budget accounts need a category")
		} else {
			p.add(u.Id, "amount", "unbalanced", "the two sides of the transfer do not match")
		}
	}
}

var unbalancedPattern = regexp.MustCompile(`transaction ([0-9a-f-]{36}):`)

// unbalancedTransaction recognises the ledger trigger's error and returns the
// transaction it names.
func unbalancedTransaction(err error) (uuid.UUID, bool) {
	var pe *pgconn.PgError
	if !errors.As(err, &pe) || pe.Code != "23514" {
		return uuid.Nil, false
	}
	m := unbalancedPattern.FindStringSubmatch(pe.Message)
	if m == nil {
		return uuid.Nil, false
	}
	id, err := uuid.Parse(m[1])
	return id, err == nil
}

// MarkReviewed confirms transactions a schedule posted with an estimated
// amount (`:review`, ADR-085).
func (h *Handlers) MarkReviewed(ctx context.Context, req api.MarkReviewedRequestObject) (api.MarkReviewedResponseObject, error) {
	n, err := h.s.q.MarkReviewed(ctx, db.MarkReviewedParams{BudgetID: req.BudgetId, Ids: req.Body.Ids})
	if err != nil {
		return nil, err
	}
	return api.MarkReviewed200JSONResponse{Reviewed: int32(n)}, nil
}
