package ledger

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"

	"github.com/google/uuid"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"factual/apps/api/internal/api"
	"factual/apps/api/internal/domain/ledger/internal/db"
	"factual/apps/api/internal/invos"
	"factual/apps/api/internal/shared/apperr"
)

// An invoice recorded as a shared expense (ADR-222): the 發票 page's
// `split` makes, in its own batch, the expense a friend's or a group's page
// would save, which the caller paid in full from the line's account and is
// divided equally, and puts the invoice's number on the caller's
// transaction of it. Only a friend or group whose side is recorded in the
// page's budget is offered, so that transaction is in this budget; the
// other participants' transactions never carry the number, the invoice
// being the caller's.

// invoiceSplits are the expenses a batch makes from invoices, one batch of
// shared expenses per friend or group, in the order they were named.
type invoiceSplits struct {
	order []partyKey
	by    map[partyKey]*invoiceSplit
}

type invoiceSplit struct {
	budget db.GetSplittingBudgetRow
	place  expensePlace
	// members share it when the action names none: the caller first, then
	// the friend or the group's members in its order.
	members []uuid.UUID
	batch   api.SharedExpenseBatch
	// invoice is each expense's invoice, by the expense's id.
	invoice map[uuid.UUID]db.GetInvoicesByIDRow
	work    expenseWork
}

