package server

import (
	"net/http"
	"testing"

	"github.com/google/uuid"

	"factual/apps/api/internal/api"
)

// Which budget each friend and group is recorded in (ADR-129): picked on
// the 分帳 page; moving one with transactions opens its account in the new
// budget with the net position and closes the old one.

func accountOf(t *testing.T, b *browser, budget api.Budget, friend, group *uuid.UUID) *api.Account {
	t.Helper()
	for _, a := range listAccounts(t, b, budget) {
		if (friend != nil && a.FriendId != nil && *a.FriendId == *friend) || (group != nil && a.GroupId != nil && *a.GroupId == *group) {
			return &a
		}
	}
	return nil
}

func TestPartyBudgets(t *testing.T) {
	hs := newHarness(t)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	me, _ := admin.me()
	f := newLedgerFixture(t, admin) // 家用, the default
	trips := createBudget(t, admin, "旅行", true)
	tripBank := createAccount(t, admin, trips, accountInput("旅費", api.NewAccountKindBank, true, 10000))
	rec := admin.do(http.MethodPost, "/api/budgets", api.BudgetCreate{Name: "美金", Currency: "USD"})
	wantStatus(t, rec, http.StatusCreated)
	var usd api.Budget
	decode(t, rec, &usd)

	// A new group recorded in 旅行 from the start, and a friend.
	ming, trip := uuid.New(), uuid.New()
	if code, probs := saveSplitting(admin, api.SplittingBatch{
		Friends: []api.FriendUpsert{{Id: ming, DisplayName: "小明"}},
		Groups:  []api.GroupUpsert{{Id: trip, Name: "花蓮", Members: []uuid.UUID{ming}}},
		Budgets: []api.PartyBudget{{PartyId: trip, BudgetId: &trips.Id}},
	}); code != http.StatusOK {
		t.Fatalf("batch = %d %+v", code, probs)
	}
	g := groupNamed(t, admin, trip)
	if g.BudgetId == nil || *g.BudgetId != trips.Id || g.Currency != "TWD" || accountOf(t, admin, trips, nil, &trip) == nil {
		t.Fatalf("group = %+v", g)
	}
	if accountOf(t, admin, f.budget, nil, &trip) != nil {
		t.Fatal("the group has an account in the default budget too")
	}

	// Only budgets the caller writes in, of the right currency.
	nowhere := uuid.New()
	_, probs := saveSplitting(admin, api.SplittingBatch{Budgets: []api.PartyBudget{{PartyId: trip, BudgetId: &usd.Id}}})
	if probs[trip].Code != "budget_currency" {
		t.Fatalf("usd = %+v", probs)
	}
	_, probs = saveSplitting(admin, api.SplittingBatch{Budgets: []api.PartyBudget{{PartyId: ming, BudgetId: &nowhere}}})
	if probs[ming].Code != "budget_not_writable" {
		t.Fatalf("nowhere = %+v", probs)
	}

	// Dinner with 小明 in 家用: 小明 owes 1,200 there.
	friend := listFriends(t, admin)[ming]
	dinner := api.SharedExpenseInput{
		Id: uuid.New(), Kind: api.SharedKindExpense, Date: day(5), Description: "晚餐", Total: 2400,
		SplitMethod: api.Equal, Payers: []api.SharedPayer{{UserId: me.Id, Amount: 2400}},
		Shares:    []api.SharedShareInput{{UserId: me.Id}, {UserId: ming}},
		AccountId: &f.bank.Id, CategoryId: &f.food.Id,
	}
	if code, probs := saveShared(admin, friend, []api.SharedExpenseInput{dinner}); code != http.StatusOK {
		t.Fatalf("dinner = %d %+v", code, probs)
	}
	old := accountOf(t, admin, f.budget, &ming, nil)
	if old == nil || old.Balance != 1200 {
		t.Fatalf("old account = %+v", old)
	}

	// Moving 小明 to 旅行: the new account opens with 1,200, the old one is
	// closed at zero with its history.
	if code, probs := saveSplitting(admin, api.SplittingBatch{Budgets: []api.PartyBudget{{PartyId: ming, BudgetId: &trips.Id}}}); code != http.StatusOK {
		t.Fatalf("move = %d %+v", code, probs)
	}
	moved := accountOf(t, admin, trips, &ming, nil)
	old = accountOf(t, admin, f.budget, &ming, nil)
	if moved == nil || moved.Balance != 1200 || old == nil || old.Balance != 0 || !old.Closed {
		t.Fatalf("after the move: new %+v, old %+v", moved, old)
	}
	if got := summary(t, admin, f.budget); got.Pool+got.EnvelopeBalance != balanceOf(t, admin, f.budget, f.bank.Id)+balanceOf(t, admin, f.budget, f.card.Id) {
		t.Fatalf("家用 no longer balances: %+v", got)
	}
	friend = listFriends(t, admin)[ming]
	if friend.BudgetId == nil || *friend.BudgetId != trips.Id || friend.Balance != 1200 {
		t.Fatalf("friend after the move = %+v", friend)
	}

	// Changing the dinner writes it in 旅行 now; 家用 keeps nothing of it.
	var food *uuid.UUID
	for _, c := range listCategories(t, admin, trips) {
		if c.Kind == api.CategoryKindExpense && !c.IsSystem && c.ParentId != nil {
			food = &c.Id
			break
		}
	}
	dinner.Total, dinner.Payers[0].Amount = 3000, 3000
	dinner.AccountId, dinner.CategoryId = &tripBank.Id, food
	if code, probs := saveShared(admin, friend, []api.SharedExpenseInput{dinner}); code != http.StatusOK {
		t.Fatalf("dinner again = %d %+v", code, probs)
	}
	if got := balanceOf(t, admin, trips, moved.Id); got != 1500 {
		t.Fatalf("new account = %d, want 1500", got)
	}
	// Its old account had nothing else and is gone.
	if a := accountOf(t, admin, f.budget, &ming, nil); a != nil {
		t.Fatalf("the old account stays without a transaction: %+v", a)
	}
	if got := balanceOf(t, admin, f.budget, f.bank.Id); got != 50000 {
		t.Fatalf("家用's bank = %d: the dinner is still paid from it", got)
	}

	// Back to the default budget: an account opens there again.
	if code, probs := saveSplitting(admin, api.SplittingBatch{Budgets: []api.PartyBudget{{PartyId: ming, BudgetId: nil}}}); code != http.StatusOK {
		t.Fatalf("back = %d %+v", code, probs)
	}
	old = accountOf(t, admin, f.budget, &ming, nil)
	if old == nil || old.Closed || old.Balance != 1500 {
		t.Fatalf("back home = %+v", old)
	}
	if a := accountOf(t, admin, trips, &ming, nil); a == nil || a.Balance != 0 || !a.Closed {
		t.Fatalf("旅行's account = %+v, want closed at 0 with the dinner", a)
	}
	// And to 旅行 again: its closed account opens again with what is owed.
	if code, probs := saveSplitting(admin, api.SplittingBatch{Budgets: []api.PartyBudget{{PartyId: ming, BudgetId: &trips.Id}}}); code != http.StatusOK {
		t.Fatalf("again = %d %+v", code, probs)
	}
	if a := accountOf(t, admin, trips, &ming, nil); a == nil || a.Id != moved.Id || a.Closed || a.Balance != 1500 {
		t.Fatalf("旅行's account again = %+v", a)
	}
}

func groupNamed(t *testing.T, b *browser, id uuid.UUID) api.Group {
	t.Helper()
	rec := b.do(http.MethodGet, "/api/groups", nil)
	wantStatus(t, rec, http.StatusOK)
	var list []api.Group
	decode(t, rec, &list)
	for _, g := range list {
		if g.Id == id {
			return g
		}
	}
	t.Fatalf("group %s not listed", id)
	return api.Group{}
}
