package ledger

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"factual/apps/api/internal/api"
	"factual/apps/api/internal/domain/ledger/internal/db"
	"factual/apps/api/internal/invos"
	"factual/apps/api/internal/shared/apperr"
	"factual/apps/api/internal/shared/reqctx"
)

// The 發票 page (ADR-211, ADR-212, ADR-214..218): a period of the caller's invoices as
// one budget sees them, and the batch that records them.

func (h *Handlers) ListInvoices(ctx context.Context, req api.ListInvoicesRequestObject) (api.ListInvoicesResponseObject, error) {
	period := invos.PeriodOf(h.s.now())
	if p := req.Params.Period; p != nil {
		if !invos.ValidPeriod(*p) {
			return nil, apperr.BadRequest("invalid_period", "a period is the ROC year and an even month, as 11512")
		}
		period = *p
	}
	page, err := h.s.InvoicePage(ctx, req.BudgetId, reqctx.Caller(ctx).UserID, period)
	if err != nil {
		return nil, err
	}
	return api.ListInvoices200JSONResponse(page), nil
}

// InvoicePage is a period of the user's invoices matched to the budget's
// transactions, and whether the page should fetch it (ADR-214).
func (s *Service) InvoicePage(ctx context.Context, budgetID, user uuid.UUID, period string) (api.InvoicePage, error) {
	now := s.now()
	out := api.InvoicePage{Period: period, CurrentPeriod: invos.PeriodOf(now), Invoices: []api.Invoice{}, Carriers: []api.InvoiceCarrier{}}
	source, err := s.invoiceSource(ctx, user)
	if err != nil {
		return out, err
	}
	out.Source = source
	fetched, err := s.periodsFetched(ctx, user, []string{period})
	if err != nil {
		return out, err
	}
	if t, ok := fetched[period]; ok {
		out.FetchedAt = &t
	}
	out.FetchDue = s.invos != nil && source.Status == api.InvoiceSourceStatusOk && periodDue(period, out.FetchedAt, now)
	budget, err := s.q.GetBudgetForUser(ctx, db.GetBudgetForUserParams{BudgetID: budgetID, UserID: user})
	if err != nil {
		return out, err
	}
	out.Matchable = budget.Currency == "TWD"
	carriers, err := s.q.ListInvoiceCarriers(ctx, db.ListInvoiceCarriersParams{BudgetID: budgetID, UserID: user})
	if err != nil {
		return out, err
	}
	carrierAccount := map[uuid.UUID]uuid.UUID{}
	for _, c := range carriers {
		ic := api.InvoiceCarrier{Id: c.ID, Type: c.Type, Name: c.Name, AccountId: idPtr(c.AccountID), Invoices: c.Invoices}
		if d, err := time.Parse(time.DateOnly, c.LastOn); err == nil {
			ic.LastDate = &openapi_types.Date{Time: d}
		}
		out.Carriers = append(out.Carriers, ic)
		if c.AccountID.Valid {
			carrierAccount[c.ID] = c.AccountID.UUID
		}
	}
	rows, err := s.q.ListInvoices(ctx, db.ListInvoicesParams{UserID: user, Period: period})
	if err != nil || len(rows) == 0 {
		return out, err
	}

	in := matchInput{carrierAccount: carrierAccount}
	items := make([][]invos.Item, len(rows))
	numbers := make([]string, 0, len(rows))
	from, to := rows[0].IssuedOn, rows[0].IssuedOn
	for i, r := range rows {
		if err := json.Unmarshal(r.Items, &items[i]); err != nil {
			return out, err
		}
		in.invoices = append(in.invoices, matchInvoice{
			id: r.ID, number: r.Number, day: r.IssuedOn, issuedAt: r.IssuedAt, amount: r.Amount,
			taxID: r.SellerTaxID, name: r.SellerName, brand: r.SellerBrand, carrier: r.CarrierID,
			items: items[i], dismissed: r.DismissedAt.Valid,
		})
		numbers = append(numbers, r.Number)
		from, to = minTime(from, r.IssuedOn), maxTime(to, r.IssuedOn)
	}
	if err := s.loadMatchInput(ctx, budgetID, user, numbers, from, to, out.Matchable, &in); err != nil {
		return out, err
	}
	for i, res := range matchInvoices(in) {
		r := rows[i]
		inv := api.Invoice{
			Id: r.ID, Number: r.Number, IssuedAt: r.IssuedAt, Date: openapi_types.Date{Time: r.IssuedOn},
			Amount: r.Amount, Currency: r.Currency, Prize: r.Prize,
			SellerTaxId: r.SellerTaxID, SellerName: r.SellerName, SellerBrand: r.SellerBrand,
			CarrierId: idPtr(r.CarrierID), Items: make([]api.InvoiceItem, 0, len(items[i])),
			Status: api.InvoiceStatus(res.status), Suggestion: idPtr(res.suggestion), Together: orEmpty(res.together),
			Candidates: make([]api.InvoiceTransaction, 0, len(res.candidates)),
			Others:     make([]api.InvoiceTransaction, 0, len(res.others)),
			Brand:      res.brand, Brands: orEmpty(res.brands),
			Guess: api.InvoiceGuess{
				Payee: res.guess.payee, AccountId: idPtr(res.guess.account), CategoryId: idPtr(res.guess.category), Note: res.guess.note,
			},
		}
		for _, it := range items[i] {
			inv.Items = append(inv.Items, api.InvoiceItem{Name: it.Name, Quantity: it.Quantity, Amount: it.Amount})
		}
		if res.transaction != nil {
			t := invoiceTxOut(*res.transaction, 0)
			inv.Transaction = &t
		}
		if res.elsewhere != "" {
			inv.Elsewhere = &res.elsewhere
		}
		for _, c := range res.candidates {
			inv.Candidates = append(inv.Candidates, invoiceTxOut(c.matchTx, c.score))
		}
		for _, c := range res.others {
			inv.Others = append(inv.Others, invoiceTxOut(c.matchTx, c.score))
		}
		out.Invoices = append(out.Invoices, inv)
	}
	return out, nil
}

