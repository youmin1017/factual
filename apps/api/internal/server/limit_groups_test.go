package server

import (
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"

	"factual/apps/api/internal/api"
)

// Integration tests of cards sharing a credit limit (ADR-248).

// inGroup is a card's settings in a group, with a cap of its own when given.
func inGroup(group uuid.UUID, name string, total int64, limit *int64) *api.CardSettings {
	return &api.CardSettings{
		StatementDay: 5, DueDay: 20, CreditLimit: limit,
		LimitGroupId: &group, LimitGroupName: &name, GroupLimit: &total,
	}
}

func newCard(name string, balance int64, card *api.CardSettings) api.AccountInput {
	return api.AccountInput{
		Id: uuid.New(), Name: name, Kind: api.NewAccountKindCreditCard, OpeningBalance: balance, OpeningDate: day(1), Card: card,
	}
}

func accountsByID(t *testing.T, b *browser, budget api.Budget) map[uuid.UUID]api.Account {
	t.Helper()
	out := map[uuid.UUID]api.Account{}
	for _, a := range listAccounts(t, b, budget) {
		out[a.Id] = a
	}
	return out
}

func TestLimitGroups(t *testing.T) {
	hs := newHarness(t)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	f := newLedgerFixture(t, admin)
	available := func(id uuid.UUID, want *int64) {
		t.Helper()
		got := accountsByID(t, admin, f.budget)[id].AvailableCredit
		if (got == nil) != (want == nil) || (got != nil && *got != *want) {
			t.Fatalf("available = %v, want %v", showAmount(got), showAmount(want))
		}
	}
	mustSave := func(upserts []api.AccountInput, deletes ...uuid.UUID) {
		t.Helper()
		if code, probs := saveAccounts(t, admin, f.budget, upserts, deletes...); code != http.StatusOK {
			t.Fatalf("save = %d %+v", code, probs)
		}
	}
	refused := func(want string, on uuid.UUID, upserts ...api.AccountInput) {
		t.Helper()
		code, probs := saveAccounts(t, admin, f.budget, upserts)
		if code != http.StatusUnprocessableEntity || probs[on].Code != want {
			t.Fatalf("want %s on the card, got %d %+v", want, code, probs)
		}
	}

	// Cards on their own: without a limit nothing is shown.
	jcb := newCard("永豐JCB晶緻卡", -10000, &api.CardSettings{StatementDay: 5, DueDay: 20, CreditLimit: new(int64(30000))})
	dawho := newCard("永豐大戶卡", -5000, &api.CardSettings{StatementDay: 12, DueDay: 28})
	mustSave([]api.AccountInput{jcb, dawho})
	available(jcb.Id, new(int64(20000)))
	available(dawho.Id, nil)
	available(f.bank.Id, nil)

	// The JCB's limit becomes the group's; both cards take from it, though
	// they close on different days.
	group := uuid.New()
	jcb.Card = inGroup(group, "永豐信用卡", 30000, nil)
	dawho.Card = inGroup(group, " 永豐信用卡 ", 30000, nil)
	dawho.Card.StatementDay = 12
	mustSave([]api.AccountInput{jcb, dawho})
	available(jcb.Id, new(int64(15000)))
	available(dawho.Id, new(int64(15000)))
	if c := accountsByID(t, admin, f.budget)[dawho.Id].Card; c.LimitGroupId == nil || *c.LimitGroupId != group ||
		*c.LimitGroupName != "永豐信用卡" || *c.GroupLimit != 30000 || c.CreditLimit != nil || c.StatementDay != 12 {
		t.Fatalf("card in the group = %+v", c)
	}

	// Renamed and raised from one card, for both; a cap of its own binds
	// when it leaves less than the group does.
	jcb.Card = inGroup(group, "永豐", 40000, nil)
	mustSave([]api.AccountInput{jcb})
	if c := accountsByID(t, admin, f.budget)[dawho.Id].Card; *c.LimitGroupName != "永豐" || *c.GroupLimit != 40000 {
		t.Fatalf("the other card's group = %+v", c)
	}
	available(dawho.Id, new(int64(25000)))
	dawho.Card = inGroup(group, "永豐", 40000, new(int64(8000)))
	mustSave([]api.AccountInput{dawho})
	available(dawho.Id, new(int64(3000)))
	available(jcb.Id, new(int64(25000)))

	// What cannot be saved, and saves nothing.
	other := uuid.New()
	refused("limit_group_mismatch", dawho.Id, withCard(jcb, inGroup(group, "永豐", 40000, nil)), withCard(dawho, inGroup(group, "永豐", 50000, nil)))
	refused("limit_group_mismatch", dawho.Id, withCard(jcb, inGroup(group, "永豐", 40000, nil)), withCard(dawho, inGroup(group, "永豐卡", 40000, nil)))
	refused("limit_group_name_taken", dawho.Id, withCard(dawho, inGroup(other, "永豐", 1, nil)))
	refused("invalid_card", dawho.Id, withCard(dawho, inGroup(group, "  ", 1, nil)))
	if code, _ := saveAccounts(t, admin, f.budget, []api.AccountInput{withCard(dawho, inGroup(group, "永豐", -1, nil))}); code != http.StatusBadRequest {
		t.Fatalf("a total below zero = %d", code)
	}
	noTotal := inGroup(group, "永豐", 1, nil)
	noTotal.GroupLimit = nil
	refused("invalid_card", dawho.Id, withCard(dawho, noTotal))
	available(dawho.Id, new(int64(3000)))

	// Over the limit: recorded, and shown below zero.
	wantStatus(t, save(admin, f.budget, []api.TransactionInput{{
		Id: uuid.New(), Date: day(6), Payee: "家具", Entries: []api.EntryInput{entry(jcb.Id, &f.food.Id, -26200)},
	}}), http.StatusOK)
	available(jcb.Id, new(int64(-1200)))
	available(dawho.Id, new(int64(-1200)))

	// A card leaving keeps its cap as its own limit; the group stays with
	// the one left, and goes with it. Its name is free in the same save.
	dawho.Card = &api.CardSettings{StatementDay: 5, DueDay: 20, CreditLimit: new(int64(8000))}
	mustSave([]api.AccountInput{dawho})
	available(dawho.Id, new(int64(3000)))
	available(jcb.Id, new(int64(3800)))
	mustSave([]api.AccountInput{
		withCard(jcb, &api.CardSettings{StatementDay: 5, DueDay: 20}),
		withCard(dawho, inGroup(other, "永豐", 20000, nil)),
	})
	available(jcb.Id, nil)
	available(dawho.Id, new(int64(15000)))

	// Two groups swap names.
	mustSave([]api.AccountInput{withCard(jcb, inGroup(group, "玉山", 100000, nil))})
	mustSave([]api.AccountInput{withCard(jcb, inGroup(group, "永豐", 100000, nil)), withCard(dawho, inGroup(other, "玉山", 20000, nil))})
	all := accountsByID(t, admin, f.budget)
	if *all[jcb.Id].Card.LimitGroupName != "永豐" || *all[dawho.Id].Card.LimitGroupName != "玉山" {
		t.Fatalf("swapped = %s, %s", *all[jcb.Id].Card.LimitGroupName, *all[dawho.Id].Card.LimitGroupName)
	}

	// Another budget cannot use the group.
	rec := admin.do(http.MethodPost, "/api/budgets", api.BudgetCreate{Name: "旅行", Currency: "TWD"})
	wantStatus(t, rec, http.StatusCreated)
	var trip api.Budget
	decode(t, rec, &trip)
	stolen := newCard("旅行卡", 0, inGroup(group, "永豐", 100000, nil))
	if code, probs := saveAccounts(t, admin, trip, []api.AccountInput{stolen}); code != http.StatusUnprocessableEntity || probs[stolen.Id].Code != "not_found" {
		t.Fatalf("a group of another budget = %d %+v", code, probs)
	}
	// Which may have one of the same name.
	stolen.Card = inGroup(uuid.New(), "永豐", 5000, nil)
	if code, probs := saveAccounts(t, admin, trip, []api.AccountInput{stolen}); code != http.StatusOK {
		t.Fatalf("the same name in another budget = %d %+v", code, probs)
	}
}

