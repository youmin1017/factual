package ledger

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"factual/apps/api/internal/api"
	"factual/apps/api/internal/domain/ledger/internal/db"
	"factual/apps/api/internal/invos"
	"factual/apps/api/internal/shared/apperr"
	"factual/apps/api/internal/shared/reqctx"
)

// The 發票 page (ADR-211, ADR-212): a period of the caller's invoices as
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
// transactions.
func (s *Service) InvoicePage(ctx context.Context, budgetID, user uuid.UUID, period string) (api.InvoicePage, error) {
	out := api.InvoicePage{Period: period, CurrentPeriod: invos.PeriodOf(s.now()), Invoices: []api.Invoice{}, Carriers: []api.InvoiceCarrier{}}
	source, err := s.invoiceSource(ctx, user)
	if err != nil {
		return out, err
	}
	out.Source = source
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
		out.Carriers = append(out.Carriers, api.InvoiceCarrier{Id: c.ID, Type: c.Type, Name: c.Name, AccountId: idPtr(c.AccountID)})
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
		names := make([]string, 0, len(items[i]))
		for _, it := range items[i] {
			names = append(names, it.Name)
		}
		in.invoices = append(in.invoices, matchInvoice{
			id: r.ID, number: r.Number, day: r.IssuedOn, issuedAt: r.IssuedAt, amount: r.Amount,
			taxID: r.SellerTaxID, name: r.SellerName, brand: r.SellerBrand, carrier: r.CarrierID,
			items: names, dismissed: r.DismissedAt.Valid,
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
			Status: api.InvoiceStatus(res.status), Suggestion: idPtr(res.suggestion),
			Candidates: make([]api.InvoiceTransaction, 0, len(res.candidates)),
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
		out.Invoices = append(out.Invoices, inv)
	}
	return out, nil
}

// loadMatchInput reads what matching needs; outside a TWD budget, only
// which invoices are recorded where.
func (s *Service) loadMatchInput(ctx context.Context, budgetID, user uuid.UUID, numbers []string, from, to time.Time, matchable bool, in *matchInput) error {
	recorded, err := s.q.ListInvoiceRecorded(ctx, db.ListInvoiceRecordedParams{BudgetID: budgetID, Numbers: numbers})
	if err != nil {
		return err
	}
	in.recorded = make(map[string]matchTx, len(recorded))
	for _, r := range recorded {
		in.recorded[r.Number] = matchTx{id: r.ID, day: r.Date, payeeID: r.PayeeID, payee: r.Payee, account: r.AccountID, note: r.Note, paid: r.Paid}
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
	if !matchable {
		return nil
	}
	purchases, err := s.q.ListInvoiceCandidates(ctx, db.ListInvoiceCandidatesParams{
		BudgetID: budgetID, FromDate: from.AddDate(0, 0, -matchWindow), ToDate: to.AddDate(0, 0, matchWindow),
	})
	if err != nil {
		return err
	}
	for _, r := range purchases {
		in.purchases = append(in.purchases, matchTx{id: r.ID, day: r.Date, payeeID: r.PayeeID, payee: r.Payee, account: r.AccountID, note: r.Note, paid: r.Paid})
	}
	sellers, err := s.q.ListSellerPayees(ctx, budgetID)
	if err != nil {
		return err
	}
	in.sellerPayee = make(map[string]uuid.UUID, len(sellers))
	for _, r := range sellers {
		in.sellerPayee[r.SellerTaxID] = r.PayeeID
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
	return api.InvoiceTransaction{
		Id: t.id, Date: openapi_types.Date{Time: t.day}, Payee: t.payee, AccountId: t.account, Note: t.note, Paid: t.paid, Score: int32(score),
	}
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

	ids := make([]uuid.UUID, 0, len(actions))
	txIDs := make([]uuid.UUID, 0, len(actions))
	for _, a := range actions {
		ids = append(ids, a.InvoiceId)
		if a.TransactionId != nil {
			txIDs = append(txIDs, *a.TransactionId)
		}
	}
	rows, err := h.s.q.GetInvoicesByID(ctx, db.GetInvoicesByIDParams{UserID: user, Ids: ids})
	if err != nil {
		return nil, err
	}
	invoices := make(map[uuid.UUID]db.GetInvoicesByIDRow, len(rows))
	for _, r := range rows {
		invoices[r.ID] = r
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
	for _, a := range accounts {
		if a.ByHand {
			onBudget[a.ID] = a.OnBudget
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

	var probs problems
	seen := map[uuid.UUID]bool{}
	created := map[uuid.UUID]uuid.UUID{} // invoice -> its new transaction
	for _, a := range actions {
		id := a.InvoiceId
		if seen[id] {
			probs.add(id, "", "duplicate_id", "the invoice appears twice in the batch")
			continue
		}
		seen[id] = true
		inv, ok := invoices[id]
		if !ok {
			probs.add(id, "", "not_found", "invoice not found")
			continue
		}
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
		case api.InvoiceActionUnlink, api.InvoiceActionDismiss, api.InvoiceActionRestore:
		default:
			probs.add(id, "", "invalid_action", "an action is link, unlink, create, dismiss or restore")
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
		remember := func(inv db.GetInvoicesByIDRow, payee uuid.NullUUID) error {
			if inv.SellerTaxID == "" || !payee.Valid {
				return nil
			}
			return q.RememberSellerPayee(ctx, db.RememberSellerPayeeParams{BudgetID: budgetID, SellerTaxID: inv.SellerTaxID, PayeeID: payee.UUID})
		}
		for _, a := range actions {
			inv := invoices[a.InvoiceId]
			number := db.ClearInvoiceNumberParams{BudgetID: budgetID, InvoiceNumber: pgtype.Text{String: inv.Number, Valid: true}}
			switch a.Action {
			case api.InvoiceActionLink:
				cur, err := q.GetTransactionInvoice(ctx, db.GetTransactionInvoiceParams{BudgetID: budgetID, ID: *a.TransactionId})
				if err != nil {
					return err
				}
				if cur.InvoiceNumber.Valid && cur.InvoiceNumber.String != inv.Number {
					return invoiceProblem{api.BatchProblem{Id: inv.ID, Field: "transaction", Code: "transaction_has_invoice",
						Message: "the transaction has another invoice (" + cur.InvoiceNumber.String + ")"}}
				}
				if err := q.ClearInvoiceNumber(ctx, number); err != nil {
					return err
				}
				err = q.SetTransactionInvoice(ctx, db.SetTransactionInvoiceParams{BudgetID: budgetID, ID: cur.ID, InvoiceNumber: pgtype.Text{String: inv.Number, Valid: true}})
				if err != nil {
					return err
				}
				if err := remember(inv, cur.PayeeID); err != nil {
					return err
				}
				recorded = append(recorded, api.InvoiceRecorded{InvoiceId: inv.ID, TransactionId: cur.ID})
			case api.InvoiceActionUnlink:
				if err := q.ClearInvoiceNumber(ctx, number); err != nil {
					return err
				}
			case api.InvoiceActionCreate:
				if err := q.ClearInvoiceNumber(ctx, number); err != nil {
					return err
				}
				t := invoiceTransaction(a, inv, created[inv.ID])
				payee := uuid.NullUUID{}
				if name := strings.TrimSpace(t.Payee); name != "" {
					id, err := q.UpsertPayee(ctx, db.UpsertPayeeParams{BudgetID: budgetID, Name: name})
					if err != nil {
						return err
					}
					payee = uuid.NullUUID{UUID: id, Valid: true}
				}
				err := q.UpsertTransaction(ctx, db.UpsertTransactionParams{
					ID: t.Id, BudgetID: budgetID, Date: inv.IssuedOn, PayeeID: payee, Note: strings.TrimSpace(t.Note),
					CreatedBy: caller, SetInvoice: true, InvoiceNumber: inv.Number,
				})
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
		return nil
	})
	var ip invoiceProblem
	if errors.As(err, &ip) {
		return api.SaveInvoices422JSONResponse{Errors: []api.BatchProblem{ip.p}}, nil
	}
	if isInvoiceTaken(err) {
		return nil, apperr.New(http.StatusConflict, "invoice_taken", "another save recorded the invoice meanwhile")
	}
	if err != nil {
		return nil, err
	}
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
	if a.AccountId != nil {
		t.Entries = []api.EntryInput{{AccountId: *a.AccountId, CategoryId: a.CategoryId, Amount: -inv.Amount, Cleared: api.Uncleared}}
	}
	return t
}