// orEmpty is a list that is never null in JSON.
func orEmpty[T any](xs []T) []T {
	if xs == nil {
		return []T{}
	}
	return xs
}

// loadMatchInput reads what matching needs; outside a TWD budget, which
// invoices are recorded where and what sellers are called, no purchases.
func (s *Service) loadMatchInput(ctx context.Context, budgetID, user uuid.UUID, numbers []string, from, to time.Time, matchable bool, in *matchInput) error {
	recorded, err := s.q.ListInvoiceRecorded(ctx, db.ListInvoiceRecordedParams{BudgetID: budgetID, Numbers: numbers})
	if err != nil {
		return err
	}
	in.recorded = make(map[string]matchTx, len(recorded))
	for _, r := range recorded {
		in.recorded[r.Number] = matchTx{
			id: r.ID, day: r.Date, payeeID: r.PayeeID, payee: r.Payee, account: r.AccountID, category: r.CategoryID, note: r.Note,
			paid: r.Paid, numbers: r.Numbers, unconfirmed: r.Unconfirmed,
		}
	}
	elsewhere, err := s.q.ListInvoiceHoldersElsewhere(ctx, db.ListInvoiceHoldersElsewhereParams{UserID: user, BudgetID: budgetID, Numbers: numbers})
	if err != nil {
		return err
	}
	in.elsewhere = map[string]string{}
	for _, r := range elsewhere {
		if _, ok := in.elsewhere[r.Number]; !ok {
			in.elsewhere[r.Number] = r.Name
		}
	}
	sellers, err := s.q.ListSellerPayees(ctx, budgetID)
	if err != nil {
		return err
	}
	in.sellerPayees = make(map[string][]uuid.UUID, len(sellers))
	for _, r := range sellers {
		in.sellerPayees[r.SellerTaxID] = append(in.sellerPayees[r.SellerTaxID], r.PayeeID)
	}
	payees, err := s.q.ListPayees(ctx, budgetID)
	if err != nil {
		return err
	}
	in.payees = make(map[uuid.UUID]string, len(payees))
	in.payeeByID = make(map[string]uuid.UUID, len(payees))
	in.lastCategory = map[uuid.UUID]uuid.UUID{}
	for _, p := range payees {
		in.payees[p.ID] = p.Name
		in.payeeByID[p.Name] = p.ID
		if p.LastCategoryID.Valid {
			in.lastCategory[p.ID] = p.LastCategoryID.UUID
		}
	}
	if !matchable {
		return nil
	}
	purchases, err := s.q.ListInvoiceCandidates(ctx, db.ListInvoiceCandidatesParams{
		BudgetID: budgetID, FromDate: from.AddDate(0, 0, -matchWindow), ToDate: to.AddDate(0, 0, matchWindow),
	})
	if err != nil {
		return err
	}
	// What the invoices a purchase carries explain of it (ADR-217): only
	// the caller's are known, so one carrying another's is left out.
	var carried []string
	for _, r := range purchases {
		carried = append(carried, r.Numbers...)
	}
	amount := map[string]int64{}
	if len(carried) > 0 {
		mine, err := s.q.ListMyInvoicesByNumber(ctx, db.ListMyInvoicesByNumberParams{UserID: user, Numbers: carried})
		if err != nil {
			return err
		}
		for _, m := range mine {
			amount[m.Number] = m.Amount
		}
	}
	for _, r := range purchases {
		left, known := r.Paid, true
		for _, n := range r.Numbers {
			a, ok := amount[n]
			known = known && ok
			left -= a
		}
		tx := matchTx{
			id: r.ID, day: r.Date, payeeID: r.PayeeID, payee: r.Payee, account: r.AccountID, category: r.CategoryID, note: r.Note,
			paid: r.Paid, numbers: r.Numbers, left: left, unconfirmed: r.Unconfirmed,
		}
		in.nearby = append(in.nearby, tx)
		if !known || left <= 0 {
			continue
		}
		in.purchases = append(in.purchases, tx)
	}
	last, err := s.q.ListPayeeLastAccounts(ctx, budgetID)
	if err != nil {
		return err
	}
	in.lastAccount = make(map[uuid.UUID]uuid.UUID, len(last))
	for _, r := range last {
		in.lastAccount[r.PayeeID] = r.AccountID
	}
	return nil
}

