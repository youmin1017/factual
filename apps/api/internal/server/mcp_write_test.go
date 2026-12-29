package server

import (
	"context"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"factual/apps/api/internal/api"
)

// Integration tests of the connector's writing tools (ADR-185).

func TestMCPWriting(t *testing.T) {
	hs := newHarness(t)
	srv := newTestServer(t, hs)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	f := newLedgerFixture(t, admin)

	// A token that only reads lists no writing tool.
	readID, readToken := newToken(t, admin, "唯讀", false)
	rs, err := connect(t, srv, readToken)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rs.Close() }()
	if names := toolNames(t, rs); slices.Contains(names, "add_transactions") {
		t.Fatalf("a read-only token lists %v", names)
	}

	_, token := newToken(t, admin, "Claude Code", true)
	s, err := connect(t, srv, token)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	names := toolNames(t, s)
	for _, want := range []string{"add_transactions", "set_balance", "update_transaction", "delete_transactions", "allocate", "add_shared_expense", "get_month"} {
		if !slices.Contains(names, want) {
			t.Fatalf("no %s in %v", want, names)
		}
	}

	// Spending by names, a transfer, and spending divided over categories.
	var added struct {
		Saved        int              `json:"saved"`
		Transactions []transactionOut `json:"transactions"`
	}
	call(t, s, "add_transactions", map[string]any{"transactions": []map[string]any{
		{"account": "台新", "date": "2026-11-18", "amount": -350, "payee": "八方雲集", "category": "飲食", "note": "晚餐"},
		{"account": "台新", "date": "2026-11-19", "amount": -2000, "transferTo": "玉山卡"},
		{"account": "玉山卡", "date": "2026-11-19", "amount": -1000, "payee": "家樂福", "splits": []map[string]any{
			{"category": "飲食", "amount": -600}, {"category": "車貸本金", "amount": -400, "memo": "雨刷"},
		}},
	}}, &added)
	if added.Saved != 3 || added.Transactions[0].Entries[0].Category != "飲食" || added.Transactions[1].Entries[1].Account != "玉山卡" {
		t.Fatalf("added = %+v", added)
	}
	bank := register(t, admin, f.budget, f.bank)
	dinner := slices.IndexFunc(bank, func(tx api.Transaction) bool { return tx.Note == "晚餐" })
	if dinner < 0 || *bank[dinner].PayeeName != "八方雲集" || bank[dinner].Entries[0].Amount != -350 ||
		*bank[dinner].Entries[0].CategoryId != f.food.Id {
		t.Fatalf("bank register = %+v", bank)
	}
	if b := balanceOf(t, admin, f.budget, f.card.Id); b != 2000-1000 {
		t.Fatalf("card balance = %d", b)
	}

	// Refusals come back as the tool's error and save nothing.
	for _, tc := range []struct {
		args map[string]any
		want string
	}{
		{map[string]any{"account": "台新", "amount": -100, "payee": "x"}, "category"},
		{map[string]any{"account": "台新", "amount": -100, "category": "交通"}, "list_categories"},
		{map[string]any{"account": "郵局", "amount": -100, "category": "飲食"}, "list_accounts"},
		{map[string]any{"account": "台新", "amount": -100, "category": "餘額調整"}, "set_balance"},
		{map[string]any{"account": "台新", "amount": -100, "splits": []map[string]any{{"category": "飲食", "amount": -50}}}, "splits come to"},
		{map[string]any{"account": "台新", "amount": -100, "category": "飲食", "date": "11/18"}, "YYYY-MM-DD"},
	} {
		text, isErr := callText(t, s, "add_transactions", map[string]any{"transactions": []map[string]any{tc.args}})
		if !isErr || !strings.Contains(text, tc.want) {
			t.Errorf("%v: %q", tc.args, text)
		}
	}
	if n := len(register(t, admin, f.budget, f.bank)); n != len(bank) {
		t.Fatalf("a refused call saved: %d transactions, was %d", n, len(bank))
	}

	// Changing one: its amount, note and cleared state; then a transfer's
	// amount from one side.
	id := added.Transactions[0].ID.String()
	var updated struct {
		Transaction transactionOut `json:"transaction"`
	}
	call(t, s, "update_transaction", map[string]any{"id": id, "amount": -380, "note": "晚餐加湯", "cleared": true}, &updated)
	if e := updated.Transaction.Entries[0]; e.Amount != -380 || e.Cleared != "cleared" || updated.Transaction.Payee != "八方雲集" {
		t.Fatalf("updated = %+v", updated)
	}
	transfer := added.Transactions[1].ID.String()
	if text, isErr := callText(t, s, "update_transaction", map[string]any{"id": transfer, "amount": -2500}); !isErr || !strings.Contains(text, "account") {
		t.Fatalf("a transfer's amount without its account: %q", text)
	}
	call(t, s, "update_transaction", map[string]any{"id": transfer, "amount": 2500, "account": "玉山卡"}, &updated)
	if b := balanceOf(t, admin, f.budget, f.card.Id); b != 2500-1000 {
		t.Fatalf("card balance after the change = %d", b)
	}
	if text, isErr := callText(t, s, "update_transaction", map[string]any{"id": added.Transactions[2].ID.String(), "category": "飲食"}); !isErr || !strings.Contains(text, "one category") {
		t.Fatalf("recategorizing a split: %q", text)
	}

	// Deleting.
	var deleted struct {
		Deleted int `json:"deleted"`
	}
	call(t, s, "delete_transactions", map[string]any{"ids": []string{transfer}}, &deleted)
	if deleted.Deleted != 1 || balanceOf(t, admin, f.budget, f.card.Id) != -1000 {
		t.Fatalf("deleted = %+v", deleted)
	}
	if text, isErr := callText(t, s, "delete_transactions", map[string]any{"ids": []string{uuid.NewString()}}); !isErr {
		t.Fatalf("deleting an unknown transaction: %q", text)
	}

	// Allocating: set one envelope, then move money from it to another.
	var alloc struct {
		Pool       int64         `json:"pool"`
		PoolBefore int64         `json:"poolBefore"`
		Envelopes  []envelopeOut `json:"envelopes"`
	}
	call(t, s, "allocate", map[string]any{"month": "2026-11", "changes": []map[string]any{{"category": "飲食", "set": 6000}}}, &alloc)
	if alloc.PoolBefore-alloc.Pool != 6000 || len(alloc.Envelopes) != 1 || alloc.Envelopes[0].Allocated != 6000 {
		t.Fatalf("allocated = %+v", alloc)
	}
	call(t, s, "allocate", map[string]any{"month": "2026-11", "changes": []map[string]any{
		{"category": "飲食", "add": -1000}, {"category": "車貸本金", "add": 1000},
	}}, &alloc)
	if alloc.Pool != alloc.PoolBefore || len(alloc.Envelopes) != 2 {
		t.Fatalf("moved = %+v", alloc)
	}
	for _, e := range alloc.Envelopes {
		if (e.Path == "飲食" && e.Allocated != 5000) || (e.Path == "車貸本金" && e.Allocated != 1000) {
			t.Fatalf("moved = %+v", alloc.Envelopes)
		}
	}
	if text, isErr := callText(t, s, "allocate", map[string]any{"changes": []map[string]any{{"category": "飲食", "set": 1, "add": 1}}}); !isErr || !strings.Contains(text, "set or add") {
		t.Fatalf("set and add at once: %q", text)
	}

	// A shared expense with a friend: the caller paid, split equally.
	friend := createFriend(t, admin, "阿明")
	text, isErr := callText(t, s, "add_shared_expense", map[string]any{"friend": "阿明", "total": 600, "payee": "鼎泰豐", "category": "飲食"})
	if !isErr || !strings.Contains(text, "account") {
		t.Fatalf("paid without an account: %q", text)
	}
	var shared struct {
		Saved bool `json:"saved"`
	}
	call(t, s, "add_shared_expense", map[string]any{
		"friend": "阿明", "date": "2026-11-20", "total": 600, "payee": "鼎泰豐", "account": "台新", "category": "飲食",
	}, &shared)
	got := friendExpenses(t, admin, friend)
	if !shared.Saved || len(got.Expenses) != 1 || got.Expenses[0].Total != 600 || friendBalance(t, admin, friend.Id) != 300 {
		t.Fatalf("shared = %+v, balance %d", got.Expenses, friendBalance(t, admin, friend.Id))
	}
	// The friend paid, exact shares.
	call(t, s, "add_shared_expense", map[string]any{
		"friend": "阿明", "date": "2026-11-20", "total": 500, "description": "電影", "paidBy": "阿明",
		"shares": []map[string]any{{"name": "me", "amount": 200}, {"name": "阿明", "amount": 300}}, "category": "飲食",
	}, &shared)
	if b := friendBalance(t, admin, friend.Id); b != 300-200 {
		t.Fatalf("balance after the friend paid = %d", b)
	}

	// Writing can be taken away from a token: its writing tools go.
	var list []api.AccessToken
	decode(t, admin.do(http.MethodGet, "/api/me/tokens", nil), &list)
	var upserts []api.AccessTokenInput
	for _, tok := range list {
		upserts = append(upserts, api.AccessTokenInput{Id: tok.Id, Name: tok.Name, Write: tok.Id == readID})
	}
	wantStatus(t, saveTokens(admin, api.AccessTokenBatch{Upserts: upserts}), http.StatusOK)
	s2, err := connect(t, srv, token)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s2.Close() }()
	if names := toolNames(t, s2); slices.Contains(names, "add_transactions") {
		t.Fatalf("writing taken away, still %v", names)
	}
	rs2, err := connect(t, srv, readToken)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rs2.Close() }()
	if names := toolNames(t, rs2); !slices.Contains(names, "add_transactions") {
		t.Fatalf("writing allowed, only %v", names)
	}
}