// A card closed or deleted leaves its group, whose limit stays; a group
// without cards is gone, so its name can be taken again.
func TestLimitGroupsClosing(t *testing.T) {
	hs := newHarness(t)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	f := newLedgerFixture(t, admin)
	group := uuid.New()
	a := newCard("A", -1000, inGroup(group, "共用", 30000, nil))
	b := newCard("B", 0, inGroup(group, "共用", 30000, new(int64(9000))))
	c := newCard("C", 0, inGroup(group, "共用", 30000, nil))
	if code, probs := saveAccounts(t, admin, f.budget, []api.AccountInput{a, b, c}); code != http.StatusOK {
		t.Fatalf("save = %d %+v", code, probs)
	}
	// Closed with its settings sent, as the page does for a changed card.
	b.Closed = true
	if code, probs := saveAccounts(t, admin, f.budget, []api.AccountInput{b}, c.Id); code != http.StatusOK {
		t.Fatalf("close and delete = %d %+v", code, probs)
	}
	all := accountsByID(t, admin, f.budget)
	if got := all[b.Id]; !got.Closed || got.Card.LimitGroupId != nil || got.Card.CreditLimit == nil || *got.Card.CreditLimit != 9000 || got.AvailableCredit != nil {
		t.Fatalf("closed = %+v %+v", got, got.Card)
	}
	if got := all[a.Id]; *got.Card.GroupLimit != 30000 || *got.AvailableCredit != 29000 {
		t.Fatalf("the card left = %+v %+v", got, got.Card)
	}

	// The single-account operations keep to the same rules.
	path := func(id uuid.UUID) string { return budgetPath(f.budget, "/accounts/"+id.String()) }
	d := api.AccountCreate{Name: "D", Kind: api.NewAccountKindCreditCard, OpeningDate: day(1), Card: inGroup(uuid.New(), "共用", 1, nil)}
	wantError(t, admin.do(http.MethodPost, budgetPath(f.budget, "/accounts"), d), http.StatusBadRequest, "limit_group_name_taken")
	d.Card = inGroup(uuid.New(), "另一組", 7000, nil)
	rec := admin.do(http.MethodPost, budgetPath(f.budget, "/accounts"), d)
	wantStatus(t, rec, http.StatusCreated)
	var made api.Account
	decode(t, rec, &made)
	if made.AvailableCredit == nil || *made.AvailableCredit != 7000 {
		t.Fatalf("created = %+v", made)
	}
	rec = admin.do(http.MethodPut, path(made.Id), api.AccountUpdate{Name: "D", Closed: true})
	wantStatus(t, rec, http.StatusOK)
	decode(t, rec, &made)
	if made.Card == nil || made.Card.LimitGroupId != nil {
		t.Fatalf("closed by itself = %+v", made.Card)
	}
	e := newCard("E", 0, inGroup(uuid.New(), "另一組", 7000, nil))
	if code, probs := saveAccounts(t, admin, f.budget, []api.AccountInput{e}); code != http.StatusOK {
		t.Fatalf("the name of a group that is gone = %d %+v", code, probs)
	}
	wantStatus(t, admin.do(http.MethodDelete, path(e.Id), nil), http.StatusNoContent)
	e.Id, e.Card = uuid.New(), inGroup(uuid.New(), "另一組", 8000, nil)
	if code, probs := saveAccounts(t, admin, f.budget, []api.AccountInput{e}); code != http.StatusOK {
		t.Fatalf("after its last card was deleted = %d %+v", code, probs)
	}
}