func invoiceTxOut(t matchTx, score int) api.InvoiceTransaction {
	out := api.InvoiceTransaction{
		Id: t.id, Date: openapi_types.Date{Time: t.day}, Payee: t.payee, AccountId: t.account, Note: t.note, Paid: t.paid,
		Numbers: orEmpty(t.numbers), Score: int32(score), Unconfirmed: t.unconfirmed,
	}
	if t.category != uuid.Nil {
		out.CategoryId = &t.category
	}
	return out
}

func minTime(a, b time.Time) time.Time {
	if b.Before(a) {
		return b
	}
	return a
}

func maxTime(a, b time.Time) time.Time {
	if b.After(a) {
		return b
	}
	return a
}

// invoiceProblem stops a batch midway with a problem of one invoice.
type invoiceProblem struct{ p api.BatchProblem }

func (e invoiceProblem) Error() string { return e.p.Code }

// invoiceRef names an invoice of a batch: its id, or its number (the
// connector, ADR-219).
func invoiceRef(id *uuid.UUID, number *string) (uuid.UUID, string) {
	if id != nil {
		return *id, ""
	}
	if number != nil {
		n, _ := NormalizeInvoiceNumber(*number)
		return uuid.Nil, n
	}
	return uuid.Nil, ""
}

func (h *Handlers) SaveInvoices(ctx context.Context, req api.SaveInvoicesRequestObject) (api.SaveInvoicesResponseObject, error) {
	budgetID := req.BudgetId
	user := reqctx.Caller(ctx).UserID
	var actions []api.InvoiceAction
	if req.Body.Actions != nil {
		actions = *req.Body.Actions
	}
	var carriers []api.InvoiceCarrierAccount
	if req.Body.Carriers != nil {
		carriers = *req.Body.Carriers
	}
	var brands []api.InvoiceBrand
	if req.Body.Brands != nil {
		brands = *req.Body.Brands
	}

	var ids []uuid.UUID
	var numbers []string
	txIDs := make([]uuid.UUID, 0, len(actions))
	name := func(id *uuid.UUID, number *string) {
		if i, n := invoiceRef(id, number); i != uuid.Nil {
			ids = append(ids, i)
		} else if n != "" {
			numbers = append(numbers, n)
		}
	}
	for _, a := range actions {
		name(a.InvoiceId, a.Number)
		if a.TransactionId != nil {
			txIDs = append(txIDs, *a.TransactionId)
		}
	}
	for _, b := range brands {
		name(b.InvoiceId, b.Number)
	}
	rows, err := h.s.q.GetInvoicesByID(ctx, db.GetInvoicesByIDParams{UserID: user, Ids: ids, Numbers: numbers})
	if err != nil {
		return nil, err
	}
	byID := make(map[uuid.UUID]db.GetInvoicesByIDRow, len(rows))
	byNumber := make(map[string]db.GetInvoicesByIDRow, len(rows))
	for _, r := range rows {
		byID[r.ID], byNumber[r.Number] = r, r
	}
	var probs problems
	// find is the invoice named, or a problem said.
	find := func(id *uuid.UUID, number *string) (db.GetInvoicesByIDRow, bool) {
		i, n := invoiceRef(id, number)
		r, ok := byID[i]
		if i == uuid.Nil {
			r, ok = byNumber[n]
		}
		switch {
		case ok:
		case i != uuid.Nil:
			probs.add(i, "", "not_found", "invoice not found")
		case n != "":
			probs.add(uuid.Nil, "number", "not_found", "invoice "+n+" not found")
		default:
			probs.add(uuid.Nil, "", "invoice_required", "name the invoice by its id or number")
		}
		return r, ok
	}
	budget, err := h.s.q.GetBudgetForUser(ctx, db.GetBudgetForUserParams{BudgetID: budgetID, UserID: user})
	if err != nil {
		return nil, err
	}
	accounts, err := h.s.q.ListAccountRefs(ctx, budgetID)
	if err != nil {
		return nil, err
	}
	onBudget := make(map[uuid.UUID]bool, len(accounts))
	paysFrom := make(map[uuid.UUID]bool, len(accounts))
	for _, a := range accounts {
		if a.ByHand {
			onBudget[a.ID] = a.OnBudget
			paysFrom[a.ID] = a.OnBudget && !a.Closed
		}
	}
	cats, err := h.s.q.ListCategoryRefs(ctx, budgetID)
	if err != nil {
		return nil, err
	}
	isCategory := make(map[uuid.UUID]bool, len(cats))
	for _, c := range cats {
		// Balances are kept in the system categories, not purchases.
		isCategory[c.ID] = !c.SystemKey.Valid
	}
	owners, err := h.s.q.GetTransactionOwners(ctx, txIDs)
	if err != nil {
		return nil, err
	}
	owner := make(map[uuid.UUID]db.GetTransactionOwnersRow, len(owners))
	for _, o := range owners {
		owner[o.ID] = o
	}
	mine, err := h.s.q.ListInvoiceCarriers(ctx, db.ListInvoiceCarriersParams{BudgetID: budgetID, UserID: user})
	if err != nil {
		return nil, err
	}
	isMine := make(map[uuid.UUID]bool, len(mine))
	for _, c := range mine {
		isMine[c.ID] = true
	}
	payeeName := func(id uuid.UUID, p *string) bool {
		if p != nil && utf8.RuneCountInString(strings.TrimSpace(*p)) > maxPayeeLen {
			probs.add(id, "payee", "invalid_payee_name", "a payee name is at most 64 characters")
			return false
		}
		return true
	}

	type step struct {
		a   api.InvoiceAction
		inv db.GetInvoicesByIDRow
	}
	var steps []step
	var splits invoiceSplits
	seen := map[uuid.UUID]bool{}
	created := map[uuid.UUID]uuid.UUID{} // invoice -> its new transaction
	for _, a := range actions {
		inv, ok := find(a.InvoiceId, a.Number)
		if !ok {
			continue
		}
		id := inv.ID
		if seen[id] {
			probs.add(id, "", "duplicate_id", "the invoice appears twice in the batch")
			continue
		}
		seen[id] = true
		switch a.Action {
		case api.InvoiceActionLink:
			if a.TransactionId == nil {
				probs.add(id, "transaction", "transaction_required", "say which transaction it is")
				continue
			}
			o, ok := owner[*a.TransactionId]
			if !ok || o.BudgetID != budgetID {
				probs.add(id, "transaction", "not_found", "transaction not found")
			} else if o.IsOpening || o.AnchorBalance.Valid {
				probs.add(id, "transaction", "not_a_purchase", "an opening balance or an adjustment has no invoice")
			}
			// The account that paid a transaction still paying from the
			// suspense account (ADR-223).
			if a.AccountId != nil {
				if _, ok := onBudget[*a.AccountId]; !ok {
					probs.add(id, "account", "unknown_account", "the account does not exist in this budget")
				} else if !paysFrom[*a.AccountId] {
					probs.add(id, "account", "account_not_on_budget", "pay from an open account on the budget")
				}
			}
			payeeName(id, a.Payee)
		case api.InvoiceActionCreate:
			if budget.Currency != "TWD" {
				probs.add(id, "", "not_matchable", "invoices are recorded only in a TWD budget")
				continue
			}
			txID := uuid.New()
			if a.TransactionId != nil {
				txID = *a.TransactionId
				if _, ok := owner[txID]; ok {
					probs.add(id, "transaction", "duplicate_id", "the new transaction's id is taken")
					continue
				}
			}
			if a.AccountId == nil {
				probs.add(id, "account", "account_required", "say which account paid")
				continue
			}
			created[id] = txID
			var check problems
			validateTransaction(&check, invoiceTransaction(a, inv, txID), onBudget, isCategory)
			for _, p := range check {
				probs.add(id, p.Field, p.Code, p.Message)
			}
		case api.InvoiceActionSplit:
			if budget.Currency != "TWD" {
				probs.add(id, "", "not_matchable", "invoices are recorded only in a TWD budget")
				continue
			}
			x, err := h.s.splitParty(ctx, &probs, &splits, user, budgetID, a, id)
			if err != nil {
				return nil, err
			}
			if x == nil {
				continue
			}
			x.add(user, a, inv)
		case api.InvoiceActionUnlink, api.InvoiceActionDismiss, api.InvoiceActionRestore:
		default:
			probs.add(id, "", "invalid_action", "an action is link, unlink, create, split, dismiss or restore")
		}
		steps = append(steps, step{a: a, inv: inv})
	}
	type brand struct {
		inv   db.GetInvoicesByIDRow
		payee string
	}
	var named []brand
	for _, b := range brands {
		inv, ok := find(b.InvoiceId, b.Number)
		if !ok {
			continue
		}
		p := strings.TrimSpace(b.Payee)
		if p == "" {
			probs.add(inv.ID, "payee", "invalid_payee_name", "a brand has a name")
			continue
		}
		if payeeName(inv.ID, &p) {
			named = append(named, brand{inv: inv, payee: p})
		}
	}
	seenCarrier := map[uuid.UUID]bool{}
	for _, c := range carriers {
		if seenCarrier[c.CarrierId] {
			probs.add(c.CarrierId, "", "duplicate_id", "the carrier appears twice in the batch")
			continue
		}
		seenCarrier[c.CarrierId] = true
		if !isMine[c.CarrierId] {
			probs.add(c.CarrierId, "", "not_found", "carrier not found")
		} else if c.AccountId != nil {
			if _, ok := onBudget[*c.AccountId]; !ok {
				probs.add(c.CarrierId, "account", "unknown_account", "the account does not exist in this budget")
			}
		}
	}
	// Shared expenses are checked as their pages' saves check them (ADR-222).
	if err := splits.check(ctx, h.s, &probs, user); err != nil {
		return nil, err
	}
	if len(probs) > 0 {
		return api.SaveInvoices422JSONResponse{Errors: probs}, nil
	}

	recorded := []api.InvoiceRecorded{}
	caller := uuid.NullUUID{UUID: user, Valid: true}
	err = h.s.inTx(ctx, func(q *db.Queries) error {
		for _, c := range carriers {
			var err error
			if c.AccountId == nil {
				err = q.ClearCarrierAccount(ctx, db.ClearCarrierAccountParams{CarrierID: c.CarrierId, BudgetID: budgetID})
			} else {
				err = q.SetCarrierAccount(ctx, db.SetCarrierAccountParams{CarrierID: c.CarrierId, BudgetID: budgetID, AccountID: *c.AccountId})
			}
			if err != nil {
				return err
			}
		}
		payees := map[string]uuid.UUID{}
		payeeOf := func(name string) (uuid.NullUUID, error) {
			name = strings.TrimSpace(name)
			if name == "" {
				return uuid.NullUUID{}, nil
			}
			id, ok := payees[name]
			if !ok {
				var err error
				if id, err = q.UpsertPayee(ctx, db.UpsertPayeeParams{BudgetID: budgetID, Name: name}); err != nil {
					return uuid.NullUUID{}, err
				}
				payees[name] = id
			}
			return uuid.NullUUID{UUID: id, Valid: true}, nil
		}
		remember := func(inv db.GetInvoicesByIDRow, payee uuid.NullUUID) error {
			if inv.SellerTaxID == "" || !payee.Valid {
				return nil
			}
			return q.RememberSellerPayee(ctx, db.RememberSellerPayeeParams{
				BudgetID: budgetID, SellerTaxID: inv.SellerTaxID, PayeeID: payee.UUID, SellerName: inv.SellerName,
			})
		}
		// The note of the items of the caller's invoices a transaction carries.
		itemsOf := func(txID uuid.UUID) (string, error) {
			numbers, err := q.ListTransactionNumbers(ctx, db.ListTransactionNumbersParams{BudgetID: budgetID, TransactionID: txID})
			if err != nil {
				return "", err
			}
			mine, err := q.ListMyInvoicesByNumber(ctx, db.ListMyInvoicesByNumberParams{UserID: user, Numbers: numbers})
			if err != nil {
				return "", err
			}
			lists := make([][]invos.Item, len(mine))
			for i, m := range mine {
				if err := json.Unmarshal(m.Items, &lists[i]); err != nil {
					return "", err
				}
			}
			return itemsNote(lists), nil
		}
		for _, st := range steps {
			a, inv := st.a, st.inv
			switch a.Action {
			case api.InvoiceActionLink:
				cur, err := q.GetLinkTarget(ctx, db.GetLinkTargetParams{BudgetID: budgetID, ID: *a.TransactionId})
				if err != nil {
					return err
				}
				err = q.LinkInvoiceNumber(ctx, db.LinkInvoiceNumberParams{BudgetID: budgetID, Number: inv.Number, TransactionID: cur.ID})
				if err != nil {
					return err
				}
				// Paid from the suspense account: the account that paid is
				// named, as the register does (ADR-223); nothing otherwise.
				if a.AccountId != nil {
					_, err := q.NamePaymentAccount(ctx, db.NamePaymentAccountParams{
						AccountID: *a.AccountId, BudgetID: budgetID, TransactionID: cur.ID,
					})
					if err != nil {
						return err
					}
				}
				payee := cur.PayeeID
				if a.Payee != nil && strings.TrimSpace(*a.Payee) != "" {
					if payee, err = payeeOf(*a.Payee); err != nil {
						return err
					}
					if err := q.SetTransactionPayee(ctx, db.SetTransactionPayeeParams{BudgetID: budgetID, ID: cur.ID, PayeeID: payee}); err != nil {
						return err
					}
				}
				if err := remember(inv, payee); err != nil {
					return err
				}
				if a.ItemsNote != nil && *a.ItemsNote {
					note, err := itemsOf(cur.ID)
					if err != nil {
						return err
					}
					if err := q.SetTransactionNote(ctx, db.SetTransactionNoteParams{BudgetID: budgetID, ID: cur.ID, Note: note}); err != nil {
						return err
					}
				}
				recorded = append(recorded, api.InvoiceRecorded{InvoiceId: inv.ID, TransactionId: cur.ID})
			case api.InvoiceActionUnlink:
				if err := q.UnlinkInvoiceNumber(ctx, db.UnlinkInvoiceNumberParams{BudgetID: budgetID, Number: inv.Number}); err != nil {
					return err
				}
			case api.InvoiceActionCreate:
				t := invoiceTransaction(a, inv, created[inv.ID])
				payee, err := payeeOf(t.Payee)
				if err != nil {
					return err
				}
				err = q.UpsertTransaction(ctx, db.UpsertTransactionParams{
					ID: t.Id, BudgetID: budgetID, Date: inv.IssuedOn, PayeeID: payee, Note: strings.TrimSpace(t.Note), CreatedBy: caller,
				})
				if err != nil {
					return err
				}
				// The number comes off a transaction that had it.
				err = q.LinkInvoiceNumber(ctx, db.LinkInvoiceNumberParams{BudgetID: budgetID, Number: inv.Number, TransactionID: t.Id})
				if err != nil {
					return err
				}
				e := t.Entries[0]
				err = q.CreateEntry(ctx, db.CreateEntryParams{
					BudgetID: budgetID, TransactionID: t.Id, AccountID: e.AccountId, CategoryID: nullID(e.CategoryId),
					Amount: e.Amount, Cleared: db.ClearedStateUncleared,
				})
				if err != nil {
					return err
				}
				if err := remember(inv, payee); err != nil {
					return err
				}
				recorded = append(recorded, api.InvoiceRecorded{InvoiceId: inv.ID, TransactionId: t.Id})
			}
			// Recording an invoice brings it back; dismiss and restore say so.
			if a.Action != api.InvoiceActionUnlink {
				err := q.SetInvoiceDismissed(ctx, db.SetInvoiceDismissedParams{UserID: user, ID: inv.ID, Dismissed: a.Action == api.InvoiceActionDismiss})
				if err != nil {
					return err
				}
			}
		}
		// Invoices shared with a friend or a group (ADR-222).
		shared, err := splits.write(ctx, h.s, q, user, budgetID, func(inv db.GetInvoicesByIDRow, name string) error {
			payee, err := payeeOf(name)
			if err != nil {
				return err
			}
			return remember(inv, payee)
		})
		if err != nil {
			return err
		}
		recorded = append(recorded, shared...)
		// Brands typed are learned, and a recorded invoice's transaction
		// takes its brand as its payee (ADR-215).
		for _, b := range named {
			payee, err := payeeOf(b.payee)
			if err != nil {
				return err
			}
			if err := remember(b.inv, payee); err != nil {
				return err
			}
			holders, err := q.ListInvoiceHolders(ctx, db.ListInvoiceHoldersParams{BudgetID: budgetID, Numbers: []string{b.inv.Number}})
			if err != nil {
				return err
			}
			for _, t := range holders {
				if err := q.SetTransactionPayee(ctx, db.SetTransactionPayeeParams{BudgetID: budgetID, ID: t.ID, PayeeID: payee}); err != nil {
					return err
				}
			}
		}
		return nil
	})
	var ip invoiceProblem
	if errors.As(err, &ip) {
		return api.SaveInvoices422JSONResponse{Errors: []api.BatchProblem{ip.p}}, nil
	}
	if isInvoiceTaken(err) {
		return nil, apperr.New(http.StatusConflict, "invoice_taken", "another save recorded the invoice meanwhile")
	}
	if isUniqueViolation(err) {
		return nil, nameTaken()
	}
	if err != nil {
		return nil, err
	}
	splits.notify(ctx, h.s, user)
	return api.SaveInvoices200JSONResponse{Recorded: recorded}, nil
}

// invoiceTransaction is the transaction create makes: the invoice's amount
// paid out of the account.
func invoiceTransaction(a api.InvoiceAction, inv db.GetInvoicesByIDRow, id uuid.UUID) api.TransactionInput {
	t := api.TransactionInput{Id: id, Date: openapi_types.Date{Time: inv.IssuedOn}}
	if a.Payee != nil {
		t.Payee = *a.Payee
	}
	if a.Note != nil {
		t.Note = *a.Note
	}
	// Items as its note (ADR-218).
	if a.ItemsNote != nil && *a.ItemsNote {
		var items []invos.Item
		if json.Unmarshal(inv.Items, &items) == nil {
			t.Note = itemsNote([][]invos.Item{items})
		}
	}
	if a.AccountId != nil {
		t.Entries = []api.EntryInput{{AccountId: *a.AccountId, CategoryId: a.CategoryId, Amount: -inv.Amount, Cleared: api.Uncleared}}
	}
	return t
}
