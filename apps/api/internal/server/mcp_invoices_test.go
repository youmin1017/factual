package server

import (
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"

	"factual/apps/api/internal/api"
	"factual/apps/api/internal/invos/invostest"
)

// Integration tests of e-invoices through the connector (ADR-209, ADR-213).

func TestMCPInvoiceNumbers(t *testing.T) {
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

	var added struct {
		Transactions []transactionOut `json:"transactions"`
	}
	call(t, s, "add_transactions", map[string]any{"transactions": []map[string]any{
		{"account": "玉山卡", "date": "2026-11-18", "amount": -58, "payee": "全聯", "category": "飲食", "invoiceNumbers": []string{"xy87654321"}},
	}}, &added)
	if len(added.Transactions) != 1 || strings.Join(added.Transactions[0].InvoiceNumbers, " ") != "XY87654321" {
		t.Fatalf("added = %+v", added)
	}
	id := added.Transactions[0].ID
	if got := invoiceOf(t, register(t, admin, f.budget, f.card), id); got != "XY87654321" {
		t.Fatalf("saved number = %q", got)
	}

	// The register shows it; an update without it keeps it; one with it changes it.
	var reg struct {
		Transactions []transactionOut `json:"transactions"`
	}
	call(t, s, "get_register", map[string]any{"account": "玉山卡"}, &reg)
	if len(reg.Transactions) == 0 || strings.Join(reg.Transactions[0].InvoiceNumbers, " ") != "XY87654321" {
		t.Fatalf("get_register = %+v", reg)
	}
	var updated struct {
		Transaction transactionOut `json:"transaction"`
	}
	call(t, s, "update_transaction", map[string]any{"id": id.String(), "note": "豆漿"}, &updated)
	if strings.Join(updated.Transaction.InvoiceNumbers, " ") != "XY87654321" {
		t.Fatalf("kept = %+v", updated.Transaction)
	}
	var cleared struct {
		Transaction transactionOut `json:"transaction"`
	}
	call(t, s, "update_transaction", map[string]any{"id": id.String(), "invoiceNumbers": []string{}}, &cleared)
	if got := invoiceOf(t, register(t, admin, f.budget, f.card), id); got != "" || len(cleared.Transaction.InvoiceNumbers) != 0 {
		t.Fatalf("taken off: %q, %+v", got, cleared.Transaction)
	}

	// A number on two transactions is refused, as the register refuses it.
	call(t, s, "update_transaction", map[string]any{"id": id.String(), "invoiceNumbers": []string{"AB12345678", "AB12345679"}}, &updated)
	if strings.Join(updated.Transaction.InvoiceNumbers, " ") != "AB12345678 AB12345679" {
		t.Fatalf("two numbers = %+v", updated.Transaction)
	}
	text, isErr := callText(t, s, "add_transactions", map[string]any{"transactions": []map[string]any{
		{"account": "玉山卡", "amount": -10, "category": "飲食", "invoiceNumbers": []string{"AB12345678"}},
	}})
	if !isErr || !strings.Contains(text, "invoice") {
		t.Fatalf("taken: %q", text)
	}
}