// A purchase in instalments takes its whole principal from the limit; other
// schedules on the card take nothing until they post.
func TestAvailableCreditInstalments(t *testing.T) {
	hs := newHarness(t)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	f := newLedgerFixture(t, admin) // today is 2026-11-20
	group := uuid.New()
	a := newCard("A", 0, inGroup(group, "共用", 50000, nil))
	b := newCard("B", 0, inGroup(group, "共用", 50000, nil))
	if code, probs := saveAccounts(t, admin, f.budget, []api.AccountInput{a, b}); code != http.StatusOK {
		t.Fatalf("save = %d %+v", code, probs)
	}
	available := func(want int64) {
		t.Helper()
		all := accountsByID(t, admin, f.budget)
		for _, id := range []uuid.UUID{a.Id, b.Id} {
			if got := all[id].AvailableCredit; got == nil || *got != want {
				t.Fatalf("available on %s = %v, want %d", all[id].Name, showAmount(got), want)
			}
		}
	}
	// 12,000 over 12 periods, bought 10/05: the first is the purchase, the
	// second posts at once (11/05), ten are to come.
	purchase := api.TransactionInput{Id: uuid.New(), Date: date(2026, 10, 5), Entries: []api.EntryInput{entry(a.Id, &f.food.Id, -1000)}}
	wantStatus(t, save(admin, f.budget, []api.TransactionInput{purchase}), http.StatusOK)
	plan := func(amount int64, rate int32) api.ScheduleInput {
		in := monthly(uuid.New(), a.Id, &f.food.Id, "5", date(2026, 11, 5), amount)
		in.Rule += ";COUNT=11"
		in.InstallmentOf, in.InstallmentTotal, in.InstallmentCount, in.InstallmentRate = &purchase.Id, new(int64(-12000)), new(int32(12)), &rate
		return in
	}
	yes := true
	batch := func(upserts []api.ScheduleInput, deletes ...uuid.UUID) {
		t.Helper()
		if deletes == nil {
			deletes = []uuid.UUID{}
		}
		rec := admin.do(http.MethodPost, budgetPath(f.budget, "/schedules/batch"), api.ScheduleBatch{Upserts: upserts, Deletes: deletes, Installments: &yes})
		wantStatus(t, rec, http.StatusOK)
	}
	even := plan(-1000, 0)
	batch([]api.ScheduleInput{even})
	mustSaveSchedules(t, admin, f.budget, monthly(uuid.New(), a.Id, &f.food.Id, "25", date(2026, 11, 25), -390))
	available(38000)

	// A period posted early or skipped is not counted again.
	occurrence := func(action string) string {
		return budgetPath(f.budget, "/schedules/"+even.Id.String()+"/"+action)
	}
	wantStatus(t, admin.do(http.MethodPost, occurrence("post"), api.OccurrenceRef{Occurrence: date(2027, 1, 5)}), http.StatusOK)
	available(38000)
	wantStatus(t, admin.do(http.MethodPost, occurrence("skips"), api.OccurrenceRef{Occurrence: date(2027, 2, 5)}), http.StatusNoContent)
	available(39000)

	// With a rate, the interest of the periods to come is not owed yet:
	// 2 × 1,033 posted (the purchase's row included) and the principal left.
	batch([]api.ScheduleInput{}, even.Id)
	purchase.Entries[0].Amount = -1033
	wantStatus(t, save(admin, f.budget, []api.TransactionInput{purchase}), http.StatusOK)
	batch([]api.ScheduleInput{plan(-1033, 60000)})
	available(50000 - 2*1033 - (12000 - (1033 - 60) - (1033 - 55)))
}

