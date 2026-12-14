package server

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"

	"factual/apps/api/internal/api"
	"factual/apps/api/internal/invos/invostest"
)

// Integration tests of invoices on shared expenses: the caller's
// transaction of an expense they paid is a purchase like any other
// (ADR-211), and keeps its numbers when the expense is saved again
// (ADR-209).

func TestInvoiceOnSharedExpense(t *testing.T) {
	hs := newHarness(t)
	fake := fakeInvoices(t, hs)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	me, _ := admin.me()
	f := newLedgerFixture(t, admin)
	ming := createFriend(t, admin, "小明")

	fake.SetPeriod("11512",
		invostest.Invoice{Number: "AC00000001", Time: nov(5, "19:30:00"), Amount: "1000", TaxID: "24681357", Seller: "鼎泰豐股份有限公司"},
		invostest.Invoice{Number: "AC00000002", Time: nov(6, "23:10:00"), Amount: "600", TaxID: "13572468", Seller: "計程車行"},
	)
	wantStatus(t, admin.do(http.MethodPut, "/api/invoice-source", api.InvoiceSourceInput{Key: strp(invoiceKey)}), http.StatusOK)

	// I paid 1,000 for dinner from the bank, split equally; Ming paid the
	// 600 taxi, though its invoice went to my carrier.
	dinner := api.SharedExpenseInput{
		Id: uuid.New(), Kind: api.SharedKindExpense, Date: day(5), Payee: ptr("鼎泰豐"), Description: "晚餐", Total: 1000,
		SplitMethod: api.Equal, Payers: []api.SharedPayer{{UserId: me.Id, Amount: 1000}},
		Shares:    []api.SharedShareInput{{UserId: me.Id}, {UserId: ming.Id}},
		AccountId: &f.bank.Id, CategoryId: &f.food.Id,
	}
	taxi := api.SharedExpenseInput{
		Id: uuid.New(), Kind: api.SharedKindExpense, Date: day(6), Description: "計程車", Total: 600,
		SplitMethod: api.Equal, Payers: []api.SharedPayer{{UserId: ming.Id, Amount: 600}},
		Shares:     []api.SharedShareInput{{UserId: me.Id}, {UserId: ming.Id}},
		CategoryId: &f.food.Id,
	}
	if code, probs := saveShared(admin, ming, []api.SharedExpenseInput{dinner, taxi}); code != http.StatusOK {
		t.Fatalf("save = %d %+v", code, probs)
	}
	mine := friendExpenses(t, admin, ming).Expenses
	var dinnerTx uuid.UUID
	for _, x := range mine {
		if x.Id == dinner.Id && x.Mine.TransactionId != nil {
			dinnerTx = *x.Mine.TransactionId
		}
	}
	if dinnerTx == uuid.Nil {
		t.Fatalf("no transaction of the dinner: %+v", mine)
	}

	// The dinner is the invoice's suggestion, what I paid being all of it;
	// the taxi paid nothing from my accounts, so it is no candidate.
	inv := byNumber(t, invoicePage(t, admin, f.budget, "11512"))
	if a := inv["AC00000001"]; a.Status != api.InvoiceStatusSuggested || a.Suggestion == nil || *a.Suggestion != dinnerTx ||
		a.Candidates[0].Paid != 1000 || a.Candidates[0].AccountId != f.bank.Id {
		t.Fatalf("dinner's invoice = %+v", a)
	}
	if b := inv["AC00000002"]; b.Status != api.InvoiceStatusUnrecorded || len(b.Candidates) != 0 {
		t.Fatalf("taxi's invoice = %+v", b)
	}

	// Accepting puts the number on my transaction of the expense.
	dinnerInv := inv["AC00000001"].Id
	acts := []api.InvoiceAction{{InvoiceId: &dinnerInv, Action: api.InvoiceActionLink, TransactionId: &dinnerTx}}
	wantStatus(t, admin.do(http.MethodPost, budgetPath(f.budget, "/invoices/batch"), api.InvoiceBatch{Actions: &acts}), http.StatusOK)
	if got := invoiceOf(t, register(t, admin, f.budget, f.bank), dinnerTx); got != "AC00000001" {
		t.Fatalf("linked = %q", got)
	}

	// Saving the expense again (a new total, a new description) writes the
	// transaction again and keeps its number.
	dinner.Total, dinner.Description = 1100, "晚餐和甜點"
	dinner.Payers = []api.SharedPayer{{UserId: me.Id, Amount: 1100}}
	if code, probs := saveShared(admin, ming, []api.SharedExpenseInput{dinner}); code != http.StatusOK {
		t.Fatalf("save again = %d %+v", code, probs)
	}
	bank := register(t, admin, f.budget, f.bank)
	if got := invoiceOf(t, bank, dinnerTx); got != "AC00000001" {
		t.Fatalf("after saving again = %q", got)
	}
	for _, tx := range bank {
		if tx.Id == dinnerTx && !strings.Contains(tx.Note, "甜點") {
			t.Errorf("not written again: %+v", tx)
		}
	}
	if a := byNumber(t, invoicePage(t, admin, f.budget, "11512"))["AC00000001"]; a.Status != api.InvoiceStatusRecorded ||
		a.Transaction == nil || a.Transaction.Id != dinnerTx {
		t.Fatalf("recorded = %+v", a)
	}
}

