package ledger

import (
	"context"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"

	"factual/apps/api/internal/api"
	"factual/apps/api/internal/domain/ledger/internal/db"
	"factual/apps/api/internal/shared/apperr"
)

// Payees are created by name when transactions are saved (ADR-065); the
// 收付款對象 page renames, merges and deletes them and forgets companies
// learned for them (ADR-069, ADR-215), all through one batch saved with :w.

func (h *Handlers) ListPayees(ctx context.Context, req api.ListPayeesRequestObject) (api.ListPayeesResponseObject, error) {
	rows, err := h.s.q.ListPayees(ctx, req.BudgetId)
	if err != nil {
		return nil, err
	}
	sellers, err := h.s.q.ListPayeeSellers(ctx, req.BudgetId)
	if err != nil {
		return nil, err
	}
	of := map[uuid.UUID][]api.PayeeSeller{}
	for _, s := range sellers {
		of[s.PayeeID] = append(of[s.PayeeID], api.PayeeSeller{TaxId: s.SellerTaxID, Name: s.SellerName})
	}
	out := make(api.ListPayees200JSONResponse, 0, len(rows))
	for _, r := range rows {
		p := api.Payee{
			Id: r.ID, Name: r.Name, LastCategoryId: idPtr(r.LastCategoryID), TransactionCount: r.TransactionCount,
			Sellers: orEmpty(of[r.ID]),
		}
		if r.Kind.Valid {
			k := api.PayeeKind(r.Kind.PayeeKind)
			p.Kind = &k
		}
		if r.KindGuess != "" {
			k := api.PayeeKind(r.KindGuess)
			p.KindGuess = &k
		}
		out = append(out, p)
	}
	return out, nil
}

// payeePlan is what a payee batch does, in this order: companies
// forgotten, payees merged, payees deleted, payees renamed, kinds set.
type payeePlan struct {
	// kinds are what payees are said to be (ADR-228); an invalid one is none.
	kinds   map[uuid.UUID]db.NullPayeeKind
	forgets []db.ForgetPayeeSellerParams
	// merges are the sources merged into each target.
	merges  map[uuid.UUID][]uuid.UUID
	deletes []uuid.UUID
	renames map[uuid.UUID]string
}

// planPayees checks a batch against the budget's payees as they are
// (names, the companies learned for each, which are in use) and as they
// will be: a name is taken only by a payee that stays.
func planPayees(budgetID uuid.UUID, b api.PayeeBatch, names map[uuid.UUID]string,
	sellers map[uuid.UUID]map[string]bool, inUse map[uuid.UUID]bool,
) (payeePlan, problems) {
	var probs problems
	plan := payeePlan{merges: map[uuid.UUID][]uuid.UUID{}, renames: map[uuid.UUID]string{}, kinds: map[uuid.UUID]db.NullPayeeKind{}}
	seen := map[uuid.UUID]bool{}
	mergedInto := map[uuid.UUID]uuid.UUID{}
	for _, c := range b.Changes {
		if seen[c.Id] {
			probs.add(c.Id, "", "duplicate_id", "the payee appears twice in the batch")
			continue
		}
		seen[c.Id] = true
		current, ok := names[c.Id]
		if !ok {
			probs.add(c.Id, "", "not_found", "payee not found")
			continue
		}
		if c.Forget != nil {
			forgotten := map[string]bool{}
			for _, tax := range *c.Forget {
				if forgotten[tax] {
					continue
				}
				forgotten[tax] = true
				if !sellers[c.Id][tax] {
					probs.add(c.Id, "sellers", "not_found", "the payee has no such company")
					continue
				}
				plan.forgets = append(plan.forgets, db.ForgetPayeeSellerParams{BudgetID: budgetID, PayeeID: c.Id, SellerTaxID: tax})
			}
		}
		if c.MergeInto != nil {
			target := *c.MergeInto
			switch _, known := names[target]; {
			case target == c.Id:
				probs.add(c.Id, "mergeInto", "invalid_merge", "a payee cannot be merged into itself")
			case !known:
				probs.add(c.Id, "mergeInto", "not_found", "the payee to merge into was not found")
			default:
				mergedInto[c.Id] = target
			}
			// A payee merged away keeps no name of its own.
			continue
		}
		if c.Kind != nil {
			switch *c.Kind {
			case api.PayeeChangeKindPerson, api.PayeeChangeKindBusiness:
				plan.kinds[c.Id] = db.NullPayeeKind{PayeeKind: db.PayeeKind(*c.Kind), Valid: true}
			case api.PayeeChangeKindAuto:
				plan.kinds[c.Id] = db.NullPayeeKind{}
			default:
				probs.add(c.Id, "kind", "invalid_payee_kind", "a payee is a person, a business or left to the guess")
			}
		}
		if c.Name != nil {
			name := strings.TrimSpace(*c.Name)
			if name == "" || utf8.RuneCountInString(name) > maxPayeeLen {
				probs.add(c.Id, "name", "invalid_payee_name", "a payee name is 1 to 64 characters")
			} else if name != current {
				plan.renames[c.Id] = name
			}
		}
	}
	gone := map[uuid.UUID]bool{}
	for id := range mergedInto {
		gone[id] = true
	}
	for _, id := range b.Deletes {
		if seen[id] {
			probs.add(id, "", "duplicate_id", "the payee is both changed and deleted")
			continue
		}
		seen[id] = true
		if _, ok := names[id]; !ok {
			probs.add(id, "", "not_found", "payee not found")
			continue
		}
		if inUse[id] {
			probs.add(id, "", "payee_in_use", "transactions or schedules use this payee; merge it instead")
			continue
		}
		gone[id] = true
		plan.deletes = append(plan.deletes, id)
	}
	for id, target := range mergedInto {
		if gone[target] {
			probs.add(id, "mergeInto", "merge_target_gone", "the payee to merge into is merged or deleted too")
			continue
		}
		plan.merges[target] = append(plan.merges[target], id)
	}

	// Two payees that stay may not end with one name.
	holders := map[string][]uuid.UUID{}
	for id, name := range names {
		if gone[id] {
			continue
		}
		if n, ok := plan.renames[id]; ok {
			name = n
		}
		holders[name] = append(holders[name], id)
	}
	for id, name := range plan.renames {
		if !gone[id] && len(holders[name]) > 1 {
			probs.add(id, "name", "payee_exists", "another payee has this name; merge them instead")
		}
	}
	slices.SortFunc(probs, func(a, b api.BatchProblem) int { return strings.Compare(a.Id.String(), b.Id.String()) })
	return plan, probs
}

