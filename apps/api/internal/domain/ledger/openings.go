package ledger

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"slices"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"factual/apps/api/internal/domain/ledger/internal/db"
	"factual/apps/api/internal/shared/apperr"
)

// Opening balances of friend and group accounts (ADR-105, ADR-129,
// ADR-138). A user's account for a friend or a group, in the budget that
// friend or group is recorded in, holds the net position of all their
// shared expenses there (what the user paid less their shares); an account
// left in another budget, after the friend or group moved, holds nothing
// and is closed (deleted when it never had a transaction). What an
// account's own transactions do not make up is its opening balance (an
// `is_opening` transaction in the opening-balance category, so what the
// user is owed reaches the pool and what they owe comes out of it):
//
//   - a claimed placeholder's first budget opens its accounts with what the
//     expenses recorded before leave it (ADR-105);
//   - until M15 writes a transaction into every participant's budget, an
//     expense someone else records or changes is kept in it too, marked for
//     review (ADR-138);
//   - moving a friend or group to another budget (ADR-129) opens its new
//     account with the net position and closes the old one with the
//     opposite, its history kept.

// partyKey is a friend (direct expenses) or a group.
type partyKey struct{ friend, group uuid.UUID }

func (k partyKey) less(o partyKey) int {
	if (k.group == uuid.Nil) != (o.group == uuid.Nil) {
		if k.group != uuid.Nil {
			return -1
		}
		return 1
	}
	if c := slices.Compare(k.group[:], o.group[:]); c != 0 {
		return c
	}
	return slices.Compare(k.friend[:], o.friend[:])
}

// syncOpenings brings the opening balances of the user's friend and group
// accounts, in every budget of theirs, in step with the shared expenses
// and the budget each friend and group is recorded in. review marks a
// changed one for review (someone else changed the expenses); by is who
// caused it.
func (s *Service) syncOpenings(ctx context.Context, q *db.Queries, userID, by uuid.UUID, review bool) error {
	// Where each friend and group is recorded now.
	current := map[partyKey]uuid.UUID{}
	friends, err := q.ListFriends(ctx, db.ListFriendsParams{UserID: userID})
	if err != nil {
		return err
	}
	for _, f := range friends {
		if f.BudgetID.Valid {
			current[partyKey{friend: f.ID}] = f.BudgetID.UUID
		}
	}
	groups, err := q.ListGroups(ctx, db.ListGroupsParams{UserID: userID})
	if err != nil {
		return err
	}
	archived := map[partyKey]bool{}
	for _, g := range groups {
		if g.BudgetID.Valid {
			current[partyKey{group: g.ID}] = g.BudgetID.UUID
		}
		archived[partyKey{group: g.ID}] = g.Archived
	}
	writable, err := q.ListWritableBudgets(ctx, userID)
	if err != nil {
		return err
	}
	currency := map[uuid.UUID]string{}
	for _, b := range writable {
		currency[b.ID] = b.Currency
	}

	nets, err := q.ListNetPositions(ctx, userID)
	if err != nil {
		return err
	}
	type position struct {
		net      int64
		currency string
	}
	net := map[partyKey]position{}
	for _, n := range nets {
		k := partyKey{friend: n.FriendID}
		if n.GroupID.Valid {
			k = partyKey{group: n.GroupID.UUID}
		} else if n.FriendID == uuid.Nil {
			continue
		}
		p := net[k]
		if p.currency != "" && p.currency != n.Currency {
			slog.Warn("shared expenses in two currencies", "user", userID, "currencies", p.currency+","+n.Currency)
		}
		net[k] = position{net: p.net + n.Net, currency: n.Currency}
	}

	accounts, err := q.ListPartyAccounts(ctx, userID)
	if err != nil {
		return err
	}
	byParty := map[partyKey][]db.ListPartyAccountsRow{}
	for _, a := range accounts {
		k := partyKey{friend: a.FriendUserID.UUID, group: a.GroupID.UUID}
		byParty[k] = append(byParty[k], a)
	}

	keys := make([]partyKey, 0, len(current))
	for k := range current {
		keys = append(keys, k)
	}
	slices.SortFunc(keys, partyKey.less)
	o := openings{s: s, q: q, by: by, review: review}
	for _, k := range keys {
		cur := current[k]
		if _, ok := currency[cur]; !ok {
			continue // a budget the user cannot write in: left alone
		}
		p := net[k]
		if p.currency != "" && p.currency != currency[cur] {
			slog.Warn("shared expenses in another currency than their budget", "user", userID, "currency", p.currency, "budget", cur)
			continue
		}
		here := false
		for _, a := range byParty[k] {
			if _, ok := currency[a.BudgetID]; !ok {
				continue
			}
			target := int64(0)
			if a.BudgetID == cur {
				target, here = p.net, true
			}
			if err := o.set(ctx, a, target-a.Recorded); err != nil {
				return err
			}
			if a.BudgetID == cur {
				// Back in a budget it had left: open again (an archived
				// group's account stays closed).
				if a.Closed && !archived[k] {
					if err := q.SetAccountClosed(ctx, db.SetAccountClosedParams{BudgetID: a.BudgetID, ID: a.ID, Closed: false}); err != nil {
						return err
					}
				}
				continue
			}
			// Left behind by a move: gone when it never had a transaction,
			// closed with its history otherwise.
			if !a.HasActivity {
				if _, err := q.DeleteAccount(ctx, db.DeleteAccountParams{BudgetID: a.BudgetID, ID: a.ID}); err != nil {
					return err
				}
			} else if !a.Closed {
				if err := q.SetAccountClosed(ctx, db.SetAccountClosedParams{BudgetID: a.BudgetID, ID: a.ID, Closed: true}); err != nil {
					return err
				}
			}
		}
		if !here && p.net != 0 {
			account, err := s.splittingAccount(ctx, q, cur, k)
			if err != nil {
				return err
			}
			if err := o.set(ctx, db.ListPartyAccountsRow{ID: account, BudgetID: cur}, p.net); err != nil {
				return err
			}
		}
	}
	return nil
}