// splitParty finds the friend or group a split names, ready to take expenses
// in budgetID, or says on the invoice why it cannot.
func (s *Service) splitParty(ctx context.Context, p *problems, sp *invoiceSplits, user, budgetID uuid.UUID, a api.InvoiceAction, invoiceID uuid.UUID) (*invoiceSplit, error) {
	var k partyKey
	switch {
	case a.FriendId != nil && a.GroupId == nil:
		k.friend = *a.FriendId
	case a.GroupId != nil && a.FriendId == nil:
		k.group = *a.GroupId
	default:
		p.add(invoiceID, "split", "party_required", "name a friend or a group to share it with")
		return nil, nil
	}
	if x, ok := sp.by[k]; ok {
		return x, nil
	}
	missing := func(err error) bool {
		e, ok := apperr.As(err)
		return ok && e.Status == http.StatusNotFound
	}
	x := &invoiceSplit{
		batch:   api.SharedExpenseBatch{Upserts: []api.SharedExpenseInput{}, Deletes: []uuid.UUID{}},
		invoice: map[uuid.UUID]db.GetInvoicesByIDRow{},
	}
	var recordedIn *uuid.UUID
	var placeIn func(b db.GetSplittingBudgetRow) expensePlace
	if k.friend != uuid.Nil {
		f, err := s.friend(ctx, user, k.friend)
		if missing(err) {
			p.add(invoiceID, "split", "not_found", "friend not found")
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		recordedIn = f.BudgetId
		x.members = []uuid.UUID{user, f.Id}
		placeIn = func(b db.GetSplittingBudgetRow) expensePlace { return s.friendPlace(ctx, user, f, b) }
	} else {
		g, err := s.group(ctx, user, k.group)
		if missing(err) {
			p.add(invoiceID, "split", "not_found", "group not found")
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		if g.Archived {
			p.add(invoiceID, "split", "group_archived", "unarchive the group to change its expenses")
			return nil, nil
		}
		recordedIn = g.BudgetId
		x.members = []uuid.UUID{user}
		for _, m := range g.Members {
			if m.UserId != user {
				x.members = append(x.members, m.UserId)
			}
		}
		placeIn = func(b db.GetSplittingBudgetRow) expensePlace { return s.groupPlace(ctx, user, g, b) }
	}
	if recordedIn == nil || *recordedIn != budgetID {
		p.add(invoiceID, "split", "other_budget", "your side with them is recorded in another budget")
		return nil, nil
	}
	b, err := s.partyBudget(ctx, user, k)
	if err != nil {
		return nil, err
	}
	x.budget, x.place = b, placeIn(b)
	if sp.by == nil {
		sp.by = map[partyKey]*invoiceSplit{}
	}
	sp.by[k] = x
	sp.order = append(sp.order, k)
	return x, nil
}

// add puts the expense a split action makes of the invoice into the
// party's batch: the caller paid it all, and it is divided equally.
func (x *invoiceSplit) add(user uuid.UUID, a api.InvoiceAction, inv db.GetInvoicesByIDRow) {
	u := api.SharedExpenseInput{
		Id: uuid.New(), Kind: api.SharedKindExpense, Date: openapi_types.Date{Time: inv.IssuedOn}, Total: inv.Amount,
		SplitMethod: api.Equal, Payers: []api.SharedPayer{{UserId: user, Amount: inv.Amount}},
		AccountId: a.AccountId, CategoryId: a.CategoryId,
	}
	if a.Payee != nil {
		if payee := strings.TrimSpace(*a.Payee); payee != "" {
			u.Payee = &payee
		}
	}
	// What it was: the items (ADR-218), or the note given.
	if a.ItemsNote != nil && *a.ItemsNote {
		var items []invos.Item
		if json.Unmarshal(inv.Items, &items) == nil {
			u.Description = itemsNote([][]invos.Item{items})
		}
	} else if a.Note != nil {
		u.Description = strings.TrimSpace(*a.Note)
	}
	among := x.members
	if a.Among != nil && len(*a.Among) > 0 {
		among = *a.Among
	}
	for _, id := range among {
		u.Shares = append(u.Shares, api.SharedShareInput{UserId: id})
	}
	x.batch.Upserts = append(x.batch.Upserts, u)
	x.invoice[u.Id] = inv
}

// check checks each party's expenses as its page's save would, reporting
// their problems on the invoices they were made of.
func (sp *invoiceSplits) check(ctx context.Context, s *Service, p *problems, user uuid.UUID) error {
	for _, k := range sp.order {
		x := sp.by[k]
		work, found, err := s.checkExpenses(ctx, user, x.budget, x.place, x.batch)
		if err != nil {
			return err
		}
		for _, f := range found {
			p.add(x.invoice[f.Id].ID, f.Field, f.Code, f.Message)
		}
		x.work = work
	}
	return nil
}

// write saves the expenses with every participant's transaction and puts
// each invoice's number on the caller's; it reports the transactions.
func (sp *invoiceSplits) write(ctx context.Context, s *Service, q *db.Queries, user, budgetID uuid.UUID,
	learn func(inv db.GetInvoicesByIDRow, payee string) error,
) ([]api.InvoiceRecorded, error) {
	var out []api.InvoiceRecorded
	for _, k := range sp.order {
		x := sp.by[k]
		if _, err := s.writeExpenses(ctx, q, user, x.budget, x.place, x.work); err != nil {
			return nil, err
		}
		for _, plan := range x.work.plans {
			inv := x.invoice[plan.in.Id]
			txID, err := q.GetSharedTransaction(ctx, db.GetSharedTransactionParams{
				BudgetID: budgetID, SharedExpenseID: uuid.NullUUID{UUID: plan.in.Id, Valid: true},
			})
			if err != nil {
				return nil, err
			}
			if err := q.LinkInvoiceNumber(ctx, db.LinkInvoiceNumberParams{BudgetID: budgetID, Number: inv.Number, TransactionID: txID}); err != nil {
				return nil, err
			}
			if err := learn(inv, payeeIn(plan.in)); err != nil {
				return nil, err
			}
			out = append(out, api.InvoiceRecorded{InvoiceId: inv.ID, TransactionId: txID})
		}
	}
	return out, nil
}

// notify tells the friends and groups' other people, once saved.
func (sp *invoiceSplits) notify(ctx context.Context, s *Service, user uuid.UUID) {
	for _, k := range sp.order {
		x := sp.by[k]
		if len(x.work.plans) > 0 {
			s.notifyExpenses(ctx, user, x.place, x.work.plans, 0)
		}
	}
}