// ADR-222: an invoice recorded as a shared expense from the 發票 page.
func TestInvoiceSplit(t *testing.T) {
	hs := newHarness(t)
	fake := fakeInvoices(t, hs)
	hs.addUser("ming", "ming-password")
	admin := hs.browser().mustLogin(adminName, adminPassword)
	ming := hs.browser().mustLogin("ming", "ming-password")
	me, _ := admin.me()
	mingUser, _ := ming.me()
	f := newLedgerFixture(t, admin)
	mb := createBudget(t, ming, "明的帳", true)

	// Ming and I are friends; a group of me and two placeholders.
	if code, probs := saveSplitting(admin, api.SplittingBatch{Requests: []api.FriendRequestInput{{Id: uuid.New(), Username: "ming"}}}); code != http.StatusOK {
		t.Fatalf("request = %d %+v", code, probs)
	}
	if code, probs := saveSplitting(ming, api.SplittingBatch{AcceptRequests: []uuid.UUID{me.Id}}); code != http.StatusOK {
		t.Fatalf("accept = %d %+v", code, probs)
	}
	friend := listFriends(t, admin)[mingUser.Id]
	rec := admin.do(http.MethodPost, "/api/groups", api.GroupInput{
		Name: "花蓮", Members: []api.GroupMemberInput{{DisplayName: ptr("小華")}, {DisplayName: ptr("阿美")}},
	})
	wantStatus(t, rec, http.StatusCreated)
	var g api.Group
	decode(t, rec, &g)
	hua, mei := g.Members[1].UserId, g.Members[2].UserId

	const hotpot = "24681357"
	fake.SetPeriod("11512",
		invostest.Invoice{Number: "AD00000001", Time: nov(12, "19:30:00"), Amount: "901", TaxID: hotpot, Seller: "老四川股份有限公司",
			Items: []invostest.Item{{Name: "火鍋", Quantity: "1", Total: "800"}, {Name: "飲料", Quantity: "1", Total: "101"}}},
		invostest.Invoice{Number: "AD00000002", Time: nov(13, "12:00:00"), Amount: "3000", Seller: "民宿"},
		invostest.Invoice{Number: "AD00000003", Time: nov(14, "12:00:00"), Amount: "1000", Seller: "租車行"},
		invostest.Invoice{Number: "AD00000004", Time: nov(15, "12:00:00"), Amount: "50", Seller: "便利商店"},
		invostest.Invoice{Number: "AD00000005", Time: nov(18, "19:00:00"), Amount: "700", TaxID: hotpot, Seller: "老四川股份有限公司"},
	)
	wantStatus(t, admin.do(http.MethodPut, "/api/invoice-source", api.InvoiceSourceInput{Key: strp(invoiceKey)}), http.StatusOK)
	inv := byNumber(t, invoicePage(t, admin, f.budget, "11512"))
	id := func(n string) *uuid.UUID { u := inv[n].Id; return &u }
	yes := true
	batch := func(budget api.Budget, a ...api.InvoiceAction) *httptest.ResponseRecorder {
		return admin.do(http.MethodPost, budgetPath(budget, "/invoices/batch"), api.InvoiceBatch{Actions: &a})
	}

	// Problems, on the invoices; nothing is saved.
	nobody := uuid.New()
	probs := wantProblems(t, batch(f.budget,
		api.InvoiceAction{InvoiceId: id("AD00000001"), Action: api.InvoiceActionSplit, AccountId: &f.bank.Id, CategoryId: &f.food.Id},
		api.InvoiceAction{InvoiceId: id("AD00000002"), Action: api.InvoiceActionSplit, FriendId: &nobody, AccountId: &f.bank.Id, CategoryId: &f.food.Id},
		api.InvoiceAction{InvoiceId: id("AD00000003"), Action: api.InvoiceActionSplit, GroupId: &g.Id, Payee: strp("租車"), CategoryId: &f.food.Id},
		api.InvoiceAction{InvoiceId: id("AD00000004"), Action: api.InvoiceActionSplit, FriendId: &friend.Id, Payee: strp("超商"), AccountId: &f.bank.Id},
		api.InvoiceAction{InvoiceId: id("AD00000005"), Action: api.InvoiceActionSplit, GroupId: &g.Id, Payee: strp("老四川"), AccountId: &f.loan.Id, CategoryId: &f.food.Id},
	))
	for n, code := range map[string]string{
		"AD00000001": "party_required", "AD00000002": "not_found", "AD00000003": "account_required",
		"AD00000004": "category_required", "AD00000005": "account_not_on_budget",
	} {
		if p := probs[*id(n)]; p.Code != code {
			t.Errorf("%s: %+v, want %s", n, p, code)
		}
	}
	// Another budget of mine does not record my side with them.
	work := createBudget(t, admin, "公司帳", false)
	workCash := createAccount(t, admin, work, accountInput("零用金", api.NewAccountKindCash, true, 1000))
	if p := wantProblems(t, batch(work, api.InvoiceAction{
		InvoiceId: id("AD00000001"), Action: api.InvoiceActionSplit, FriendId: &friend.Id, Payee: strp("老四川"), AccountId: &workCash.Id,
	}))[*id("AD00000001")]; p.Code != "other_budget" {
		t.Errorf("another budget: %+v", p)
	}
	if n := len(friendExpenses(t, admin, friend).Expenses); n != 0 {
		t.Fatalf("saved %d expenses", n)
	}

	// Hotpot with Ming, its items as the description; the inn with the
	// whole group; the car with Hua only.
	rec = batch(f.budget,
		api.InvoiceAction{InvoiceId: id("AD00000001"), Action: api.InvoiceActionSplit, FriendId: &friend.Id, Payee: strp("老四川"),
			AccountId: &f.bank.Id, CategoryId: &f.food.Id, ItemsNote: &yes},
		api.InvoiceAction{InvoiceId: id("AD00000002"), Action: api.InvoiceActionSplit, GroupId: &g.Id, Payee: strp("民宿"),
			AccountId: &f.bank.Id, CategoryId: &f.food.Id, Note: strp("住宿")},
		api.InvoiceAction{InvoiceId: id("AD00000003"), Action: api.InvoiceActionSplit, GroupId: &g.Id, Payee: strp("租車行"),
			AccountId: &f.card.Id, CategoryId: &f.food.Id, Among: &[]uuid.UUID{me.Id, hua}},
	)
	wantStatus(t, rec, http.StatusOK)
	var saved api.InvoiceBatchSaved
	decode(t, rec, &saved)
	if len(saved.Recorded) != 3 {
		t.Fatalf("saved = %+v", saved)
	}
	txOf := map[uuid.UUID]uuid.UUID{}
	for _, r := range saved.Recorded {
		txOf[r.InvoiceId] = r.TransactionId
	}

	// The expense with Ming: I paid 901, the odd unit mine; my transaction
	// carries the number, Ming's does not.
	xs := friendExpenses(t, admin, friend).Expenses
	if len(xs) != 1 {
		t.Fatalf("expenses with ming = %+v", xs)
	}
	x := xs[0]
	shares := map[uuid.UUID]int64{}
	for _, sh := range x.Shares {
		shares[sh.UserId] = sh.Amount
	}
	if x.Total != 901 || x.Payee != "老四川" || x.Description != "火鍋、飲料" || x.Date.String() != "2026-11-12" ||
		x.Mine.TransactionId == nil || *x.Mine.TransactionId != txOf[*id("AD00000001")] || shares[me.Id] != 451 || shares[mingUser.Id] != 450 {
		t.Fatalf("hotpot = %+v", x)
	}
	if got := invoiceOf(t, register(t, admin, f.budget, f.bank), *x.Mine.TransactionId); got != "AD00000001" {
		t.Errorf("my transaction carries %q", got)
	}
	mine := listFriends(t, ming)[me.Id]
	theirs := sharedTransaction(t, ming, mb, accountByID(t, ming, mb, *mine.AccountId), x.Id)
	if theirs == nil || len(theirs.InvoiceNumbers) != 0 || !theirs.NeedsReview {
		t.Errorf("ming's transaction = %+v", theirs)
	}
	if n := notificationsOf(t, ming, api.NotificationKindExpenses); len(n) != 1 {
		t.Errorf("ming heard %+v", n)
	}

	// The group: the inn among the three, the car between Hua and me.
	ge := groupExpenses(t, admin, g)
	if len(ge.Expenses) != 2 {
		t.Fatalf("group expenses = %+v", ge.Expenses)
	}
	if b := memberBalances(ge.Group); b[me.Id] != 2000+500 || b[hua] != -1000-500 || b[mei] != -1000 {
		t.Errorf("balances = %+v", b)
	}
	for _, e := range ge.Expenses {
		if e.Total == 3000 && e.Description != "住宿" {
			t.Errorf("inn = %+v", e)
		}
	}
	if got := invoiceOf(t, register(t, admin, f.budget, f.card), txOf[*id("AD00000003")]); got != "AD00000003" {
		t.Errorf("car's transaction carries %q", got)
	}

	// The page says they are recorded, and the seller was learned.
	inv = byNumber(t, invoicePage(t, admin, f.budget, "11512"))
	for _, n := range []string{"AD00000001", "AD00000002", "AD00000003"} {
		if a := inv[n]; a.Status != api.InvoiceStatusRecorded || a.Transaction == nil || a.Transaction.Id != txOf[a.Id] {
			t.Errorf("%s = %+v", n, a)
		}
	}
	if g := inv["AD00000005"].Guess; g.Payee != "老四川" {
		t.Errorf("learned = %+v", g)
	}

	// Changing the expense on the friend's page keeps the number.
	in := api.SharedExpenseInput{
		Id: x.Id, Kind: api.SharedKindExpense, Date: x.Date, Payee: &x.Payee, Description: x.Description, Total: 901,
		SplitMethod: api.Exact, Payers: []api.SharedPayer{{UserId: me.Id, Amount: 901}},
		Shares:    []api.SharedShareInput{{UserId: me.Id, Amount: ptr(int64(601))}, {UserId: mingUser.Id, Amount: ptr(int64(300))}},
		AccountId: &f.bank.Id, CategoryId: &f.food.Id,
	}
	if code, probs := saveShared(admin, friend, []api.SharedExpenseInput{in}); code != http.StatusOK {
		t.Fatalf("changed = %d %+v", code, probs)
	}
	if got := invoiceOf(t, register(t, admin, f.budget, f.bank), *x.Mine.TransactionId); got != "AD00000001" {
		t.Errorf("after changing it carries %q", got)
	}
}