func TestMCPListInvoices(t *testing.T) {
	hs := newHarness(t)
	fake := fakeInvoices(t, hs)
	srv := newTestServer(t, hs)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	f := newLedgerFixture(t, admin)
	fake.SetPeriod("11512",
		invostest.Invoice{Number: "AB00000001", Time: nov(5, "18:30:00"), Amount: "80", TaxID: "12345678", Seller: "大大股份有限公司", Brand: "大大超市",
			Items: []invostest.Item{{Name: "牛奶", Quantity: "2", Total: "60"}, {Name: "麵包", Quantity: "1", Total: "20"}}},
		invostest.Invoice{Number: "AB00000002", Time: nov(12, "12:00:00"), Amount: "45", Seller: "好吃小吃店股份有限公司",
			CarrierType: "3J0002", Barcode: "/AAA1111"},
		invostest.Invoice{Number: "AB00000003", Time: nov(3, "09:00:00"), Amount: "120", Seller: "麵包店"},
	)
	_, token := newToken(t, admin, "Claude", true)
	s, err := connect(t, srv, token)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()

	var out invoicesOut
	call(t, s, "list_invoices", map[string]any{}, &out)
	if !strings.Contains(out.Source, "not connected") || len(out.Invoices) != 0 || out.Period != "11512" {
		t.Fatalf("before a key: %+v", out)
	}

	wantStatus(t, admin.do(http.MethodPut, "/api/invoice-source", api.InvoiceSourceInput{Key: strp(invoiceKey)}), http.StatusOK)
	groceries := uuid.New()
	wantStatus(t, save(admin, f.budget, []api.TransactionInput{
		{Id: groceries, Date: day(5), Payee: "大大超市", Entries: []api.EntryInput{entry(f.card.Id, &f.food.Id, -80)}},
		{Id: uuid.New(), Date: day(3), Payee: "麵包店", InvoiceNumbers: nums("AB00000003"), Entries: []api.EntryInput{entry(f.bank.Id, &f.food.Id, -120)}},
	}), http.StatusOK)

	call(t, s, "list_invoices", map[string]any{"period": "11512"}, &out)
	if !strings.Contains(out.Source, "connected, last fetched") || len(out.Invoices) != 2 ||
		out.Counts["suggested"] != 1 || out.Counts["unrecorded"] != 1 || out.Counts["recorded"] != 1 {
		t.Fatalf("todo = %+v", out)
	}
	byNum := map[string]invoiceOut{}
	for _, inv := range out.Invoices {
		byNum[inv.Number] = inv
	}
	a := byNum["AB00000001"]
	if a.Status != "suggested" || a.Suggestion == nil || a.Suggestion.ID != groceries.String() || a.Suggestion.Account != "玉山卡" ||
		a.Seller != "大大超市" || a.Time != "18:30" || strings.Join(a.Items, "、") != "牛奶 ×2、麵包" || a.Guess != nil {
		t.Fatalf("suggested = %+v", a)
	}
	b := byNum["AB00000002"]
	if b.Status != "unrecorded" || b.Carrier != "手機條碼" || b.Guess == nil || b.Guess.Payee != "好吃小吃店" || b.Seller != "好吃小吃店股份有限公司" {
		t.Fatalf("unrecorded = %+v", b)
	}

	// Claude records what is left with record_invoices (ADR-219): the
	// suggestion linked, a new transaction from the guess with its items as
	// the note, and the carrier's account.
	var recorded struct {
		Recorded []invoiceRecordedOut `json:"recorded"`
		Carriers int                  `json:"carriers"`
	}
	call(t, s, "record_invoices", map[string]any{
		"invoices": []map[string]any{
			{"number": a.Number, "action": "link", "transactionId": a.Suggestion.ID},
			{"number": "ab00000002", "action": "create", "account": "玉山卡", "category": "飲食", "brand": "好吃"},
		},
		"carriers": []map[string]any{{"carrier": "手機條碼", "account": ""}},
	}, &recorded)
	if len(recorded.Recorded) != 2 || recorded.Recorded[0].Number != a.Number || recorded.Recorded[0].TransactionID != groceries.String() ||
		recorded.Carriers != 1 {
		t.Fatalf("record_invoices = %+v", recorded)
	}
	for _, tx := range register(t, admin, f.budget, f.card) {
		if tx.Id == groceries && tx.Note != "牛奶 ×2、麵包" {
			t.Errorf("the items went into the empty note: %q", tx.Note)
		}
		if strings.Join(tx.InvoiceNumbers, " ") == "AB00000002" && (tx.PayeeName == nil || *tx.PayeeName != "好吃" || tx.Entries[0].Amount != -45) {
			t.Errorf("created = %+v", tx)
		}
	}
	if text, isErr := callText(t, s, "record_invoices", map[string]any{
		"invoices": []map[string]any{{"number": "AB00000009", "action": "dismiss"}},
	}); !isErr || !strings.Contains(text, "not in period") {
		t.Errorf("an invoice of another period: %s", text)
	}
	if text, isErr := callText(t, s, "record_invoices", map[string]any{
		"invoices": []map[string]any{{"number": "AB00000002", "action": "link", "transactionId": uuid.NewString()}},
	}); !isErr || !strings.Contains(text, "AB00000002: transaction not found") {
		t.Errorf("a problem names its invoice: %s", text)
	}
	call(t, s, "list_invoices", map[string]any{"show": "recorded"}, &out)
	if len(out.Invoices) != 3 || out.Counts["recorded"] != 3 {
		t.Fatalf("recorded = %+v", out)
	}
	for _, inv := range out.Invoices {
		if inv.Recorded == nil || inv.Recorded.Paid != inv.Amount {
			t.Errorf("%s recorded on %+v", inv.Number, inv.Recorded)
		}
	}
	if text, isErr := callText(t, s, "list_invoices", map[string]any{"show": "some"}); !isErr || !strings.Contains(text, "show is") {
		t.Errorf("a wrong show: %s", text)
	}
}

