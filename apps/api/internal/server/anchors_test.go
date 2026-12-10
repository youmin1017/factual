package server

import (
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"factual/apps/api/internal/api"
)

// Integration tests of balances kept by opening balances and adjustments
// (ADR-150).

func october(d int) openapi_types.Date {
	return openapi_types.Date{Time: time.Date(2026, 10, d, 0, 0, 0, 0, time.UTC)}
}

// accountBalance is the account's balance as the accounts list reports it.
func accountBalance(t *testing.T, b *browser, budget api.Budget, account api.Account) int64 {
	t.Helper()
	var accounts []api.Account
	decode(t, b.do(http.MethodGet, budgetPath(budget, "/accounts"), nil), &accounts)
	for _, a := range accounts {
		if a.Id == account.Id {
			return a.Balance
		}
	}
	t.Fatalf("account %s not listed", account.Name)
	return 0
}

// keptAmount is the amount of the transaction's entry on the account.
func keptAmount(t *testing.T, b *browser, budget api.Budget, account api.Account, id uuid.UUID) (int64, api.Transaction) {
	t.Helper()
	for _, tx := range register(t, b, budget, account) {
		if tx.Id == id {
			return tx.Entries[0].Amount, tx
		}
	}
	t.Fatalf("transaction %s not in the register", id)
	return 0, api.Transaction{}
}

func TestOpeningBalanceKeepsItsBalance(t *testing.T) {
	hs := newHarness(t)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	f := newLedgerFixture(t, admin) // 台新 opens with 50000 on 11/1

	bank := register(t, admin, f.budget, f.bank)
	opening := bank[0]
	if !opening.IsOpening || opening.AnchorBalance == nil || *opening.AnchorBalance != 50000 {
		t.Fatalf("opening = %+v", opening)
	}

	// Spending entered later but dated before the account was opened is
	// already in its opening balance.
	old := uuid.New()
	wantStatus(t, save(admin, f.budget, []api.TransactionInput{
		{Id: old, Date: october(20), Payee: "牙醫", Entries: []api.EntryInput{entry(f.bank.Id, &f.food.Id, -4000)}},
	}), http.StatusOK)
	if got := accountBalance(t, admin, f.budget, f.bank); got != 50000 {
		t.Fatalf("balance after an earlier expense = %d, want 50000", got)
	}
	if amount, _ := keptAmount(t, admin, f.budget, f.bank, opening.Id); amount != 54000 {
		t.Fatalf("opening amount = %d, want 54000", amount)
	}
	// It is history (ADR-199): it is not taken from its envelope, and the
	// pool gets the opening balance as it was typed, the expense counted in
	// it on the opening's day.
	if s := summary(t, admin, f.budget); s.OnBudgetBalance != 50000 || s.Pool != 50000 || s.EnvelopeBalance != 0 {
		t.Fatalf("summary = %+v", s)
	}
	if oct, envs := budgetMonth(t, admin, f.budget, "2026-10"); envs[f.food.Id].Activity != 0 || oct.Income != 0 {
		t.Fatalf("october = %+v", oct)
	}
	if nov, envs := budgetMonth(t, admin, f.budget, "2026-11"); envs[f.food.Id].Carried != 0 || nov.Income != 50000 {
		t.Fatalf("november = %+v", nov)
	}

	// Later spending counts as before; one on the opening day too.
	later := uuid.New()
	wantStatus(t, save(admin, f.budget, []api.TransactionInput{
		{Id: later, Date: day(1), Payee: "超市", Entries: []api.EntryInput{entry(f.bank.Id, &f.food.Id, -1000)}},
	}), http.StatusOK)
	if got := accountBalance(t, admin, f.budget, f.bank); got != 49000 {
		t.Fatalf("balance after a same-day expense = %d, want 49000", got)
	}
	if _, envs := budgetMonth(t, admin, f.budget, "2026-11"); envs[f.food.Id].Activity != -1000 {
		t.Fatalf("november food = %+v, want the same-day expense only", envs[f.food.Id])
	}

	// Typing another amount moves the balance it keeps by the difference
	// (what the register sends), and a client that sends no balance keeps it.
	cat := opening.Entries[0].CategoryId
	wantStatus(t, save(admin, f.budget, []api.TransactionInput{
		{Id: opening.Id, Date: day(1), AnchorBalance: ptr(int64(60000)), Entries: []api.EntryInput{entry(f.bank.Id, cat, 64000)}},
	}), http.StatusOK)
	if got := accountBalance(t, admin, f.budget, f.bank); got != 59000 {
		t.Fatalf("balance after changing the opening = %d, want 59000", got)
	}
	wantStatus(t, save(admin, f.budget, []api.TransactionInput{
		{Id: opening.Id, Date: day(1), Note: "期初餘額", Entries: []api.EntryInput{entry(f.bank.Id, cat, 1)}},
	}), http.StatusOK)
	if got := accountBalance(t, admin, f.budget, f.bank); got != 59000 {
		t.Fatalf("balance after saving without a balance = %d, want 59000", got)
	}

	// Deleting the earlier expense gives the opening its first amount back.
	wantStatus(t, save(admin, f.budget, nil, old), http.StatusOK)
	if amount, _ := keptAmount(t, admin, f.budget, f.bank, opening.Id); amount != 60000 {
		t.Fatalf("opening amount after the delete = %d, want 60000", amount)
	}
}

