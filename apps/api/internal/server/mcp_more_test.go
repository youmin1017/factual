package server

import (
	"context"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"factual/apps/api/internal/api"
)

// Integration tests of the connector's tools for accounts, the budget's
// structure, cards, loans, splitting and the rest (ADR-233).

func TestMCPAccountsAndFinance(t *testing.T) {
	hs := newHarness(t)
	srv := newTestServer(t, hs)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	newLedgerFixture(t, admin)

	// A read-only token reads the new tools and lists no new writing one.
	_, readToken := newToken(t, admin, "唯讀", false)
	rs, err := connect(t, srv, readToken)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rs.Close() }()
	readNames := toolNames(t, rs)
	for _, want := range []string{"get_summary", "get_months", "list_payees", "preview_loan", "list_invitations", "list_notifications", "get_invoice_source", "get_preferences", "list_holidays"} {
		if !slices.Contains(readNames, want) {
			t.Fatalf("no %s in %v", want, readNames)
		}
	}
	for _, no := range []string{"add_account", "add_category", "settle_up", "set_loan", "save_goal", "sync_invoices", "create_budget"} {
		if slices.Contains(readNames, no) {
			t.Fatalf("a read-only token lists %s", no)
		}
	}

	_, token := newToken(t, admin, "Claude", true)
	s, err := connect(t, srv, token)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()

	// Accounts: a bank account, a card with its settings, then changes.
	var added struct {
		Account api.Account `json:"account"`
	}
	call(t, s, "add_account", map[string]any{"name": "郵局", "kind": "bank", "openingBalance": 12000, "openingDate": "2026-11-01"}, &added)
	if added.Account.Name != "郵局" || added.Account.Balance != 12000 || !added.Account.OnBudget {
		t.Fatalf("added = %+v", added)
	}
	call(t, s, "add_account", map[string]any{
		"name": "國泰卡", "kind": "credit_card", "openingDate": "2026-11-01",
		"card": map[string]any{"statementDay": 5, "dueDay": 20, "autopayFrom": "郵局", "creditLimit": 100000, "lastFour": "2700"},
	}, &added)
	if c := added.Account.Card; c == nil || c.StatementDay != 5 || c.AutopayAccountId == nil || *c.CreditLimit != 100000 {
		t.Fatalf("card = %+v", added.Account)
	}
	if text, isErr := callText(t, s, "add_account", map[string]any{"name": "x", "kind": "piggy"}); !isErr || !strings.Contains(text, "kind") {
		t.Fatalf("a wrong kind: %q", text)
	}
	call(t, s, "update_account", map[string]any{"account": "國泰卡", "name": "國泰世華卡", "card": map[string]any{"dueDay": 25}, "position": 1}, &added)
	if added.Account.Name != "國泰世華卡" || added.Account.Card.DueDay != 25 || added.Account.Card.LastFour == nil || *added.Account.Card.LastFour != "2700" || added.Account.Card.StatementDay != 5 || added.Account.SortOrder != 1 {
		t.Fatalf("updated = %+v", added.Account)
	}
	call(t, s, "update_account", map[string]any{"account": "國泰世華卡", "card": map[string]any{"lastFour": ""}}, &added)
	if added.Account.Card.LastFour != nil {
		t.Fatalf("the last four digits stayed: %+v", added.Account.Card)
	}
	if text, isErr := callText(t, s, "update_account", map[string]any{"account": "郵局", "closed": true}); !isErr || !strings.Contains(text, "zero balance") {
		t.Fatalf("closing an account with money: %q", text)
	}
	var deleted struct {
		Deleted []string `json:"deleted"`
	}
	call(t, s, "delete_accounts", map[string]any{"accounts": []string{"國泰世華卡"}}, &deleted)
	if len(deleted.Deleted) != 1 || deleted.Deleted[0] != "國泰世華卡" {
		t.Fatalf("deleted = %+v", deleted)
	}

	// Spending in two months, then the months side by side.
	call(t, s, "add_transactions", map[string]any{"transactions": []map[string]any{
		{"account": "台新", "date": "2026-11-03", "amount": -300, "payee": "全聯", "category": "飲食"},
		{"account": "台新", "date": "2026-12-03", "amount": -500, "payee": "全聯", "category": "飲食"},
		{"account": "台新", "date": "2026-12-04", "amount": -120, "payee": "全聯", "category": "飲食"},
	}}, &struct{}{})
	var months struct {
		Months []string      `json:"months"`
		Totals []monthTotals `json:"totals"`
		Spent  []seriesOut   `json:"expenses"`
	}
	call(t, s, "get_months", map[string]any{"from": "2026-11", "to": "2026-12"}, &months)
	if len(months.Months) != 2 || months.Totals[0].Spending != 300 || months.Totals[1].Spending != 620 {
		t.Fatalf("months = %+v", months)
	}
	if len(months.Spent) != 1 || months.Spent[0].Path != "飲食" || months.Spent[0].Total != -920 || months.Spent[0].Average != -460 {
		t.Fatalf("expenses = %+v", months.Spent)
	}
	if text, isErr := callText(t, s, "get_months", map[string]any{"from": "2024-01", "to": "2026-11"}); !isErr || !strings.Contains(text, "24") {
		t.Fatalf("too many months: %q", text)
	}

	var summary map[string]any
	call(t, s, "get_summary", map[string]any{}, &summary)
	if summary["onBudget"].(float64) != 50000+12000-920 || summary["netWorth"].(float64) != 50000+12000-920-600000 {
		t.Fatalf("summary = %+v", summary)
	}

	var payees struct {
		Payees []payeeOut `json:"payees"`
	}
	call(t, s, "list_payees", map[string]any{"query": "全"}, &payees)
	if len(payees.Payees) != 1 || payees.Payees[0].Transactions != 3 || payees.Payees[0].LastCategory != "飲食" {
		t.Fatalf("payees = %+v", payees)
	}

	// Payees: one renamed, another merged into it.
	call(t, s, "add_transactions", map[string]any{"transactions": []map[string]any{
		{"account": "台新", "date": "2026-11-05", "amount": -80, "payee": "全聯福利中心", "category": "飲食"},
	}}, &struct{}{})
	var savedPayees api.PayeeBatchSaved
	call(t, s, "save_payees", map[string]any{"changes": []map[string]any{
		{"payee": "全聯福利中心", "mergeInto": "全聯"}, {"payee": "全聯", "name": "全聯社", "kind": "business"},
	}}, &savedPayees)
	if savedPayees.Merged != 1 || savedPayees.Renamed != 1 {
		t.Fatalf("payees saved = %+v", savedPayees)
	}
	call(t, s, "list_payees", map[string]any{}, &payees)
	if len(payees.Payees) != 1 || payees.Payees[0].Name != "全聯社" || payees.Payees[0].Transactions != 4 || payees.Payees[0].Kind != "business" {
		t.Fatalf("payees after = %+v", payees)
	}

	// An occurrence of a schedule with an estimate, posted now, waits for review.
	tomorrow := time.Now().AddDate(0, 0, 1).Format(time.DateOnly)
	var schedule struct {
		Schedule scheduleOut `json:"schedule"`
	}
	call(t, s, "save_schedule", map[string]any{
		"rule": "FREQ=MONTHLY", "start": tomorrow,
		"account": "台新", "amount": -900, "payee": "台電", "category": "飲食", "estimate": true,
	}, &schedule)
	call(t, s, "post_occurrence", map[string]any{"id": schedule.Schedule.ID.String(), "occurrence": tomorrow}, &struct{}{})
	var review struct {
		Transactions []transactionOut `json:"transactions"`
	}
	call(t, s, "get_register", map[string]any{"needsReview": true}, &review)
	if len(review.Transactions) == 0 {
		t.Fatal("nothing waits for review")
	}
	ids := []string{}
	for _, tx := range review.Transactions {
		ids = append(ids, tx.ID.String())
	}
	var confirmed struct {
		Confirmed int `json:"confirmed"`
	}
	call(t, s, "review_transactions", map[string]any{"ids": ids}, &confirmed)
	if confirmed.Confirmed != len(ids) {
		t.Fatalf("confirmed = %+v of %d", confirmed, len(ids))
	}
	call(t, s, "get_register", map[string]any{"needsReview": true}, &review)
	if len(review.Transactions) != 0 {
		t.Fatalf("still to review: %+v", review.Transactions)
	}
}