// ADR-222: Claude records an invoice as a shared expense, naming the group
// and who share it.
func TestMCPRecordInvoiceSplit(t *testing.T) {
	hs := newHarness(t)
	fake := fakeInvoices(t, hs)
	srv := newTestServer(t, hs)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	me, _ := admin.me()
	f := newLedgerFixture(t, admin)
	rec := admin.do(http.MethodPost, "/api/groups", api.GroupInput{
		Name: "花蓮", Members: []api.GroupMemberInput{{DisplayName: ptr("小華")}, {DisplayName: ptr("阿美")}},
	})
	wantStatus(t, rec, http.StatusCreated)
	var g api.Group
	decode(t, rec, &g)
	fake.SetPeriod("11512",
		invostest.Invoice{Number: "AE00000001", Time: nov(14, "12:00:00"), Amount: "1000", Seller: "租車行股份有限公司"},
	)
	wantStatus(t, admin.do(http.MethodPut, "/api/invoice-source", api.InvoiceSourceInput{Key: strp(invoiceKey)}), http.StatusOK)
	_, token := newToken(t, admin, "Claude", true)
	s, err := connect(t, srv, token)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()

	if text, isErr := callText(t, s, "record_invoices", map[string]any{
		"invoices": []map[string]any{{"number": "AE00000001", "action": "split", "friend": "沒這人", "account": "台新", "category": "飲食"}},
	}); !isErr || !strings.Contains(text, "no such friend") {
		t.Errorf("an unknown friend: %s", text)
	}
	var recorded struct {
		Recorded []invoiceRecordedOut `json:"recorded"`
	}
	call(t, s, "record_invoices", map[string]any{
		"invoices": []map[string]any{{"number": "AE00000001", "action": "split", "group": "花蓮", "among": []string{"me", "小華"},
			"account": "台新", "category": "飲食"}},
	}, &recorded)
	if len(recorded.Recorded) != 1 {
		t.Fatalf("record_invoices = %+v", recorded)
	}
	ge := groupExpenses(t, admin, g)
	if len(ge.Expenses) != 1 || ge.Expenses[0].Total != 1000 || ge.Expenses[0].Payee != "租車行" || len(ge.Expenses[0].Shares) != 2 {
		t.Fatalf("group expenses = %+v", ge.Expenses)
	}
	if b := memberBalances(ge.Group); b[me.Id] != 500 {
		t.Errorf("balances = %+v", b)
	}
	if got := invoiceOf(t, register(t, admin, f.budget, f.bank), uuid.MustParse(recorded.Recorded[0].TransactionID)); got != "AE00000001" {
		t.Errorf("my transaction carries %q", got)
	}
}