func (h *Handlers) SavePayees(ctx context.Context, req api.SavePayeesRequestObject) (api.SavePayeesResponseObject, error) {
	budgetID := req.BudgetId
	list, err := h.s.q.ListPayees(ctx, budgetID)
	if err != nil {
		return nil, err
	}
	names := make(map[uuid.UUID]string, len(list))
	for _, p := range list {
		names[p.ID] = p.Name
	}
	learned, err := h.s.q.ListPayeeSellers(ctx, budgetID)
	if err != nil {
		return nil, err
	}
	sellers := map[uuid.UUID]map[string]bool{}
	for _, s := range learned {
		if sellers[s.PayeeID] == nil {
			sellers[s.PayeeID] = map[string]bool{}
		}
		sellers[s.PayeeID][s.SellerTaxID] = true
	}
	used, err := h.s.q.PayeesInUse(ctx, db.PayeesInUseParams{BudgetID: budgetID, Ids: req.Body.Deletes})
	if err != nil {
		return nil, err
	}
	inUse := make(map[uuid.UUID]bool, len(used))
	for _, id := range used {
		inUse[id] = true
	}

	plan, probs := planPayees(budgetID, *req.Body, names, sellers, inUse)
	if len(probs) > 0 {
		return api.SavePayees422JSONResponse{Errors: probs}, nil
	}

	var saved api.PayeeBatchSaved
	err = h.s.inTx(ctx, func(q *db.Queries) error {
		for _, f := range plan.forgets {
			n, err := q.ForgetPayeeSeller(ctx, f)
			if err != nil {
				return err
			}
			saved.Forgotten += int32(n)
		}
		targets := make([]uuid.UUID, 0, len(plan.merges))
		for t := range plan.merges {
			targets = append(targets, t)
		}
		slices.SortFunc(targets, func(a, b uuid.UUID) int { return strings.Compare(a.String(), b.String()) })
		for _, t := range targets {
			sources := plan.merges[t]
			target := uuid.NullUUID{UUID: t, Valid: true}
			if err := q.MovePayeeTransactions(ctx, db.MovePayeeTransactionsParams{BudgetID: budgetID, TargetID: target, SourceIds: sources}); err != nil {
				return err
			}
			if err := q.MovePayeeSchedules(ctx, db.MovePayeeSchedulesParams{BudgetID: budgetID, TargetID: target, SourceIds: sources}); err != nil {
				return err
			}
			// What invoices taught about the sellers stays (ADR-211).
			if err := q.MovePayeeSellers(ctx, db.MovePayeeSellersParams{BudgetID: budgetID, TargetID: t, SourceIds: sources}); err != nil {
				return err
			}
			if err := q.DeletePayees(ctx, db.DeletePayeesParams{BudgetID: budgetID, Ids: sources}); err != nil {
				return err
			}
			saved.Merged += int32(len(sources))
		}
		if len(plan.deletes) > 0 {
			if err := q.DeletePayees(ctx, db.DeletePayeesParams{BudgetID: budgetID, Ids: plan.deletes}); err != nil {
				return err
			}
			saved.Deleted = int32(len(plan.deletes))
		}
		// Names are unique per budget: renamed payees first step aside, so
		// two may swap names.
		for id := range plan.renames {
			if err := q.RenamePayee(ctx, db.RenamePayeeParams{BudgetID: budgetID, ID: id, Name: "\u2063" + id.String()}); err != nil {
				return err
			}
		}
		for id, name := range plan.renames {
			if err := q.RenamePayee(ctx, db.RenamePayeeParams{BudgetID: budgetID, ID: id, Name: name}); err != nil {
				return err
			}
		}
		saved.Renamed = int32(len(plan.renames))
		for id, kind := range plan.kinds {
			if err := q.SetPayeeKind(ctx, db.SetPayeeKindParams{BudgetID: budgetID, ID: id, Kind: kind}); err != nil {
				return err
			}
		}
		saved.Kinds = int32(len(plan.kinds))
		return nil
	})
	if err != nil {
		return nil, apperr.FromDB(err)
	}
	return api.SavePayees200JSONResponse(saved), nil
}