func TestMCPCategoriesAndGoals(t *testing.T) {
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

	var c categoryOut
	call(t, s, "add_category", map[string]any{"name": "外食", "parent": "飲食", "labels": []string{"每日"}}, &c)
	if c.Path != "飲食/外食" || c.Kind != "expense" || len(c.Labels) != 1 {
		t.Fatalf("added = %+v", c)
	}
	c = categoryOut{}
	call(t, s, "add_category", map[string]any{"name": "交通", "baseAmount": 3000, "position": 1}, &c)
	if c.Path != "交通" || c.Base == nil || *c.Base != 3000 {
		t.Fatalf("added = %+v", c)
	}
	c = categoryOut{}
	call(t, s, "add_category", map[string]any{"name": "薪資", "kind": "income"}, &c)
	if c.Kind != "income" || c.Pooled {
		t.Fatalf("income = %+v", c)
	}
	c = categoryOut{}
	call(t, s, "update_category", map[string]any{"category": "飲食/外食", "name": "餐廳", "parent": "交通"}, &c)
	if c.Path != "交通/餐廳" {
		t.Fatalf("moved = %+v", c)
	}
	c = categoryOut{}
	call(t, s, "update_category", map[string]any{"category": "交通", "baseAmount": 0, "archived": true}, &c)
	if c.Base != nil || !c.Archived {
		t.Fatalf("updated = %+v", c)
	}
	if text, isErr := callText(t, s, "update_category", map[string]any{"category": "交通/餐廳", "parent": "薪資"}); !isErr || !strings.Contains(text, "kind") {
		t.Fatalf("moving under an income category: %q", text)
	}
	var deleted struct {
		Deleted []string `json:"deleted"`
	}
	call(t, s, "delete_categories", map[string]any{"categories": []string{"交通/餐廳", "薪資"}}, &deleted)
	if len(deleted.Deleted) != 2 {
		t.Fatalf("deleted = %+v", deleted)
	}
	call(t, s, "add_transactions", map[string]any{"transactions": []map[string]any{
		{"account": "台新", "amount": -100, "payee": "x", "category": "飲食"},
	}}, &struct{}{})
	if text, isErr := callText(t, s, "delete_categories", map[string]any{"categories": []string{"飲食"}}); !isErr {
		t.Fatalf("deleting a used category: %q", text)
	}

	// Goals: two, the second put first, then changed and deleted.
	var goal struct {
		Goal api.Goal `json:"goal"`
	}
	call(t, s, "save_goal", map[string]any{"name": "新手機", "category": "飲食", "kind": "target", "targetAmount": 30000}, &goal)
	if goal.Goal.Name != "新手機" || *goal.Goal.TargetAmount != 30000 || goal.Goal.CategoryId != f.food.Id {
		t.Fatalf("goal = %+v", goal)
	}
	call(t, s, "save_goal", map[string]any{"name": "旅行", "category": "車貸本金", "kind": "targetByDate", "targetAmount": 50000, "targetDate": "2027-06-30", "priority": 1}, &goal)
	if goal.Goal.SortOrder != 1 {
		t.Fatalf("first goal = %+v", goal.Goal)
	}
	var list api.GoalList
	decode(t, admin.do(http.MethodGet, budgetPath(f.budget, "/goals"), nil), &list)
	if len(list.Goals) != 2 || list.Goals[0].Name != "旅行" || list.Goals[1].SortOrder != 2 {
		t.Fatalf("goals = %+v", list.Goals)
	}
	call(t, s, "save_goal", map[string]any{"goal": "新手機", "monthlyAmount": 2000, "achieved": true}, &goal)
	if *goal.Goal.MonthlyAmount != 2000 || !goal.Goal.Achieved || *goal.Goal.TargetAmount != 30000 {
		t.Fatalf("changed = %+v", goal.Goal)
	}
	call(t, s, "delete_goals", map[string]any{"goals": []string{"新手機", "旅行"}}, &deleted)
	if len(deleted.Deleted) != 2 {
		t.Fatalf("deleted goals = %+v", deleted)
	}
}

