package server

import (
	"context"
	"net/http"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"factual/apps/api/internal/api"
)

// Integration tests of cards one bank takes one sum for (ADR-251): cards of
// a limit group whose autopay is from the same account on the same day.

type autopayFixture struct {
	ledgerFixture
	hs    *harness
	b     *browser
	cards map[string]api.AccountInput
}

const (
	jcbCard, dawhoCard = "永豐JCB", "永豐大戶卡"
	laterCard          = "永豐晚扣卡"
	aloneCard          = "國泰卡"
)

// newAutopayFixture has two cards of a group due on the 25th, one of the
// group due on the 28th and one in no group due on the 25th, each owing
// what its closed statement asks (12/05, today 12/06).
func newAutopayFixture(t *testing.T) autopayFixture {
	t.Helper()
	hs := newHarness(t)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	f := autopayFixture{ledgerFixture: newLedgerFixture(t, admin), hs: hs, b: admin, cards: map[string]api.AccountInput{}}
	group := uuid.New()
	var inputs []api.AccountInput
	for i, c := range []struct {
		name  string
		due   int
		group bool
	}{{jcbCard, 25, true}, {dawhoCard, 25, true}, {laterCard, 28, true}, {aloneCard, 25, false}} {
		settings := &api.CardSettings{StatementDay: 5, DueDay: int32(c.due), AutopayAccountId: &f.bank.Id}
		if c.group {
			settings = inGroup(group, "永豐信用卡", 90000, nil)
			settings.DueDay, settings.AutopayAccountId = int32(c.due), &f.bank.Id
		}
		in := newCard(c.name, 0, settings)
		in.SortOrder = int32(10 + i)
		f.cards[c.name] = in
		inputs = append(inputs, in)
	}
	if code, probs := saveAccounts(t, admin, f.budget, inputs); code != http.StatusOK {
		t.Fatalf("cards = %d %+v", code, probs)
	}
	at := time.Date(2026, 11, 10, 0, 0, 0, 0, time.UTC)
	wantStatus(t, save(admin, f.budget, []api.TransactionInput{
		spend(f.id(jcbCard), f.food.Id, at, -5000), spend(f.id(dawhoCard), f.food.Id, at, -3000),
		spend(f.id(laterCard), f.food.Id, at, -700), spend(f.id(aloneCard), f.food.Id, at, -900),
	}), http.StatusOK)
	f.on(t, 12, 6)
	t.Cleanup(func() { hs.ledger.SetClock(func() time.Time { return testToday }) })
	return f
}

func (f autopayFixture) id(card string) uuid.UUID { return f.cards[card].Id }