func TestBalanceAdjustment(t *testing.T) {
	hs := newHarness(t)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	f := newLedgerFixture(t, admin)

	// The bank shows 45000 at the end of 11/10, after that day's lunch.
	lunch, adjust := uuid.New(), uuid.New()
	wantStatus(t, save(admin, f.budget, []api.TransactionInput{
		{Id: lunch, Date: day(10), Payee: "午餐", Entries: []api.EntryInput{entry(f.bank.Id, &f.food.Id, -300)}},
		// The category is the server's to set on a budget account.
		{Id: adjust, Date: day(10), Payee: "餘額調整", AnchorBalance: ptr(int64(45000)), Entries: []api.EntryInput{entry(f.bank.Id, nil, 0)}},
	}), http.StatusOK)
	if got := accountBalance(t, admin, f.budget, f.bank); got != 45000 {
		t.Fatalf("balance = %d, want 45000", got)
	}
	amount, tx := keptAmount(t, admin, f.budget, f.bank, adjust)
	// An adjustment has a system category of its own (ADR-200); the
	// opening keeps 期初餘額.
	system := map[uuid.UUID]api.CategorySystemKey{}
	var adjustment uuid.UUID
	for _, c := range listCategories(t, admin, f.budget) {
		if c.SystemKey != nil {
			system[c.Id] = *c.SystemKey
			if *c.SystemKey == api.BalanceAdjustment {
				adjustment = c.Id
			}
		}
	}
	if amount != 45000-50000+300 || tx.IsOpening || tx.Entries[0].CategoryId == nil || system[*tx.Entries[0].CategoryId] != api.BalanceAdjustment {
		t.Fatalf("adjustment = %d, %+v", amount, tx)
	}
	if opening := register(t, admin, f.budget, f.bank)[0]; system[*opening.Entries[0].CategoryId] != api.OpeningBalance {
		t.Fatalf("opening = %+v", opening)
	}
	// Picked as a category without a balance (the phone, the connector), it
	// keeps the balance its account has at the end of its day with its
	// amount, worked out by the server (ADR-204).
	picked := uuid.New()
	wantStatus(t, save(admin, f.budget, []api.TransactionInput{
		{Id: picked, Date: day(12), Entries: []api.EntryInput{entry(f.card.Id, &adjustment, -250)}},
	}), http.StatusOK)
	if amount, tx := keptAmount(t, admin, f.budget, f.card, picked); amount != -250 || tx.AnchorBalance == nil || *tx.AnchorBalance != -250 {
		t.Fatalf("picked adjustment = %d, %+v", amount, tx)
	}
	wantStatus(t, save(admin, f.budget, []api.TransactionInput{
		{Id: uuid.New(), Date: day(11), Payee: "便利商店", Entries: []api.EntryInput{entry(f.card.Id, &f.principal.Id, -100)}},
	}), http.StatusOK)
	if got := accountBalance(t, admin, f.budget, f.card); got != -250 {
		t.Fatalf("card after an earlier expense = %d, want -250", got)
	}

	// Something forgotten before it is absorbed; something after it counts.
	wantStatus(t, save(admin, f.budget, []api.TransactionInput{
		{Id: uuid.New(), Date: day(5), Payee: "書店", Entries: []api.EntryInput{entry(f.bank.Id, &f.food.Id, -700)}},
		{Id: uuid.New(), Date: day(11), Payee: "咖啡", Entries: []api.EntryInput{entry(f.bank.Id, &f.food.Id, -100)}},
	}), http.StatusOK)
	if got := accountBalance(t, admin, f.budget, f.bank); got != 44900 {
		t.Fatalf("balance = %d, want 44900", got)
	}
	// Unlike before the opening, what is absorbed by an adjustment still
	// comes out of its envelope (ADR-199): the adjustment explained less.
	if _, envs := budgetMonth(t, admin, f.budget, "2026-11"); envs[f.food.Id].Activity != -300-700-100 {
		t.Fatalf("november food = %+v", envs[f.food.Id])
	}
	// The opening balance still keeps its own: before it nothing changed.
	if amount, _ := keptAmount(t, admin, f.budget, f.bank, register(t, admin, f.budget, f.bank)[0].Id); amount != 50000 {
		t.Fatalf("opening amount = %d, want 50000", amount)
	}

	// A transaction already saved becomes an adjustment when the register
	// picks 餘額調整 for it (ADR-200): its amount is the change, and from
	// then on it keeps the balance.
	tip := uuid.New()
	wantStatus(t, save(admin, f.budget, []api.TransactionInput{
		{Id: tip, Date: day(11), Payee: "差額", Entries: []api.EntryInput{entry(f.bank.Id, &f.food.Id, 50)}},
	}), http.StatusOK)
	wantStatus(t, save(admin, f.budget, []api.TransactionInput{
		{Id: tip, Date: day(11), Payee: "差額", AnchorBalance: ptr(int64(44950)), Entries: []api.EntryInput{entry(f.bank.Id, &adjustment, 50)}},
	}), http.StatusOK)
	if amount, tx := keptAmount(t, admin, f.budget, f.bank, tip); amount != 50 || tx.AnchorBalance == nil || system[*tx.Entries[0].CategoryId] != api.BalanceAdjustment {
		t.Fatalf("made an adjustment = %d, %+v", amount, tx)
	}
	wantStatus(t, save(admin, f.budget, []api.TransactionInput{
		{Id: uuid.New(), Date: day(9), Payee: "補記", Entries: []api.EntryInput{entry(f.bank.Id, &f.food.Id, -200)}},
	}), http.StatusOK)
	if got := accountBalance(t, admin, f.budget, f.bank); got != 44950 {
		t.Fatalf("balance after an earlier expense = %d, want 44950", got)
	}

	// Only one entry, and only on accounts whose balance is kept by hand.
	twice, onLoan := uuid.New(), uuid.New()
	probs := wantProblems(t, save(admin, f.budget, []api.TransactionInput{
		{Id: twice, Date: day(12), AnchorBalance: ptr(int64(1)), Entries: []api.EntryInput{
			entry(f.bank.Id, nil, -1), entry(f.card.Id, nil, 1),
		}},
		{Id: onLoan, Date: day(12), AnchorBalance: ptr(int64(-500000)), Entries: []api.EntryInput{entry(f.loan.Id, nil, 0)}},
	}))
	if probs[twice].Code != "anchor_shape" || probs[onLoan].Code != "anchor_account" {
		t.Fatalf("problems = %+v", probs)
	}
}