func TestMCPCardsAndLoans(t *testing.T) {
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

	// A card whose statement closed on the 15th, with a charge in it.
	call(t, s, "add_account", map[string]any{
		"name": "國泰卡", "kind": "credit_card", "openingDate": "2026-11-01", "card": map[string]any{"statementDay": 15, "dueDay": 5},
	}, &struct{}{})
	var added struct {
		Transactions []transactionOut `json:"transactions"`
	}
	call(t, s, "add_transactions", map[string]any{"transactions": []map[string]any{
		{"account": "國泰卡", "date": "2026-11-10", "amount": -1000, "payee": "家樂福", "category": "飲食"},
	}}, &added)
	charge := added.Transactions[0].ID.String()
	// The first statement opened on the clock's day closes on 12/15.
	hs.ledger.SetClock(func() time.Time { return time.Date(2026, 12, 16, 0, 0, 0, 0, time.UTC) })
	defer hs.ledger.SetClock(func() time.Time { return testToday })
	if _, err := hs.ledger.CloseStatements(context.Background()); err != nil {
		t.Fatal(err)
	}
	var moved struct {
		Moved int `json:"moved"`
	}
	call(t, s, "defer_card_charges", map[string]any{"account": "國泰卡", "ids": []string{charge}}, &moved)
	if moved.Moved != 1 {
		t.Fatalf("deferred = %+v", moved)
	}
	call(t, s, "defer_card_charges", map[string]any{"account": "國泰卡", "ids": []string{charge}, "billed": true}, &moved)
	if moved.Moved != 1 {
		t.Fatalf("billed again = %+v", moved)
	}
	if text, isErr := callText(t, s, "defer_card_charges", map[string]any{"account": "台新", "ids": []string{charge}}); !isErr || !strings.Contains(text, "not a credit card") {
		t.Fatalf("deferring on a bank account: %q", text)
	}
	var due struct {
		Statement api.Statement `json:"statement"`
	}
	call(t, s, "set_statement_due", map[string]any{"account": "國泰卡", "amount": 1100}, &due)
	if due.Statement.AmountDue != 1100 || !due.Statement.Adjusted || due.Statement.ComputedDue != 1000 {
		t.Fatalf("statement = %+v", due.Statement)
	}
	call(t, s, "set_statement_due", map[string]any{"account": "國泰卡"}, &due)
	if due.Statement.AmountDue != 1000 || due.Statement.Adjusted {
		t.Fatalf("statement back = %+v", due.Statement)
	}

	// A loan, previewed, set, changed, aligned and removed.
	terms := map[string]any{
		"principal": 600000, "termMonths": 60, "startDate": "2026-01-10", "firstPaymentDate": "2026-02-10",
		"rates": []map[string]any{{"rate": 2.5}},
	}
	var preview struct {
		Preview api.LoanPreview `json:"preview"`
	}
	call(t, s, "preview_loan", terms, &preview)
	if len(preview.Preview.Periods) != 60 || preview.Preview.Payment <= 10000 || preview.Preview.TotalInterest <= 0 {
		t.Fatalf("preview = %+v", preview.Preview.Payment)
	}
	setArgs := map[string]any{"account": "車貸", "payFrom": "台新", "principalCategory": "車貸本金", "interestCategory": "車貸本金"}
	for k, v := range terms {
		setArgs[k] = v
	}
	var loan struct {
		Loan api.LoanDetails `json:"loan"`
	}
	call(t, s, "set_loan", setArgs, &loan)
	if loan.Loan.Terms.TermMonths != 60 || loan.Loan.ScheduleId == nil || *loan.Loan.Terms.PayFromAccountId != f.bank.Id {
		t.Fatalf("loan = %+v", loan.Loan.Terms)
	}
	call(t, s, "set_loan", map[string]any{"account": "車貸", "termMonths": 72}, &loan)
	if loan.Loan.Terms.TermMonths != 72 || loan.Loan.Terms.Principal != 600000 || len(loan.Loan.Terms.Rates) != 1 {
		t.Fatalf("changed loan = %+v", loan.Loan.Terms)
	}
	if text, isErr := callText(t, s, "set_loan", map[string]any{"account": "台新", "termMonths": 72}); !isErr || !strings.Contains(text, "not a loan") {
		t.Fatalf("a bank account's terms: %q", text)
	}
	var aligned struct {
		Adjustment int64 `json:"adjustment"`
	}
	owed := -balanceOf(t, admin, f.budget, f.loan.Id)
	call(t, s, "align_loan", map[string]any{"account": "車貸", "principalLeft": owed - 1000}, &aligned)
	if aligned.Adjustment != 1000 || balanceOf(t, admin, f.budget, f.loan.Id) != -(owed-1000) {
		t.Fatalf("aligned = %+v, balance %d", aligned, balanceOf(t, admin, f.budget, f.loan.Id))
	}
	call(t, s, "remove_loan", map[string]any{"account": "車貸"}, &struct{}{})
	if rec := admin.do(http.MethodGet, budgetPath(f.budget, "/accounts/"+f.loan.Id.String()+"/loan"), nil); rec.Code != http.StatusNotFound {
		t.Fatalf("the loan after removing: %d", rec.Code)
	}
}