// ADR-223: an expense someone else recorded that I paid pays from my
// 待確認付款 until I say from where; its invoice finds it, and linking it
// names the account.
func TestInvoiceUnconfirmedPayment(t *testing.T) {
	hs := newHarness(t)
	fake := fakeInvoices(t, hs)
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

	// Ming records a taxi and a snack I paid for both of us.
	taxi := api.SharedExpenseInput{
		Id: uuid.New(), Kind: api.SharedKindExpense, Date: day(6), Payee: ptr("大車隊"), Description: "計程車", Total: 600,
		SplitMethod: api.Equal, Payers: []api.SharedPayer{{UserId: me.Id, Amount: 600}},
		Shares:     []api.SharedShareInput{{UserId: me.Id}, {UserId: mingUser.Id}},
		CategoryId: &transport.Id,
	}
	snack := api.SharedExpenseInput{
		Id: uuid.New(), Kind: api.SharedKindExpense, Date: day(7), Payee: ptr("雞排"), Description: "宵夜", Total: 300,
		SplitMethod: api.Equal, Payers: []api.SharedPayer{{UserId: me.Id, Amount: 300}},
		Shares:     []api.SharedShareInput{{UserId: me.Id}, {UserId: mingUser.Id}},
		CategoryId: &transport.Id,
	}
	mine := listFriends(t, ming)[me.Id]
	if code, probs := saveShared(ming, mine, []api.SharedExpenseInput{taxi, snack}); code != http.StatusOK {
		t.Fatalf("ming's save = %d %+v", code, probs)
	}
	friend := listFriends(t, admin)[mingUser.Id]
	friendAccount := accountByID(t, admin, f.budget, *friend.AccountId)
	payment := func(tx *api.Transaction) (account uuid.UUID, amount int64) {
		for _, e := range tx.Entries {
			if e.AccountId != friendAccount.Id {
				return e.AccountId, e.Amount
			}
		}
		return uuid.Nil, 0
	}
	taxiTx := sharedTransaction(t, admin, f.budget, friendAccount, taxi.Id)
	suspense, paid := payment(taxiTx)
	if taxiTx == nil || paid != -600 || accountByID(t, admin, f.budget, suspense).Kind != api.AccountKindSuspense {
		t.Fatalf("my taxi = %+v", taxiTx)
	}

	fake.SetPeriod("11512",
		invostest.Invoice{Number: "AF00000001", Time: nov(6, "23:10:00"), Amount: "600", TaxID: "13572468", Seller: "大車隊股份有限公司"},
		invostest.Invoice{Number: "AF00000002", Time: nov(7, "23:30:00"), Amount: "300", Seller: "雞排攤"},
	)
	wantStatus(t, admin.do(http.MethodPut, "/api/invoice-source", api.InvoiceSourceInput{Key: strp(invoiceKey)}), http.StatusOK)

	// What I paid from 待確認付款 is what the invoice paid.
	inv := byNumber(t, invoicePage(t, admin, f.budget, "11512"))
	a := inv["AF00000001"]
	if a.Status != api.InvoiceStatusSuggested || a.Suggestion == nil || *a.Suggestion != taxiTx.Id || !a.Candidates[0].Unconfirmed ||
		a.Candidates[0].Paid != 600 || a.Candidates[0].AccountId != suspense {
		t.Fatalf("taxi's invoice = %+v", a)
	}
	taxiInv, snackInv := a.Id, inv["AF00000002"].Id
	snackTx := sharedTransaction(t, admin, f.budget, friendAccount, snack.Id).Id
	batch := func(a ...api.InvoiceAction) *httptest.ResponseRecorder {
		return admin.do(http.MethodPost, budgetPath(f.budget, "/invoices/batch"), api.InvoiceBatch{Actions: &a})
	}

	// It is paid from an account on the budget.
	if p := wantProblems(t, batch(api.InvoiceAction{InvoiceId: &taxiInv, Action: api.InvoiceActionLink, TransactionId: &taxiTx.Id, AccountId: &f.loan.Id}))[taxiInv]; p.Code != "account_not_on_budget" {
		t.Errorf("off budget: %+v", p)
	}
	// Linking the taxi names the card; the snack, linked without an
	// account, stays to confirm.
	wantStatus(t, batch(
		api.InvoiceAction{InvoiceId: &taxiInv, Action: api.InvoiceActionLink, TransactionId: &taxiTx.Id, AccountId: &f.card.Id},
		api.InvoiceAction{InvoiceId: &snackInv, Action: api.InvoiceActionLink, TransactionId: &snackTx},
	), http.StatusOK)
	taxiTx = sharedTransaction(t, admin, f.budget, friendAccount, taxi.Id)
	if account, amount := payment(taxiTx); account != f.card.Id || amount != -600 || strings.Join(taxiTx.InvoiceNumbers, " ") != "AF00000001" {
		t.Fatalf("named = %+v", taxiTx)
	}
	if got := balanceOf(t, admin, f.budget, suspense); got != -300 {
		t.Errorf("待確認付款 = %d", got)
	}
	inv = byNumber(t, invoicePage(t, admin, f.budget, "11512"))
	if a := inv["AF00000001"]; a.Status != api.InvoiceStatusRecorded || a.Transaction.Unconfirmed || a.Transaction.AccountId != f.card.Id {
		t.Errorf("taxi recorded = %+v", a.Transaction)
	}
	if b := inv["AF00000002"]; b.Status != api.InvoiceStatusRecorded || !b.Transaction.Unconfirmed || b.Transaction.Paid != 300 {
		t.Errorf("snack recorded = %+v", b.Transaction)
	}

	// Ming changes the taxi: my side keeps the card and the number.
	taxi.Description = "計程車回家"
	if code, probs := saveShared(ming, mine, []api.SharedExpenseInput{taxi}); code != http.StatusOK {
		t.Fatalf("ming's change = %d %+v", code, probs)
	}
	taxiTx = sharedTransaction(t, admin, f.budget, friendAccount, taxi.Id)
	if account, _ := payment(taxiTx); account != f.card.Id || strings.Join(taxiTx.InvoiceNumbers, " ") != "AF00000001" {
		t.Errorf("after ming's change = %+v", taxiTx)
	}
}