// The connector's tools join, make, rename and leave groups (ADR-233).
func TestMCPLimitGroups(t *testing.T) {
	hs := newHarness(t)
	srv := newTestServer(t, hs)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	newLedgerFixture(t, admin)
	_, token := newToken(t, admin, "Claude", true)
	s, err := connect(t, srv, token)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()

	var out struct {
		Account accountWithGroup `json:"account"`
	}
	update := func(account string, card map[string]any) accountWithGroup {
		t.Helper()
		out.Account = accountWithGroup{}
		call(t, s, "update_account", map[string]any{"account": account, "card": card}, &out)
		return out.Account
	}
	refused := func(account string, card map[string]any, want string) {
		t.Helper()
		if text, isErr := callText(t, s, "update_account", map[string]any{"account": account, "card": card}); !isErr || !strings.Contains(text, want) {
			t.Fatalf("%v: %q", card, text)
		}
	}
	call(t, s, "add_account", map[string]any{
		"name": "JCB", "kind": "credit_card", "openingBalance": -10000, "openingDate": "2026-11-01",
		"card": map[string]any{"statementDay": 5, "dueDay": 20, "creditLimit": 30000},
	}, &out)
	if out.Account.LimitGroup != nil || *out.Account.AvailableCredit != 20000 {
		t.Fatalf("on its own = %+v", out.Account)
	}

	// A new group takes over the card's limit; the next card joins by name.
	if a := update("JCB", map[string]any{"limitGroup": "永豐信用卡"}); a.Card.CreditLimit != nil || a.LimitGroup == nil || a.LimitGroup.Limit != 30000 {
		t.Fatalf("a new group = %+v %+v", a.LimitGroup, a.Card)
	}
	refused("玉山卡", map[string]any{"statementDay": 12, "dueDay": 28, "limitGroup": "還沒有的"}, "creditLimit")
	refused("玉山卡", map[string]any{"statementDay": 12, "dueDay": 28, "cardLimit": 100}, "limitGroup")
	refused("玉山卡", map[string]any{"statementDay": 12, "dueDay": 28, "renameLimitGroup": "x"}, "limitGroup")
	joined := update("玉山卡", map[string]any{"statementDay": 12, "dueDay": 28, "limitGroup": "永豐信用卡", "cardLimit": 15000})
	if g := joined.LimitGroup; g == nil || g.Name != "永豐信用卡" || len(g.Cards) != 2 || !slices.Contains(g.Cards, "JCB") ||
		*joined.Card.CreditLimit != 15000 || *joined.AvailableCredit != 15000 {
		t.Fatalf("joined = %+v %+v", joined.LimitGroup, joined.Card)
	}

	// creditLimit is the group's total, and a new name is all the cards'.
	update("JCB", map[string]any{"creditLimit": 50000, "renameLimitGroup": "永豐"})
	var listed []accountWithGroup
	call(t, s, "list_accounts", map[string]any{}, &listed)
	seen := 0
	for _, a := range listed {
		if a.LimitGroup == nil {
			continue
		}
		seen++
		if a.LimitGroup.Name != "永豐" || a.LimitGroup.Limit != 50000 {
			t.Fatalf("%s is in %+v", a.Name, a.LimitGroup)
		}
	}
	if seen != 2 {
		t.Fatalf("%d cards in a group", seen)
	}
	refused("JCB", map[string]any{"creditLimit": 0}, "creditLimit")
	if a := update("玉山卡", map[string]any{"limitGroup": ""}); a.LimitGroup != nil || *a.Card.CreditLimit != 15000 {
		t.Fatalf("left = %+v %+v", a.LimitGroup, a.Card)
	}
}