func TestMCPSplittingAndMore(t *testing.T) {
	hs := newHarness(t)
	srv := newTestServer(t, hs)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	f := newLedgerFixture(t, admin)
	friend := createFriend(t, admin, "阿明")
	_, token := newToken(t, admin, "Claude", true)
	s, err := connect(t, srv, token)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()

	var shared struct {
		ID string `json:"id"`
	}
	call(t, s, "add_shared_expense", map[string]any{
		"friend": "阿明", "date": "2026-12-01", "total": 600, "payee": "鼎泰豐", "account": "台新", "category": "飲食",
	}, &shared)
	if b := friendBalance(t, admin, friend.Id); b != 300 {
		t.Fatalf("balance = %d", b)
	}
	// 阿明 pays back.
	var settled struct {
		ID string `json:"id"`
	}
	if text, isErr := callText(t, s, "settle_up", map[string]any{"friend": "阿明", "amount": 300, "paidBy": "阿明"}); !isErr || !strings.Contains(text, "account") {
		t.Fatalf("a settlement without the account: %q", text)
	}
	call(t, s, "settle_up", map[string]any{"friend": "阿明", "amount": 300, "paidBy": "阿明", "account": "台新", "settles": shared.ID}, &settled)
	if b := friendBalance(t, admin, friend.Id); b != 0 {
		t.Fatalf("balance after settling = %d", b)
	}
	got := friendExpenses(t, admin, friend)
	if len(got.Expenses) != 2 {
		t.Fatalf("expenses = %+v", got.Expenses)
	}
	// The dinner was 800.
	call(t, s, "update_shared_expense", map[string]any{"friend": "阿明", "id": shared.ID, "total": 800, "description": "晚餐"}, &struct{}{})
	if b := friendBalance(t, admin, friend.Id); b != 100 {
		t.Fatalf("balance after the change = %d", b)
	}
	if bal := balanceOf(t, admin, f.budget, f.bank.Id); bal != 50000-800+300 {
		t.Fatalf("bank = %d", bal)
	}
	// Exact shares need the new shares.
	call(t, s, "update_shared_expense", map[string]any{"friend": "阿明", "id": shared.ID, "shares": []map[string]any{{"name": "me", "amount": 200}, {"name": "阿明", "amount": 600}}}, &struct{}{})
	if b := friendBalance(t, admin, friend.Id); b != 600-300 {
		t.Fatalf("balance after exact shares = %d", b)
	}
	if text, isErr := callText(t, s, "update_shared_expense", map[string]any{"friend": "阿明", "id": shared.ID, "total": 900}); !isErr || !strings.Contains(text, "shares") {
		t.Fatalf("a new total of exact shares: %q", text)
	}
	var deleted struct {
		Deleted int `json:"deleted"`
	}
	call(t, s, "delete_shared_expenses", map[string]any{"friend": "阿明", "ids": []string{settled.ID}}, &deleted)
	if deleted.Deleted != 1 || friendBalance(t, admin, friend.Id) != 600 {
		t.Fatalf("after deleting the settlement: %+v %d", deleted, friendBalance(t, admin, friend.Id))
	}

	// People and groups.
	call(t, s, "add_friend", map[string]any{"name": "小華"}, &struct{}{})
	call(t, s, "rename_friend", map[string]any{"friend": "小華", "name": "小花"}, &struct{}{})
	var saved struct {
		ID        string   `json:"id"`
		NewPeople []string `json:"newPeople"`
	}
	call(t, s, "save_group", map[string]any{"name": "墾丁", "members": []string{"阿明", "小花", "阿傑"}}, &saved)
	if len(saved.NewPeople) != 1 || saved.NewPeople[0] != "阿傑" {
		t.Fatalf("group = %+v", saved)
	}
	var groups []api.Group
	decode(t, admin.do(http.MethodGet, "/api/groups", nil), &groups)
	if len(groups) != 1 || groups[0].Name != "墾丁" || len(groups[0].Members) != 4 {
		t.Fatalf("groups = %+v", groups)
	}
	call(t, s, "save_group", map[string]any{"group": "墾丁", "name": "墾丁四天", "members": []string{"阿明", "阿傑"}}, &saved)
	decode(t, admin.do(http.MethodGet, "/api/groups", nil), &groups)
	if groups[0].Name != "墾丁四天" || len(groups[0].Members) != 3 {
		t.Fatalf("changed group = %+v", groups[0])
	}
	call(t, s, "delete_group", map[string]any{"group": "墾丁四天"}, &struct{}{})
	call(t, s, "remove_friend", map[string]any{"friend": "小花"}, &struct{}{})
	if text, isErr := callText(t, s, "remove_friend", map[string]any{"friend": "阿明"}); !isErr || !strings.Contains(text, "shared expenses") {
		t.Fatalf("removing a friend with expenses: %q", text)
	}
	var friends []api.Friend
	decode(t, admin.do(http.MethodGet, "/api/friends", nil), &friends)
	if len(friends) != 1 || friends[0].DisplayName != "阿明" {
		t.Fatalf("friends = %+v", friends)
	}
	var invitations struct {
		Requests []api.FriendRequest `json:"friendRequests"`
		Invites  []api.GroupInvite   `json:"groupInvites"`
	}
	call(t, s, "list_invitations", map[string]any{}, &invitations)
	if len(invitations.Requests) != 0 || len(invitations.Invites) != 0 {
		t.Fatalf("invitations = %+v", invitations)
	}
	if text, isErr := callText(t, s, "answer_invitation", map[string]any{"group": "x", "accept": true}); !isErr || !strings.Contains(text, "list_invitations") {
		t.Fatalf("answering no invite: %q", text)
	}

	// Budgets, notifications, preferences, days off, e-invoices.
	var budget api.Budget
	call(t, s, "create_budget", map[string]any{"name": "旅費", "starterCategories": false}, &budget)
	if budget.Name != "旅費" || budget.Currency != "TWD" {
		t.Fatalf("budget = %+v", budget)
	}
	call(t, s, "rename_budget", map[string]any{"budgetId": budget.Id.String(), "name": "旅行基金"}, &budget)
	if budget.Name != "旅行基金" {
		t.Fatalf("renamed = %+v", budget)
	}
	var notes api.Notifications
	call(t, s, "list_notifications", map[string]any{"unreadOnly": true}, &notes)
	call(t, s, "mark_notifications_read", map[string]any{}, &struct{}{})
	var prefs map[string]any
	call(t, s, "save_preferences", map[string]any{"amountGrouping": 4}, &prefs)
	if prefs["amountGrouping"].(float64) != 4 {
		t.Fatalf("preferences = %+v", prefs)
	}
	call(t, s, "get_preferences", map[string]any{}, &prefs)
	if prefs["amountGrouping"].(float64) != 4 {
		t.Fatalf("preferences read = %+v", prefs)
	}
	var calendar api.HolidayCalendar
	call(t, s, "list_holidays", map[string]any{"from": 2026}, &calendar)
	var source api.InvoiceSource
	call(t, s, "get_invoice_source", map[string]any{}, &source)
	if source.Status != "none" {
		t.Fatalf("invoice source = %+v", source)
	}
	if text, isErr := callText(t, s, "sync_invoices", map[string]any{}); !isErr {
		t.Fatalf("fetching without a key: %q", text)
	}
}
