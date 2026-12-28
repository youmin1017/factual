package server

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"

	"factual/apps/api/internal/api"
)

func statements(t *testing.T, b *browser, budget api.Budget, card api.Account) api.CardStatements {
	t.Helper()
	rec := b.do(http.MethodGet, budgetPath(budget, "/accounts/"+card.Id.String()+"/statements"), nil)
	wantStatus(t, rec, http.StatusOK)
	var out api.CardStatements
	decode(t, rec, &out)
	return out
}

func spend(account, category uuid.UUID, d time.Time, amount int64) api.TransactionInput {
	return api.TransactionInput{
		Id: uuid.New(), Date: date(d.Year(), d.Month(), d.Day()), Payee: "店家",
		Entries: []api.EntryInput{entry(account, &category, amount)},
	}
}

func pay(from, card uuid.UUID, d time.Time, amount int64) api.TransactionInput {
	return api.TransactionInput{
		Id: uuid.New(), Date: date(d.Year(), d.Month(), d.Day()),
		Entries: []api.EntryInput{entry(from, nil, -amount), entry(card, nil, amount)},
	}
}

func TestCardStatements(t *testing.T) {
	hs := newHarness(t)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	f := newLedgerFixture(t, admin)
	setClock := func(d time.Time) { hs.ledger.SetClock(func() time.Time { return d }) }
	defer setClock(testToday)
	closeAll := func() int {
		t.Helper()
		n, err := hs.ledger.CloseStatements(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		return n
	}
	update := func(a api.Account, card *api.CardSettings) *http.Response {
		rec := admin.do(http.MethodPut, budgetPath(f.budget, "/accounts/"+a.Id.String()), api.AccountUpdate{Name: a.Name, Closed: false, Card: card})
		return rec.Result()
	}
	ymdT := func(y int, m time.Month, d int) time.Time { return time.Date(y, m, d, 0, 0, 0, 0, time.UTC) }

	// Settings only on cards, autopay only from another budget account.
	settings := api.CardSettings{StatementDay: 5, DueDay: 25}
	if s := update(f.bank, &settings).StatusCode; s != http.StatusBadRequest {
		t.Fatalf("settings on a bank account: %d", s)
	}
	self := settings
	self.AutopayAccountId = &f.card.Id
	loanPays := settings
	loanPays.AutopayAccountId = &f.loan.Id
	short, letters := settings, settings
	short.LastFour, letters.LastFour = new("270"), new("27O0")
	for _, bad := range []api.CardSettings{self, loanPays, short, letters, {StatementDay: 0, DueDay: 25}} {
		if s := update(f.card, &bad).StatusCode; s != http.StatusBadRequest {
			t.Fatalf("%+v: %d", bad, s)
		}
	}
	limit := int64(80000)
	settings.CreditLimit = &limit
	settings.AutopayAccountId = &f.bank.Id
	settings.LastFour = new("0270")
	if s := update(f.card, &settings).StatusCode; s != http.StatusOK {
		t.Fatalf("card settings: %d", s)
	}
	for _, a := range listAccounts(t, admin, f.budget) {
		if a.Id == f.card.Id && (a.Card == nil || a.Card.StatementDay != 5 || *a.Card.CreditLimit != limit || a.Card.LastFour == nil || *a.Card.LastFour != "0270") {
			t.Fatalf("card reads back as %+v", a.Card)
		}
		if a.Id == f.bank.Id && a.Card != nil {
			t.Fatal("a bank account has card settings")
		}
	}

	// Today is 11/20: the open statement runs 11/06 to 12/05, due 12/25.
	got := statements(t, admin, f.budget, f.card)
	if got.Open == nil || got.Open.PeriodStart.String() != "2026-11-06" || got.Open.PeriodEnd.String() != "2026-12-05" || got.Open.DueDate.String() != "2026-12-25" {
		t.Fatalf("open statement %+v", got.Open)
	}
	lunch := spend(f.card.Id, f.food.Id, ymdT(2026, 11, 10), -1000)
	early := spend(f.card.Id, f.food.Id, ymdT(2026, 11, 3), -500)
	wantStatus(t, save(admin, f.budget, []api.TransactionInput{lunch, early, pay(f.bank.Id, f.card.Id, ymdT(2026, 11, 15), 300)}), http.StatusOK)
	got = statements(t, admin, f.budget, f.card)
	if got.Open.Charges != 1500 || got.Open.Payments != 300 || len(got.Statements) != 0 {
		t.Fatalf("before closing: %+v", got)
	}

	// 12/06: it closes with everything unbilled up to 12/05 (11/03 too).
	setClock(ymdT(2026, 12, 6))
	if n := closeAll(); n != 1 {
		t.Fatalf("closed %d", n)
	}
	if n := closeAll(); n != 0 {
		t.Fatalf("closed again: %d", n)
	}
	got = statements(t, admin, f.budget, f.card)
	st := got.Statements[0]
	if st.Charges != 1500 || st.Payments != 300 || st.AmountDue != 1200 || st.PreviousDue != 0 || st.State != api.Due || st.Remaining != 1200 {
		t.Fatalf("closed statement %+v", st)
	}
	if got.Open.PeriodStart.String() != "2026-12-06" || got.Open.PeriodEnd.String() != "2027-01-05" || got.Open.Charges != 0 {
		t.Fatalf("next open statement %+v", got.Open)
	}

	// A payment after closing counts toward it; a charge entered late with
	// an earlier date goes to the next one; editing a billed transaction
	// keeps it billed.
	lunch.Entries[0].Amount = -1100
	wantStatus(t, save(admin, f.budget, []api.TransactionInput{
		pay(f.bank.Id, f.card.Id, ymdT(2026, 12, 10), 500),
		spend(f.card.Id, f.food.Id, ymdT(2026, 12, 1), -200),
		lunch,
	}), http.StatusOK)
	got = statements(t, admin, f.budget, f.card)
	st = got.Statements[0]
	if st.Charges != 1600 || st.AmountDue != 1300 || st.Paid != 500 || st.Remaining != 800 || st.State != api.Partial {
		t.Fatalf("after paying part: %+v", st)
	}
	if got.Open.Charges != 200 || got.Open.Payments != 500 {
		t.Fatalf("open after a late charge: %+v", got.Open)
	}

	// Aligned with the bank's bill, then back to the computed amount.
	due := func(amount *int64) {
		t.Helper()
		rec := admin.do(http.MethodPut, budgetPath(f.budget, "/statements/"+st.Id.String()+"/due"), api.StatementDue{Amount: amount})
		wantStatus(t, rec, http.StatusNoContent)
	}
	bank := int64(1250)
	due(&bank)
	if st = statements(t, admin, f.budget, f.card).Statements[0]; st.AmountDue != 1250 || !st.Adjusted || st.Remaining != 750 || st.ComputedDue != 1300 {
		t.Fatalf("aligned: %+v", st)
	}
	due(nil)
	if st = statements(t, admin, f.budget, f.card).Statements[0]; st.AmountDue != 1300 || st.Adjusted {
		t.Fatalf("back to computed: %+v", st)
	}
	rec := admin.do(http.MethodPut, budgetPath(f.budget, "/statements/"+got.Open.Id.String()+"/due"), api.StatementDue{Amount: &bank})
	wantStatus(t, rec, http.StatusNotFound)

	// 1/26: the 1/05 statement closed with last time's rest; nothing paid
	// since and its due date (1/25) passed.
	setClock(ymdT(2027, 1, 26))
	if n := closeAll(); n != 1 {
		t.Fatalf("closed %d in January", n)
	}
	got = statements(t, admin, f.budget, f.card)
	latest, older := got.Statements[0], got.Statements[1]
	if latest.PreviousDue != 1300 || latest.Charges != 200 || latest.Payments != 500 || latest.AmountDue != 1000 || latest.State != api.Overdue {
		t.Fatalf("January statement %+v", latest)
	}
	if older.State != api.Settled {
		t.Fatalf("the older statement is %s", older.State)
	}

	// :defer takes the late charge (billed 1/05) out of that statement and
	// back; the register says where each entry is billed.
	billing := func(billed bool, ids ...uuid.UUID) api.BillingChanged {
		t.Helper()
		rec := admin.do(http.MethodPut, budgetPath(f.budget, "/accounts/"+f.card.Id.String()+"/billing"), api.BillingChange{TransactionIds: ids, Billed: billed})
		wantStatus(t, rec, http.StatusOK)
		var out api.BillingChanged
		decode(t, rec, &out)
		return out
	}
	var late api.Transaction
	for _, tx := range register(t, admin, f.budget, f.card) {
		if tx.Date.String() == "2026-12-01" {
			late = tx
		}
	}
	if s := late.Entries[0].StatementId; s == nil || *s != latest.Id {
		t.Fatalf("the late charge is billed in %v, want %s", s, latest.Id)
	}
	if got := billing(false, late.Id, lunch.Id); got.Changed != 1 || got.StatementId != latest.Id {
		t.Fatalf("deferred %+v (the lunch is in an older statement)", got)
	}
	if st := statements(t, admin, f.budget, f.card); st.Statements[0].AmountDue != 800 || st.Open.Charges != 200 {
		t.Fatalf("after deferring: %+v %+v", st.Statements[0], st.Open)
	}
	if got := billing(true, late.Id); got.Changed != 1 {
		t.Fatalf("billed back %+v", got)
	}
	if st := statements(t, admin, f.budget, f.card); st.Statements[0].AmountDue != 1000 {
		t.Fatalf("after billing it back: %+v", st.Statements[0])
	}

	// Paid in full.
	wantStatus(t, save(admin, f.budget, []api.TransactionInput{pay(f.bank.Id, f.card.Id, ymdT(2027, 1, 26), 1000)}), http.StatusOK)
	if latest = statements(t, admin, f.budget, f.card).Statements[0]; latest.State != api.Paid || latest.Remaining != 0 {
		t.Fatalf("paid: %+v", latest)
	}

	// Only cards have statements.
	wantStatus(t, admin.do(http.MethodGet, budgetPath(f.budget, "/accounts/"+f.bank.Id.String()+"/statements"), nil), http.StatusNotFound)
}

func listAccounts(t *testing.T, b *browser, budget api.Budget) []api.Account {
	t.Helper()
	rec := b.do(http.MethodGet, budgetPath(budget, "/accounts"), nil)
	wantStatus(t, rec, http.StatusOK)
	var out []api.Account
	decode(t, rec, &out)
	return out
}

func TestCardAutopay(t *testing.T) {
	hs := newHarness(t)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	f := newLedgerFixture(t, admin)
	ctx := context.Background()
	setClock := func(d time.Time) { hs.ledger.SetClock(func() time.Time { return d }) }
	defer setClock(testToday)
	ymdT := func(y int, m time.Month, d int) time.Time { return time.Date(y, m, d, 0, 0, 0, 0, time.UTC) }
	run := func() int {
		t.Helper()
		if _, err := hs.ledger.CloseStatements(ctx); err != nil {
			t.Fatal(err)
		}
		n, err := hs.ledger.PostAllDue(ctx)
		if err != nil {
			t.Fatal(err)
		}
		return n
	}
	setCard := func(c api.CardSettings) {
		t.Helper()
		rec := admin.do(http.MethodPut, budgetPath(f.budget, "/accounts/"+f.card.Id.String()), api.AccountUpdate{Name: f.card.Name, Card: &c})
		wantStatus(t, rec, http.StatusOK)
	}
	autopays := func() []api.Occurrence {
		t.Helper()
		var out []api.Occurrence
		for _, o := range upcoming(t, admin, f.budget, "2027-01-31") {
			if o.TransferAccountId != nil && *o.TransferAccountId == f.card.Id {
				out = append(out, o)
			}
		}
		return out
	}

	// 11/20: autopay from the bank on the 25th.
	setCard(api.CardSettings{StatementDay: 5, DueDay: 25, AutopayAccountId: &f.bank.Id})
	wantStatus(t, save(admin, f.budget, []api.TransactionInput{spend(f.card.Id, f.food.Id, ymdT(2026, 11, 10), -1000)}), http.StatusOK)
	if got := autopays(); len(got) != 0 {
		t.Fatalf("autopay before any statement closed: %+v", got)
	}
	// The schedules page lists it read-only (ADR-152), as the transfer it
	// posts, and cannot change it.
	var autopayID uuid.UUID
	if err := hs.pool.QueryRow(ctx, `select id from schedules where card_id = $1`, f.card.Id).Scan(&autopayID); err != nil {
		t.Fatal(err)
	}
	listed := listSchedules(t, admin, f.budget)
	if s, ok := listed[autopayID]; len(listed) != 1 || !ok || s.Managed == nil || s.Managed.Kind != api.ScheduleManagedKindAutopay ||
		s.Managed.AccountId != f.card.Id || s.AccountId != f.bank.Id || s.TransferAccountId == nil || *s.TransferAccountId != f.card.Id ||
		s.Amount != 0 || s.NextDate == nil || s.NextDate.String() != "2026-11-25" {
		t.Fatalf("schedules page lists %+v", listed)
	}
	if err := hs.pool.QueryRow(ctx, `select id from schedules where card_id = $1`, f.card.Id).Scan(&autopayID); err != nil {
		t.Fatal(err)
	}
	probs := wantProblems(t, saveSchedules(admin, f.budget, nil, autopayID))
	if probs[autopayID].Code != "autopay_schedule" {
		t.Fatalf("deleting the autopay schedule: %+v", probs)
	}

	// 11/26: the 11/25 occurrence pays no statement (none closed yet).
	setClock(ymdT(2026, 11, 26))
	if n := run(); n != 0 {
		t.Fatalf("posted %d before the first statement", n)
	}

	// 12/06: the statement closed asking 1,000, due 12/25; autopay shows
	// what is left after a payment made by hand.
	setClock(ymdT(2026, 12, 6))
	run()
	got := autopays()
	if len(got) != 1 || got[0].Date.String() != "2026-12-25" || got[0].Amount != -1000 || got[0].AccountId != f.bank.Id {
		t.Fatalf("autopay after closing: %+v", got)
	}
	wantStatus(t, save(admin, f.budget, []api.TransactionInput{pay(f.bank.Id, f.card.Id, ymdT(2026, 12, 10), 400)}), http.StatusOK)
	if got = autopays(); len(got) != 1 || got[0].Amount != -600 {
		t.Fatalf("autopay after paying 400: %+v", got)
	}

	// 12/26: it posted the rest; the statement is paid.
	setClock(ymdT(2026, 12, 26))
	if n := run(); n != 1 {
		t.Fatalf("posted %d on the due date", n)
	}
	if n := run(); n != 0 {
		t.Fatalf("posted again: %d", n)
	}
	st := statements(t, admin, f.budget, f.card).Statements[0]
	if st.Paid != 1000 || st.State != api.Paid {
		t.Fatalf("after autopay: %+v", st)
	}
	var pays int
	if err := hs.pool.QueryRow(ctx, `select count(*) from entries where pays_statement_id = $1 and amount = 600`, st.Id).Scan(&pays); err != nil || pays != 1 {
		t.Fatalf("autopay linked to its statement: %d %v", pays, err)
	}

	// Without an autopay account the schedule goes.
	setCard(api.CardSettings{StatementDay: 5, DueDay: 25})
	if err := hs.pool.QueryRow(ctx, `select count(*) from schedules where card_id = $1`, f.card.Id).Scan(&pays); err != nil || pays != 0 {
		t.Fatalf("autopay schedules left: %d %v", pays, err)
	}
}

// A card due N days after its statement day (結帳日 + N 天, ADR-148): its
// statements' due dates and its autopay follow the closing, whatever the
// month's length.
func TestCardDueAfterStatement(t *testing.T) {
	hs := newHarness(t)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	f := newLedgerFixture(t, admin)
	ctx := context.Background()
	setClock := func(d time.Time) { hs.ledger.SetClock(func() time.Time { return d }) }
	defer setClock(testToday)
	ymdT := func(y int, m time.Month, d int) time.Time { return time.Date(y, m, d, 0, 0, 0, 0, time.UTC) }
	setCard := func(c api.CardSettings) int {
		t.Helper()
		return admin.do(http.MethodPut, budgetPath(f.budget, "/accounts/"+f.card.Id.String()), api.AccountUpdate{Name: f.card.Name, Card: &c}).Code
	}

	// Days after the statement day go up to 60; a day of the month to 31.
	if code := setCard(api.CardSettings{StatementDay: 20, DueDay: 61, DueAfterStatement: true}); code != http.StatusBadRequest {
		t.Fatalf("61 days after: %d", code)
	}
	if code := setCard(api.CardSettings{StatementDay: 20, DueDay: 45}); code != http.StatusBadRequest {
		t.Fatalf("due day 45: %d", code)
	}

	// 1/25: closes on the 20th, due 18 days later, paid from the bank.
	setClock(ymdT(2027, 1, 25))
	if code := setCard(api.CardSettings{StatementDay: 20, DueDay: 18, DueAfterStatement: true, AutopayAccountId: &f.bank.Id}); code != http.StatusOK {
		t.Fatalf("settings: %d", code)
	}
	got := statements(t, admin, f.budget, f.card)
	if got.Card == nil || !got.Card.DueAfterStatement || got.Card.DueDay != 18 {
		t.Fatalf("settings read back: %+v", got.Card)
	}
	// The open statement closes on 2/20 and is due 3/10, past a short February.
	if got.Open == nil || got.Open.PeriodEnd.String() != "2027-02-20" || got.Open.DueDate.String() != "2027-03-10" {
		t.Fatalf("open statement: %+v", got.Open)
	}
	wantStatus(t, save(admin, f.budget, []api.TransactionInput{spend(f.card.Id, f.food.Id, ymdT(2027, 2, 3), -1000)}), http.StatusOK)

	// 2/21: it closed; the next one is due 3/20 + 18 = 4/7.
	setClock(ymdT(2027, 2, 21))
	if _, err := hs.ledger.CloseStatements(ctx); err != nil {
		t.Fatal(err)
	}
	got = statements(t, admin, f.budget, f.card)
	if len(got.Statements) != 1 || got.Statements[0].DueDate.String() != "2027-03-10" || got.Statements[0].AmountDue != 1000 {
		t.Fatalf("closed: %+v", got.Statements)
	}
	if got.Open == nil || got.Open.DueDate.String() != "2027-04-07" {
		t.Fatalf("next open statement: %+v", got.Open)
	}
	// The autopay runs on the due date.
	var autopays []api.Occurrence
	for _, o := range upcoming(t, admin, f.budget, "2027-03-31") {
		if o.TransferAccountId != nil && *o.TransferAccountId == f.card.Id {
			autopays = append(autopays, o)
		}
	}
	if len(autopays) != 1 || autopays[0].Date.String() != "2027-03-10" || autopays[0].Amount != -1000 {
		t.Fatalf("autopay: %+v", autopays)
	}
	setClock(ymdT(2027, 3, 10))
	if n, err := hs.ledger.PostAllDue(ctx); err != nil || n != 1 {
		t.Fatalf("posted %d on the due date: %v", n, err)
	}
	if st := statements(t, admin, f.budget, f.card).Statements[0]; st.State != api.Paid {
		t.Fatalf("after autopay: %+v", st)
	}
}

// A card whose settings are first saved after a closing, before that bill
// is due (ADR-169): the bill is closed with what the card had by then, so
// the first due date's autopay pays it. Once the due date has passed, no
// bill is made up.
func TestCardSetUpAfterClosing(t *testing.T) {
	hs := newHarness(t)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	f := newLedgerFixture(t, admin)
	ctx := context.Background()
	setClock := func(d time.Time) { hs.ledger.SetClock(func() time.Time { return d }) }
	defer setClock(testToday)
	ymd := func(y int, m time.Month, d int) time.Time { return time.Date(y, m, d, 0, 0, 0, 0, time.UTC) }
	run := func() int {
		t.Helper()
		if _, err := hs.ledger.CloseStatements(ctx); err != nil {
			t.Fatal(err)
		}
		n, err := hs.ledger.PostAllDue(ctx)
		if err != nil {
			t.Fatal(err)
		}
		return n
	}
	setCard := func(c api.CardSettings) {
		t.Helper()
		rec := admin.do(http.MethodPut, budgetPath(f.budget, "/accounts/"+f.card.Id.String()), api.AccountUpdate{Name: f.card.Name, Card: &c})
		wantStatus(t, rec, http.StatusOK)
	}

	setClock(ymd(2026, 11, 10))
	wantStatus(t, save(admin, f.budget, []api.TransactionInput{spend(f.card.Id, f.food.Id, ymd(2026, 11, 10), -1000)}), http.StatusOK)
	wantStatus(t, save(admin, f.budget, []api.TransactionInput{spend(f.card.Id, f.food.Id, ymd(2026, 11, 25), -200)}), http.StatusOK)

	// 12/04: closing on the 20th, due on the 5th (a Saturday: 12/07).
	setClock(ymd(2026, 12, 4))
	setCard(api.CardSettings{StatementDay: 20, DueDay: 5, AutopayAccountId: &f.bank.Id})
	got := statements(t, admin, f.budget, f.card)
	if len(got.Statements) != 1 {
		t.Fatalf("statements = %+v", got.Statements)
	}
	st := got.Statements[0]
	if st.PeriodEnd.String() != "2026-11-20" || st.DueDate.String() != "2026-12-07" || st.AmountDue != 1000 || st.State != api.Due {
		t.Fatalf("the bill closed before setting up = %+v", st)
	}
	if got.Open == nil || got.Open.PeriodStart.String() != "2026-11-21" || got.Open.Charges != 200 {
		t.Fatalf("open statement = %+v", got.Open)
	}
	setClock(ymd(2026, 12, 7))
	if n := run(); n != 1 {
		t.Fatalf("posted %d on the due date", n)
	}
	if st := statements(t, admin, f.budget, f.card).Statements[0]; st.State != api.Paid {
		t.Fatalf("after autopay: %+v", st)
	}

	// Set up after the due date: nothing is made up.
	other := newLedgerFixture(t, admin)
	setClock(ymd(2026, 11, 10))
	wantStatus(t, save(admin, other.budget, []api.TransactionInput{spend(other.card.Id, other.food.Id, ymd(2026, 11, 10), -1000)}), http.StatusOK)
	setClock(ymd(2026, 12, 8))
	rec := admin.do(http.MethodPut, budgetPath(other.budget, "/accounts/"+other.card.Id.String()),
		api.AccountUpdate{Name: other.card.Name, Card: &api.CardSettings{StatementDay: 20, DueDay: 5}})
	wantStatus(t, rec, http.StatusOK)
	if got := statements(t, admin, other.budget, other.card); len(got.Statements) != 0 {
		t.Fatalf("a bill made up after its due date: %+v", got.Statements)
	}
}