// ADR-223: Claude sees a candidate paid from 待確認付款 and names the
// account when linking the invoice to it.
func TestMCPLinkUnconfirmed(t *testing.T) {
	hs := newHarness(t)
	fake := fakeInvoices(t, hs)
	srv := newTestServer(t, hs)
	hs.addUser("ming", "ming-password")
	admin := hs.browser().mustLogin(adminName, adminPassword)
	ming := hs.browser().mustLogin("ming", "ming-password")
	me, _ := admin.me()
	mingUser, _ := ming.me()
	f := newLedgerFixture(t, admin)
	mb := createBudget(t, ming, "明的帳", false)
	rec := createCategory(t, ming, mb, nil, "交通", api.CategoryKindExpense)
	wantStatus(t, rec, http.StatusCreated)
	var transport api.Category
	decode(t, rec, &transport)
	if code, probs := saveSplitting(admin, api.SplittingBatch{Requests: []api.FriendRequestInput{{Id: uuid.New(), Username: "ming"}}}); code != http.StatusOK {
		t.Fatalf("request = %d %+v", code, probs)
	}
	if code, probs := saveSplitting(ming, api.SplittingBatch{AcceptRequests: []uuid.UUID{me.Id}}); code != http.StatusOK {
		t.Fatalf("accept = %d %+v", code, probs)
	}
	taxi := api.SharedExpenseInput{
		Id: uuid.New(), Kind: api.SharedKindExpense, Date: day(6), Payee: ptr("大車隊"), Description: "計程車", Total: 600,
		SplitMethod: api.Equal, Payers: []api.SharedPayer{{UserId: me.Id, Amount: 600}},
		Shares:     []api.SharedShareInput{{UserId: me.Id}, {UserId: mingUser.Id}},
		CategoryId: &transport.Id,
	}
	if code, probs := saveShared(ming, listFriends(t, ming)[me.Id], []api.SharedExpenseInput{taxi}); code != http.StatusOK {
		t.Fatalf("ming's save = %d %+v", code, probs)
	}
	fake.SetPeriod("11512",
		invostest.Invoice{Number: "AG00000001", Time: nov(6, "23:10:00"), Amount: "600", Seller: "大車隊股份有限公司"},
	)
	wantStatus(t, admin.do(http.MethodPut, "/api/invoice-source", api.InvoiceSourceInput{Key: strp(invoiceKey)}), http.StatusOK)
	_, token := newToken(t, admin, "Claude", true)
	s, err := connect(t, srv, token)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()

	var out invoicesOut
	call(t, s, "list_invoices", map[string]any{}, &out)
	if len(out.Invoices) != 1 || out.Invoices[0].Suggestion == nil || !out.Invoices[0].Suggestion.Unconfirmed || out.Invoices[0].Suggestion.Paid != 600 {
		t.Fatalf("list_invoices = %+v", out)
	}
	call(t, s, "record_invoices", map[string]any{
		"invoices": []map[string]any{{"number": "AG00000001", "action": "link", "transactionId": out.Invoices[0].Suggestion.ID, "account": "玉山卡"}},
	}, &map[string]any{})
	friend := listFriends(t, admin)[mingUser.Id]
	tx := sharedTransaction(t, admin, f.budget, accountByID(t, admin, f.budget, *friend.AccountId), taxi.Id)
	var paidFrom uuid.UUID
	for _, e := range tx.Entries {
		if e.Amount == -600 {
			paidFrom = e.AccountId
		}
	}
	if paidFrom != f.card.Id || strings.Join(tx.InvoiceNumbers, " ") != "AG00000001" {
		t.Errorf("linked = %+v", tx)
	}

	// Another one, without an invoice: it is confirmed by naming the account
	// (ADR-239), not before.
	taxi.Id = uuid.New()
	if code, probs := saveShared(ming, listFriends(t, ming)[me.Id], []api.SharedExpenseInput{taxi}); code != http.StatusOK {
		t.Fatalf("ming's second = %d %+v", code, probs)
	}
	id := sharedTransaction(t, admin, f.budget, accountByID(t, admin, f.budget, *friend.AccountId), taxi.Id).Id.String()
	var confirmed struct {
		Confirmed int `json:"confirmed"`
	}
	call(t, s, "review_transactions", map[string]any{"ids": []string{id}}, &confirmed)
	if confirmed.Confirmed != 0 {
		t.Errorf("confirmed %d without the account that paid", confirmed.Confirmed)
	}
	call(t, s, "update_transaction", map[string]any{"id": id, "paidFrom": "玉山卡"}, &map[string]any{})
	tx = sharedTransaction(t, admin, f.budget, accountByID(t, admin, f.budget, *friend.AccountId), taxi.Id)
	onCard := slices.ContainsFunc(tx.Entries, func(e api.Entry) bool { return e.AccountId == f.card.Id && e.Amount == -600 })
	if tx.NeedsReview || !onCard {
		t.Errorf("after naming the account: %+v", tx)
	}
	if text, isErr := callText(t, s, "update_transaction", map[string]any{"id": id, "paidFrom": "玉山卡"}); !isErr {
		t.Errorf("named twice = %s", text)
	}
}