// on makes it that day and runs the scheduler, answering how many it posted.
func (f autopayFixture) on(t *testing.T, month time.Month, d int) int {
	t.Helper()
	f.hs.ledger.SetClock(func() time.Time { return time.Date(2026, month, d, 9, 0, 0, 0, time.UTC) })
	if _, err := f.hs.ledger.CloseStatements(context.Background()); err != nil {
		t.Fatal(err)
	}
	n, err := f.hs.ledger.PostAllDue(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	return n
}

// paid is what each occurrence to come pays each card, by its date.
func (f autopayFixture) paid(t *testing.T) map[string]map[string]int64 {
	t.Helper()
	out := map[string]map[string]int64{}
	names := map[uuid.UUID]string{}
	for name, c := range f.cards {
		names[c.Id] = name
	}
	for _, o := range upcoming(t, f.b, f.budget, "2026-12-31") {
		key := o.Date.String()
		if out[key] != nil {
			key += "+" // another payment of the day
		}
		parts := map[string]int64{}
		if o.Entries == nil {
			parts[names[*o.TransferAccountId]] = -o.Amount
		} else {
			var sum int64
			for _, e := range *o.Entries {
				if e.AccountId == f.bank.Id {
					sum += e.Amount
				} else {
					parts[names[e.AccountId]] += e.Amount
				}
			}
			if sum != o.Amount {
				t.Fatalf("%+v: amount %d, entries %d", o, o.Amount, sum)
			}
		}
		out[key] = parts
	}
	return out
}

func (f autopayFixture) wantPaid(t *testing.T, when string, want map[string]map[string]int64) {
	t.Helper()
	got := f.paid(t)
	same := len(got) == len(want)
	for date, parts := range want {
		same = same && len(got[date]) == len(parts)
		for card, amount := range parts {
			same = same && got[date][card] == amount
		}
	}
	if !same {
		t.Fatalf("%s: upcoming = %v, want %v", when, got, want)
	}
}

// first is the occurrence that pays the group's cards on the 25th.
func (f autopayFixture) first(t *testing.T) api.Occurrence {
	t.Helper()
	for _, o := range upcoming(t, f.b, f.budget, "2026-12-31") {
		if o.TransferAccountId != nil && *o.TransferAccountId == f.id(jcbCard) {
			return o
		}
	}
	t.Fatal("no payment of the group")
	return api.Occurrence{}
}

func (f autopayFixture) bankPayments(t *testing.T) []api.Transaction {
	t.Helper()
	var out []api.Transaction
	for _, tx := range register(t, f.b, f.budget, f.bank) {
		if len(tx.Entries) > 1 {
			out = append(out, tx)
		}
	}
	return out
}

func (f autopayFixture) remaining(t *testing.T, card string) int64 {
	t.Helper()
	return statements(t, f.b, f.budget, api.Account{Id: f.id(card)}).Statements[0].Remaining
}

func TestAutopayOfAGroupIsOnePayment(t *testing.T) {
	f := newAutopayFixture(t)
	all := map[string]map[string]int64{
		"2026-12-25": {jcbCard: 5000, dawhoCard: 3000}, "2026-12-25+": {aloneCard: 900}, "2026-12-28": {laterCard: 700},
	}
	f.wantPaid(t, "after closing", all)

	// The day comes, for two servers at once: one transaction for the two
	// cards, one for the card in no group; the third of the group is later.
	f.hs.ledger.SetClock(func() time.Time { return time.Date(2026, 12, 25, 9, 0, 0, 0, time.UTC) })
	var wg sync.WaitGroup
	for range 4 {
		wg.Go(func() {
			if _, err := f.hs.ledger.PostAllDue(context.Background()); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	txs := f.bankPayments(t)
	if len(txs) != 2 {
		t.Fatalf("posted %+v", txs)
	}
	for _, tx := range txs {
		var out int64
		for _, e := range tx.Entries {
			if e.AccountId == f.bank.Id {
				out += e.Amount
			}
		}
		if want := map[int]int64{4: -8000, 2: -900}[len(tx.Entries)]; out != want {
			t.Fatalf("took %d, want %d: %+v", out, want, tx)
		}
	}
	for _, card := range []string{jcbCard, dawhoCard, aloneCard} {
		if left := f.remaining(t, card); left != 0 {
			t.Fatalf("%s still asks %d", card, left)
		}
	}
	var linked int
	if err := f.hs.pool.QueryRow(context.Background(), `select count(*) from entries where pays_statement_id is not null`).Scan(&linked); err != nil || linked != 3 {
		t.Fatalf("linked to their statements: %d %v", linked, err)
	}
	f.wantPaid(t, "after the day", map[string]map[string]int64{"2026-12-28": {laterCard: 700}})
	if n := f.on(t, 12, 26); n != 0 {
		t.Fatalf("posted again: %d", n)
	}
	// Deleted after its day it is not posted again (ADR-208).
	for _, tx := range txs {
		if len(tx.Entries) == 4 {
			wantStatus(t, save(f.b, f.budget, nil, tx.Id), http.StatusOK)
		}
	}
	if n := f.on(t, 12, 27); n != 0 || f.remaining(t, dawhoCard) != 3000 {
		t.Fatalf("posted %d after deleting", n)
	}
	f.wantPaid(t, "after deleting", map[string]map[string]int64{"2026-12-28": {laterCard: 700}})
}

func TestAutopayOfAGroupBeforeItsDay(t *testing.T) {
	f := newAutopayFixture(t)
	rest := map[string]map[string]int64{"2026-12-25": {aloneCard: 900}, "2026-12-28": {laterCard: 700}}
	all := map[string]map[string]int64{
		"2026-12-25": {jcbCard: 5000, dawhoCard: 3000}, "2026-12-25+": {aloneCard: 900}, "2026-12-28": {laterCard: 700},
	}
	o := f.first(t)
	path := budgetPath(f.budget, "/schedules/"+o.ScheduleId.String())

	// Posted now, then deleted: both cards come back.
	rec := f.b.do(http.MethodPost, path+"/post", api.OccurrenceRef{Occurrence: o.Occurrence})
	wantStatus(t, rec, http.StatusOK)
	var posted api.Posted
	decode(t, rec, &posted)
	f.wantPaid(t, "posted now", rest)
	wantStatus(t, save(f.b, f.budget, nil, posted.TransactionId), http.StatusOK)
	f.wantPaid(t, "deleted before its day", all)

	// The 預定 row edited: the second card is paid 2,000 of its 3,000, and
	// what was typed is all it pays, as for a single card (ADR-090).
	edited := api.TransactionInput{
		Id: uuid.New(), Date: date(2026, 12, 24), Occurrence: &api.ScheduledOccurrence{ScheduleId: o.ScheduleId, Occurrence: o.Occurrence},
		Entries: []api.EntryInput{
			entry(f.bank.Id, nil, -5000), entry(f.id(jcbCard), nil, 5000),
			entry(f.bank.Id, nil, -2000), entry(f.id(dawhoCard), nil, 2000),
		},
	}
	wantStatus(t, save(f.b, f.budget, []api.TransactionInput{edited}), http.StatusOK)
	f.wantPaid(t, "edited", rest)
	wantStatus(t, save(f.b, f.budget, nil, edited.Id), http.StatusOK)
	f.wantPaid(t, "edited and deleted", all)

	// A row edited before its payment was posted under another card does not
	// pay it again.
	var second uuid.UUID
	if err := f.hs.pool.QueryRow(context.Background(), `select id from schedules where card_id = $1`, f.id(dawhoCard)).Scan(&second); err != nil {
		t.Fatal(err)
	}
	rec = f.b.do(http.MethodPost, path+"/post", api.OccurrenceRef{Occurrence: o.Occurrence})
	wantStatus(t, rec, http.StatusOK)
	decode(t, rec, &posted)
	stale := edited
	stale.Id, stale.Occurrence = uuid.New(), &api.ScheduledOccurrence{ScheduleId: second, Occurrence: o.Occurrence}
	if probs := wantProblems(t, save(f.b, f.budget, []api.TransactionInput{stale})); probs[stale.Id].Code != "occurrence_skipped" {
		t.Fatalf("paid twice: %+v", probs)
	}
	wantStatus(t, save(f.b, f.budget, nil, posted.TransactionId), http.StatusOK)

	// Without the second card's part, that card is still to be paid.
	edited.Id, edited.Entries = uuid.New(), edited.Entries[:2]
	wantStatus(t, save(f.b, f.budget, []api.TransactionInput{edited}), http.StatusOK)
	f.wantPaid(t, "without the second card", map[string]map[string]int64{
		"2026-12-25": {dawhoCard: 3000}, "2026-12-25+": {aloneCard: 900}, "2026-12-28": {laterCard: 700},
	})
	wantStatus(t, save(f.b, f.budget, nil, edited.Id), http.StatusOK)

	// Skipped whole, and each brought back by its own card; one card alone.
	skip := func(schedule uuid.UUID, together bool) {
		t.Helper()
		wantStatus(t, f.b.do(http.MethodPost, budgetPath(f.budget, "/schedules/"+schedule.String()+"/skips"),
			api.OccurrenceSkip{Occurrence: o.Occurrence, Together: &together}), http.StatusNoContent)
	}
	unskip := func(schedule uuid.UUID) {
		t.Helper()
		wantStatus(t, f.b.do(http.MethodDelete, budgetPath(f.budget, "/schedules/"+schedule.String()+"/skips/"+o.Occurrence.String()), nil), http.StatusNoContent)
	}
	skip(o.ScheduleId, true)
	f.wantPaid(t, "skipped", rest)
	unskip(o.ScheduleId)
	f.wantPaid(t, "the first card back", map[string]map[string]int64{
		"2026-12-25": {jcbCard: 5000}, "2026-12-25+": {aloneCard: 900}, "2026-12-28": {laterCard: 700},
	})
	unskip(second)
	f.wantPaid(t, "both back", all)
	skip(o.ScheduleId, false)
	f.wantPaid(t, "the first card alone skipped", map[string]map[string]int64{
		"2026-12-25": {dawhoCard: 3000}, "2026-12-25+": {aloneCard: 900}, "2026-12-28": {laterCard: 700},
	})
	unskip(o.ScheduleId)

	// The first card paid by hand and the second in part: the bank takes
	// only the rest.
	wantStatus(t, save(f.b, f.budget, []api.TransactionInput{
		pay(f.bank.Id, f.id(jcbCard), time.Date(2026, 12, 10, 0, 0, 0, 0, time.UTC), 5000),
		pay(f.bank.Id, f.id(dawhoCard), time.Date(2026, 12, 10, 0, 0, 0, 0, time.UTC), 1000),
	}), http.StatusOK)
	f.wantPaid(t, "paid by hand", map[string]map[string]int64{
		"2026-12-25": {dawhoCard: 2000}, "2026-12-25+": {aloneCard: 900}, "2026-12-28": {laterCard: 700},
	})
	if n := f.on(t, 12, 25); n != 2 || f.remaining(t, dawhoCard) != 0 {
		t.Fatalf("posted %d", n)
	}
}

func TestMCPAutopayOfAGroup(t *testing.T) {
	f := newAutopayFixture(t)
	srv := newTestServer(t, f.hs)
	_, token := newToken(t, f.b, "Claude", true)
	s, err := connect(t, srv, token)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	group := func() *occurrenceOut {
		t.Helper()
		var out struct {
			Upcoming []occurrenceOut `json:"upcoming"`
		}
		call(t, s, "list_upcoming", map[string]any{"until": "2026-12-31"}, &out)
		for i, o := range out.Upcoming {
			if len(o.Entries) == 4 {
				return &out.Upcoming[i]
			}
		}
		return nil
	}
	o := group()
	if o == nil || o.Amount != -8000 || o.Transfer != "" || o.Entries[1].Account != jcbCard || o.Entries[3].Account != dawhoCard || o.Entries[3].Amount != 3000 {
		t.Fatalf("upcoming = %+v", o)
	}
	call(t, s, "skip_occurrence", map[string]any{"id": o.Schedule.String(), "occurrence": o.Occurrence}, &struct{}{})
	f.wantPaid(t, "skipped by Claude", map[string]map[string]int64{"2026-12-25": {aloneCard: 900}, "2026-12-28": {laterCard: 700}})
	if n := f.on(t, 12, 8); n != 0 {
		t.Fatalf("posted %d", n)
	}
	call(t, s, "unskip_occurrence", map[string]any{"id": o.Schedule.String(), "occurrence": o.Occurrence}, &struct{}{})
	if back := group(); back == nil || back.Amount != -8000 {
		t.Fatalf("brought back = %+v", back)
	}

	// The bank took it a day early: recorded as the occurrence, with a part
	// per card, it is not posted again.
	call(t, s, "add_transactions", map[string]any{"transactions": []any{map[string]any{
		"account": "台新", "date": "2026-12-24", "amount": -8000, "scheduleId": o.Schedule.String(), "occurrence": o.Occurrence,
		"splits": []map[string]any{{"transferTo": jcbCard, "amount": -5000}, {"transferTo": dawhoCard, "amount": -3000}},
	}}}, &struct{}{})
	if group() != nil {
		t.Fatalf("still upcoming: %+v", group())
	}
	if n := f.on(t, 12, 25); n != 1 { // the card in no group
		t.Fatalf("posted %d", n)
	}
	if txs := f.bankPayments(t); len(txs) != 2 {
		t.Fatalf("payments = %+v", txs)
	}
}