// openings writes opening balances.
type openings struct {
	s      *Service
	q      *db.Queries
	by     uuid.UUID
	review bool
}

// set makes the account's opening balance amount: changed, made, or taken
// away at zero.
func (o openings) set(ctx context.Context, a db.ListPartyAccountsRow, amount int64) error {
	q := o.q
	switch {
	case a.OpeningTx != uuid.Nil && amount == 0:
		return q.DeleteOpening(ctx, db.DeleteOpeningParams{BudgetID: a.BudgetID, ID: a.OpeningTx})
	case a.OpeningTx != uuid.Nil && amount != a.Opening:
		if err := q.SetOpeningAmount(ctx, db.SetOpeningAmountParams{BudgetID: a.BudgetID, ID: a.OpeningEntry, Amount: amount}); err != nil {
			return err
		}
		return o.mark(ctx, a.BudgetID, a.OpeningTx)
	case a.OpeningTx == uuid.Nil && amount != 0:
		category, err := q.GetSystemCategory(ctx, db.GetSystemCategoryParams{
			BudgetID: a.BudgetID, SystemKey: pgtype.Text{String: openingBalanceKey, Valid: true},
		})
		if err != nil {
			return err
		}
		tx, err := q.CreateOpeningTransaction(ctx, db.CreateOpeningTransactionParams{
			BudgetID: a.BudgetID, Date: o.s.today(), CreatedBy: uuid.NullUUID{UUID: o.by, Valid: true},
		})
		if err != nil {
			return err
		}
		if err := q.CreateEntry(ctx, db.CreateEntryParams{
			BudgetID: a.BudgetID, TransactionID: tx, AccountID: a.ID, CategoryID: uuid.NullUUID{UUID: category, Valid: true},
			Amount: amount, Memo: "", Cleared: db.ClearedStateCleared,
		}); err != nil {
			return err
		}
		return o.mark(ctx, a.BudgetID, tx)
	}
	return nil
}