// An account's balance is set to what it is, not by the difference
// (ADR-240).
func TestMCPSetBalance(t *testing.T) {
	hs := newHarness(t)
	srv := newTestServer(t, hs)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	f := newLedgerFixture(t, admin) // 台新 opens with 50000 on 11/1
	_, token := newToken(t, admin, "Claude", true)
	s, err := connect(t, srv, token)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()

	spend := func(date string, amount int64) {
		t.Helper()
		call(t, s, "add_transactions", map[string]any{"transactions": []map[string]any{
			{"account": "台新", "date": date, "amount": amount, "category": "飲食"},
		}}, &struct{}{})
	}
	type result struct {
		Before      int64     `json:"balanceBefore"`
		Balance     int64     `json:"balance"`
		Adjustment  int64     `json:"adjustment"`
		Transaction uuid.UUID `json:"transactionId"`
	}

	// The difference is worked out, and goes to 餘額調整.
	spend("2026-11-05", -300)
	var set result
	call(t, s, "set_balance", map[string]any{"account": "台新", "balance": 45000, "date": "2026-11-10", "note": "對帳"}, &set)
	if set.Before != 49700 || set.Balance != 45000 || set.Adjustment != -4700 {
		t.Fatalf("set = %+v", set)
	}
	amount, tx := keptAmount(t, admin, f.budget, f.bank, set.Transaction)
	if amount != -4700 || tx.AnchorBalance == nil || *tx.AnchorBalance != 45000 || tx.IsOpening || tx.Note != "對帳" ||
		tx.PayeeName == nil || *tx.PayeeName != "餘額調整" || tx.Entries[0].CategoryId == nil || tx.Entries[0].Cleared != api.Cleared {
		t.Fatalf("adjustment = %d, %+v", amount, tx)
	}

	// What is recorded later with an earlier date is already in it; what
	// comes after that day is not.
	spend("2026-11-08", -200)
	spend("2026-11-12", -1000)
	if amount, _ := keptAmount(t, admin, f.budget, f.bank, set.Transaction); amount != -4500 {
		t.Fatalf("the adjustment did not follow: %d", amount)
	}
	if b := balanceOf(t, admin, f.budget, f.bank.Id); b != 44000 {
		t.Fatalf("balance = %d", b)
	}

	// Without a date it is today's balance; 0 is one too, and a card's debt
	// is negative.
	call(t, s, "set_balance", map[string]any{"account": "台新", "balance": 0}, &set)
	if set.Adjustment != -44000 || balanceOf(t, admin, f.budget, f.bank.Id) != 0 {
		t.Fatalf("set to nothing = %+v", set)
	}
	call(t, s, "set_balance", map[string]any{"account": "玉山卡", "balance": -1200}, &set)
	if set.Before != 0 || set.Adjustment != -1200 || balanceOf(t, admin, f.budget, f.card.Id) != -1200 {
		t.Fatalf("card = %+v", set)
	}

	// A loan is aligned with its terms instead, and the balance is needed.
	if text, isErr := callText(t, s, "set_balance", map[string]any{"account": "車貸", "balance": -500000}); !isErr || !strings.Contains(text, "anchor_account") {
		t.Fatalf("a loan's balance: %q", text)
	}
	if b := balanceOf(t, admin, f.budget, f.loan.Id); b != -600000 {
		t.Fatalf("the refused loan's balance = %d", b)
	}
}