func withCard(a api.AccountInput, card *api.CardSettings) api.AccountInput {
	a.Card = card
	return a
}

func showAmount(n *int64) any {
	if n == nil {
		return "none"
	}
	return *n
}

// Cards of a group are listed together where the first of them is, whatever
// stands between them in the saved order (ADR-252).
func TestLimitGroupsAreListedTogether(t *testing.T) {
	hs := newHarness(t)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	f := newLedgerFixture(t, admin)
	made := map[uuid.UUID]string{}
	save := func(cards ...api.AccountInput) {
		t.Helper()
		if code, probs := saveAccounts(t, admin, f.budget, cards); code != http.StatusOK {
			t.Fatalf("save = %d %+v", code, probs)
		}
		for _, c := range cards {
			made[c.Id] = c.Name
		}
	}
	order := func(want ...string) {
		t.Helper()
		var got []string
		for _, a := range listAccounts(t, admin, f.budget) {
			if name, ok := made[a.Id]; ok {
				got = append(got, name)
			}
		}
		if !slices.Equal(got, want) {
			t.Fatalf("listed = %v, want %v", got, want)
		}
	}
	card := func(name string, place int32, group *uuid.UUID) api.AccountInput {
		c := newCard(name, 0, &api.CardSettings{StatementDay: 5, DueDay: 20})
		if group != nil {
			c.Card = inGroup(*group, "永豐信用卡", 30000, nil)
		}
		c.SortOrder = place
		return c
	}

	group := uuid.New()
	jcb, cube, dawho, other := card("JCB", 101, &group), card("CUBE", 102, nil), card("大戶", 103, &group), card("玉山", 104, nil)
	save(jcb, cube, dawho, other)
	order("JCB", "大戶", "CUBE", "玉山")

	// The first of them says where the group is, and their own order counts.
	dawho.SortOrder = 100
	save(dawho)
	order("大戶", "JCB", "CUBE", "玉山")
	jcb.SortOrder, dawho.SortOrder = 106, 105
	save(jcb, dawho)
	order("CUBE", "玉山", "大戶", "JCB")

	// Out of the group a card is where its own place says.
	jcb.Card, jcb.SortOrder = &api.CardSettings{StatementDay: 5, DueDay: 20}, 103
	save(jcb)
	order("CUBE", "JCB", "玉山", "大戶")
}