func (o openings) mark(ctx context.Context, budgetID, tx uuid.UUID) error {
	if !o.review {
		return nil
	}
	return o.q.MarkTransactionForReview(ctx, db.MarkTransactionForReviewParams{BudgetID: budgetID, ID: tx})
}

// checkSplittingCurrency refuses a first budget whose currency is not that
// of the shared expenses its user already takes part in (a claimed
// placeholder, ADR-132): their friend and group accounts open in it.
func checkSplittingCurrency(ctx context.Context, q *db.Queries, userID uuid.UUID, currency string) error {
	rows, err := q.ListNetPositions(ctx, userID)
	if err != nil {
		return err
	}
	for _, r := range rows {
		if r.Currency != currency {
			return apperr.New(http.StatusConflict, "splitting_currency",
				fmt.Sprintf("your shared expenses are in %s; make the budget in %s", r.Currency, r.Currency))
		}
	}
	return nil
}

// splittingAccount is the budget's account for a friend or group, opened
// under the friend's or group's name (made unique among the budget's
// accounts) when missing.
func (s *Service) splittingAccount(ctx context.Context, q *db.Queries, budgetID uuid.UUID, k partyKey) (uuid.UUID, error) {
	friend := uuid.NullUUID{UUID: k.friend, Valid: k.group == uuid.Nil}
	group := uuid.NullUUID{UUID: k.group, Valid: k.group != uuid.Nil}
	id, err := q.GetSplittingAccount(ctx, db.GetSplittingAccountParams{BudgetID: budgetID, FriendID: friend, GroupID: group})
	if err == nil || !isNoRows(err) {
		return id, err
	}
	var name string
	if group.Valid {
		name, err = q.GetGroupName(ctx, k.group)
	} else {
		name, err = q.GetUserDisplayName(ctx, k.friend)
	}
	if err != nil {
		return uuid.Nil, err
	}
	names, err := q.ListAccountNames(ctx, budgetID)
	if err != nil {
		return uuid.Nil, err
	}
	name = freeName(name, names)
	if group.Valid {
		return q.CreateGroupAccount(ctx, db.CreateGroupAccountParams{BudgetID: budgetID, Name: name, GroupID: group})
	}
	return q.CreateFriendAccount(ctx, db.CreateFriendAccountParams{BudgetID: budgetID, Name: name, FriendUserID: friend})
}

// freeName is name, or name with the first number that no account has.
func freeName(name string, taken []string) string {
	if !slices.Contains(taken, name) {
		return name
	}
	for i := 2; ; i++ {
		if n := fmt.Sprintf("%s %d", name, i); !slices.Contains(taken, n) {
			return n
		}
	}
}

// syncAll keeps the opening balances of everyone in a scope in step after
// the caller changed its expenses: the caller's own (their transactions may
// have moved between budgets) and, marked for review, the other registered
// members' (ADR-138).
func (s *Service) syncAll(ctx context.Context, q *db.Queries, caller uuid.UUID, scope splitScope) error {
	if err := s.syncOpenings(ctx, q, caller, caller, false); err != nil {
		return err
	}
	ids := make([]uuid.UUID, 0, len(scope.members))
	for id := range scope.members {
		if id != caller {
			ids = append(ids, id)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	users, err := q.ListSplittingUsers(ctx, ids)
	if err != nil {
		return err
	}
	slices.SortFunc(users, func(a, b uuid.UUID) int { return slices.Compare(a[:], b[:]) })
	for _, id := range users {
		if err := s.syncOpenings(ctx, q, id, caller, true); err != nil {
			return err
		}
	}
	return nil
}