// One payment to the bank for several of its cards is one transaction with
// a part per card (ADR-249): each statement counts its part, autopay asks
// only for the rest, and the parts can be given anew.
func TestMCPPaysSeveralCards(t *testing.T) {
	hs := newHarness(t)
	srv := newTestServer(t, hs)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	f := newLedgerFixture(t, admin)
	_, token := newToken(t, admin, "Claude", true)
	s, err := connect(t, srv, token)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	setClock := func(d openapi_types.Date) { hs.ledger.SetClock(func() time.Time { return d.Time }) }
	defer hs.ledger.SetClock(func() time.Time { return testToday })
	closeAndPost := func() int {
		t.Helper()
		if _, err := hs.ledger.CloseStatements(t.Context()); err != nil {
			t.Fatal(err)
		}
		n, err := hs.ledger.PostAllDue(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		return n
	}
	latest := func(card string) api.Statement {
		t.Helper()
		var out api.CardStatements
		call(t, s, "list_statements", map[string]any{"account": card}, &out)
		return out.Statements[0]
	}

	second := createAccount(t, admin, f.budget, accountInput("玉山二卡", api.NewAccountKindCreditCard, true, 0))
	for _, name := range []string{f.card.Name, second.Name} {
		call(t, s, "update_account", map[string]any{"account": name, "card": map[string]any{
			"statementDay": 5, "dueDay": 25, "autopayFrom": "台新",
		}}, &struct{}{})
	}
	call(t, s, "add_transactions", map[string]any{"transactions": []map[string]any{
		{"account": "玉山卡", "date": "2026-11-10", "amount": -5000, "payee": "家樂福", "category": "飲食"},
		{"account": "玉山二卡", "date": "2026-11-10", "amount": -3000, "payee": "全聯", "category": "飲食"},
	}}, &struct{}{})
	setClock(date(2026, 12, 6))
	closeAndPost()
	if a, b := latest("玉山卡"), latest("玉山二卡"); a.Remaining != 5000 || b.Remaining != 3000 {
		t.Fatalf("asked %d and %d", a.Remaining, b.Remaining)
	}

	// Paid at once, short on the second card, with the bank's fee.
	var added struct {
		Transactions []transactionOut `json:"transactions"`
	}
	payment := map[string]any{"account": "台新", "date": "2026-12-10", "amount": -7015, "cleared": true, "splits": []map[string]any{
		{"transferTo": "玉山卡", "amount": -5000}, {"transferTo": "玉山二卡", "amount": -2000},
		{"category": "飲食", "amount": -15, "memo": "手續費"},
	}}
	call(t, s, "add_transactions", map[string]any{"transactions": []any{payment}}, &added)
	entries := added.Transactions[0].Entries
	if len(entries) != 5 || entries[1].Account != "玉山卡" || entries[1].Amount != 5000 || entries[1].Category != "" ||
		entries[0].Cleared != "cleared" || entries[1].Cleared != "uncleared" || entries[4].Category != "飲食" || entries[4].Memo != "手續費" {
		t.Fatalf("entries = %+v", entries)
	}
	if a, b := latest("玉山卡"), latest("玉山二卡"); a.State != api.Paid || b.State != api.Partial || b.Remaining != 1000 {
		t.Fatalf("after paying: %+v, %+v", a, b)
	}

	// What cannot be recorded or changed, and changes nothing.
	id := added.Transactions[0].ID.String()
	for _, tc := range []struct {
		tool string
		args map[string]any
		want string
	}{
		{"add_transactions", map[string]any{"account": "台新", "amount": -100, "transferTo": "玉山卡", "splits": []map[string]any{{"transferTo": "玉山二卡", "amount": -100}}}, "on each part"},
		{"add_transactions", map[string]any{"account": "台新", "amount": -100, "splits": []map[string]any{{"transferTo": "台新", "amount": -100}}}, "another account"},
		{"add_transactions", map[string]any{"account": "台新", "amount": -100, "splits": []map[string]any{{"transferTo": "玉山卡", "amount": -60}, {"amount": -40}}}, "part 2"},
		{"add_transactions", map[string]any{"account": "台新", "amount": -100, "splits": []map[string]any{{"transferTo": "車貸", "amount": -100}}}, "needs a category"},
		{"add_transactions", map[string]any{"account": "台新", "amount": -100, "splits": []map[string]any{{"category": "餘額調整", "amount": -100}}}, "set_balance"},
		{"update_transaction", map[string]any{"id": id, "splits": []map[string]any{{"transferTo": "玉山卡", "amount": -7015}}}, "(account)"},
		{"update_transaction", map[string]any{"id": id, "account": "車貸", "splits": []map[string]any{{"transferTo": "玉山卡", "amount": -7015}}}, "not on that account"},
		{"update_transaction", map[string]any{"id": id, "account": "台新", "splits": []map[string]any{{"transferTo": "玉山卡", "amount": -8000}}}, "splits come to"},
		{"update_transaction", map[string]any{"id": id, "account": "台新", "category": "飲食", "splits": []map[string]any{{"transferTo": "玉山卡", "amount": -7015}}}, "leave out category"},
		{"update_transaction", map[string]any{"id": id, "account": "台新", "amount": -8000}, "give them in splits"},
	} {
		args := tc.args
		if tc.tool == "add_transactions" {
			args = map[string]any{"transactions": []any{tc.args}}
		}
		if text, isErr := callText(t, s, tc.tool, args); !isErr || !strings.Contains(text, tc.want) {
			t.Errorf("%s %v: %q", tc.tool, tc.args, text)
		}
	}
	if b := latest("玉山二卡"); b.Remaining != 1000 {
		t.Fatalf("a refused call changed the payment: %+v", b)
	}

	// The parts anew: 500 more for the second card and no fee. The bank's
	// side stays cleared.
	var updated struct {
		Transaction transactionOut `json:"transaction"`
	}
	call(t, s, "update_transaction", map[string]any{"id": id, "account": "台新", "amount": -7500, "splits": []map[string]any{
		{"transferTo": "玉山卡", "amount": -5000}, {"transferTo": "玉山二卡", "amount": -2500},
	}}, &updated)
	if e := updated.Transaction.Entries; len(e) != 4 || e[2].Cleared != "cleared" || e[3].Cleared != "uncleared" || e[3].Amount != 2500 {
		t.Fatalf("updated = %+v", updated)
	}
	if b := latest("玉山二卡"); b.Remaining != 500 {
		t.Fatalf("after the change: %+v", b)
	}

	// The due date: autopay takes only what is left, on the second card.
	setClock(date(2026, 12, 26))
	if n := closeAndPost(); n != 1 {
		t.Fatalf("autopay posted %d", n)
	}
	if b := latest("玉山二卡"); b.State != api.Paid || b.Paid != 3000 {
		t.Fatalf("after autopay: %+v", b)
	}
	if b := balanceOf(t, admin, f.budget, f.bank.Id); b != 50000-8000 {
		t.Fatalf("bank balance = %d", b)
	}
}

func toolNames(t *testing.T, s *mcp.ClientSession) []string {
	t.Helper()
	tools, err := s.ListTools(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, tool := range tools.Tools {
		out = append(out, tool.Name)
	}
	return out
}

func friendBalance(t *testing.T, b *browser, id uuid.UUID) int64 {
	t.Helper()
	var friends []api.Friend
	decode(t, b.do(http.MethodGet, "/api/friends", nil), &friends)
	for _, f := range friends {
		if f.Id == id {
			return f.Balance
		}
	}
	t.Fatalf("friend %s not listed", id)
	return 0
}

func TestMCPSchedules(t *testing.T) {
	hs := newHarness(t)
	srv := newTestServer(t, hs)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	f := newLedgerFixture(t, admin)
	_, token := newToken(t, admin, "Claude Code", true)
	s, err := connect(t, srv, token)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	if names := toolNames(t, s); !slices.Contains(names, "save_schedule") || !slices.Contains(names, "post_occurrence") {
		t.Fatalf("tools %v", names)
	}

	type saved struct {
		Posted   int         `json:"postedNow"`
		Schedule scheduleOut `json:"schedule"`
	}
	// A new monthly bill, by names; nothing is due yet.
	var got saved
	call(t, s, "save_schedule", map[string]any{
		"rule": "FREQ=MONTHLY;BYMONTHDAY=25", "start": "2026-12-01", "account": "台新",
		"payee": "房東", "category": "飲食", "amount": -15000, "note": "房租",
	}, &got)
	sc := got.Schedule
	if got.Posted != 0 || sc.Account != "台新" || sc.Category != "飲食" || sc.Amount != -15000 ||
		sc.Next != "2026-12-25" || sc.BudgetMode != "full" || sc.HolidayShift != "none" {
		t.Fatalf("made %+v", got)
	}

	// Refused: a rule the page could not read, no category on a budget
	// account, an unknown account.
	for _, tc := range []struct {
		args map[string]any
		want string
	}{
		{map[string]any{"rule": "FREQ=HOURLY", "account": "台新", "amount": -1, "category": "飲食"}, "FREQ"},
		{map[string]any{"rule": "FREQ=MONTHLY;BYHOUR=9", "account": "台新", "amount": -1, "category": "飲食"}, "BYHOUR"},
		{map[string]any{"rule": "FREQ=MONTHLY;BYMONTHDAY=5", "account": "台新", "amount": -1}, "category"},
		{map[string]any{"rule": "FREQ=MONTHLY;BYMONTHDAY=5", "account": "郵局", "amount": -1, "category": "飲食"}, "list_accounts"},
		{map[string]any{"account": "台新", "amount": -1}, "rule"},
	} {
		if text, isErr := callText(t, s, "save_schedule", tc.args); !isErr || !strings.Contains(text, tc.want) {
			t.Errorf("%v: %q", tc.args, text)
		}
	}

	// Changing it keeps what is left out; a transfer drops payee and category.
	call(t, s, "save_schedule", map[string]any{
		"id": sc.ID.String(), "amount": -16000, "holidayShift": "next", "rule": "FREQ=MONTHLY;BYMONTHDAY=-1",
	}, &got)
	if got.Schedule.Amount != -16000 || got.Schedule.Payee != "房東" || got.Schedule.Note != "房租" ||
		got.Schedule.Rule != "FREQ=MONTHLY;BYMONTHDAY=-1" || got.Schedule.HolidayShift != "next" {
		t.Fatalf("changed %+v", got.Schedule)
	}
	var transfer saved
	call(t, s, "save_schedule", map[string]any{
		"rule": "FREQ=MONTHLY;BYMONTHDAY=10", "start": "2026-12-01", "account": "台新", "transferTo": "玉山卡", "amount": -3000,
	}, &transfer)
	if transfer.Schedule.TransferTo != "玉山卡" || transfer.Schedule.Category != "" {
		t.Fatalf("transfer %+v", transfer.Schedule)
	}

	// Skipping one, and posting the next one now.
	var skipped map[string]any
	call(t, s, "skip_occurrence", map[string]any{"id": transfer.Schedule.ID.String(), "occurrence": "2026-12-10"}, &skipped)
	var list struct {
		Schedules []scheduleOut `json:"schedules"`
	}
	call(t, s, "list_schedules", nil, &list)
	i := slices.IndexFunc(list.Schedules, func(x scheduleOut) bool { return x.ID == transfer.Schedule.ID })
	if i < 0 || !slices.Contains(list.Schedules[i].Skips, "2026-12-10") || list.Schedules[i].Next != "2027-01-10" {
		t.Fatalf("after skipping %+v", list.Schedules)
	}
	before := balanceOf(t, admin, f.budget, f.card.Id)
	var posted struct {
		TransactionID string `json:"transactionId"`
	}
	call(t, s, "post_occurrence", map[string]any{"id": transfer.Schedule.ID.String(), "occurrence": "2027-01-10"}, &posted)
	if posted.TransactionID == "" || balanceOf(t, admin, f.budget, f.card.Id) != before+3000 {
		t.Fatalf("posted %+v", posted)
	}

	// Deleting: unknown ids are refused, then both go.
	if text, isErr := callText(t, s, "delete_schedules", map[string]any{"ids": []string{uuid.NewString()}}); !isErr {
		t.Fatalf("deleting an unknown schedule: %q", text)
	}
	var deleted struct {
		Deleted int `json:"deleted"`
	}
	call(t, s, "delete_schedules", map[string]any{"ids": []string{sc.ID.String(), transfer.Schedule.ID.String()}}, &deleted)
	list.Schedules = nil
	call(t, s, "list_schedules", nil, &list)
	if deleted.Deleted != 2 || len(list.Schedules) != 0 {
		t.Fatalf("after deleting %+v", list.Schedules)
	}
}
