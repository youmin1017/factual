package server

import (
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"

	"factual/apps/api/internal/api"
)

// A repayment on one expense through the connector, as the page's 已還
// (ADR-158): to whoever paid it, all still owed unless an amount is
// given, into the account the caller paid from; list_shared_expenses says
// what is still owed on each expense.
func TestMCPRepaidOnExpense(t *testing.T) {
	hs := newHarness(t)
	srv := newTestServer(t, hs)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	f := newLedgerFixture(t, admin)
	ming := createFriend(t, admin, "阿明")
	_, token := newToken(t, admin, "Claude", true)
	s, err := connect(t, srv, token)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()

	type listed struct {
		Expenses []api.SharedExpense `json:"expenses"`
		Owing    []struct {
			Expense string `json:"expense"`
			Member  string `json:"member"`
			Owed    int64  `json:"owed"`
			Repaid  int64  `json:"repaid"`
			Left    int64  `json:"left"`
		} `json:"owing"`
	}
	var dinner struct {
		ID string `json:"id"`
	}
	call(t, s, "add_shared_expense", map[string]any{
		"friend": "阿明", "date": "2026-12-01", "total": 600, "payee": "鼎泰豐", "account": "台新", "category": "飲食",
	}, &dinner)
	var got listed
	call(t, s, "list_shared_expenses", map[string]any{"friend": "阿明"}, &got)
	if len(got.Owing) != 1 || got.Owing[0].Member != "阿明" || got.Owing[0].Expense != dinner.ID || got.Owing[0].Left != 300 {
		t.Fatalf("owing = %+v", got.Owing)
	}
	// The one who paid it does not pay it back.
	if text, isErr := callText(t, s, "settle_up", map[string]any{"friend": "阿明", "settles": dinner.ID}); !isErr || !strings.Contains(text, "paid all") {
		t.Fatalf("the payer paying back: %q", text)
	}
	// 阿明 pays back 100, then the rest; no account named, it goes into 台新.
	var settled struct {
		ID     string `json:"id"`
		Amount int64  `json:"amount"`
	}
	call(t, s, "settle_up", map[string]any{"friend": "阿明", "paidBy": "阿明", "amount": 100, "settles": dinner.ID}, &settled)
	call(t, s, "settle_up", map[string]any{"friend": "阿明", "paidBy": "阿明", "settles": dinner.ID}, &settled)
	if settled.Amount != 200 || friendBalance(t, admin, ming.Id) != 0 {
		t.Fatalf("settled = %+v, balance %d", settled, friendBalance(t, admin, ming.Id))
	}
	if bal := balanceOf(t, admin, f.budget, f.bank.Id); bal != 50000-600+300 {
		t.Fatalf("bank = %d", bal)
	}
	call(t, s, "list_shared_expenses", map[string]any{"friend": "阿明"}, &got)
	if len(got.Owing) != 1 || got.Owing[0].Repaid != 300 || got.Owing[0].Left != 0 {
		t.Fatalf("owing after paying back = %+v", got.Owing)
	}
	repayment := expenseOf(t, got.Expenses, uuid.MustParse(settled.ID))
	if repayment.Description != "還款：鼎泰豐" || repayment.Settles == nil || repayment.Settles.String() != dinner.ID {
		t.Fatalf("repayment = %+v", repayment)
	}
	if text, isErr := callText(t, s, "settle_up", map[string]any{"friend": "阿明", "paidBy": "阿明", "settles": dinner.ID}); !isErr || !strings.Contains(text, "owes nothing") {
		t.Fatalf("paying back again: %q", text)
	}

	// In a group it goes to who paid; between two others no account is needed.
	call(t, s, "save_group", map[string]any{"name": "墾丁", "members": []string{"阿明", "阿傑"}}, &struct{}{})
	var trip struct {
		ID string `json:"id"`
	}
	call(t, s, "add_shared_expense", map[string]any{
		"group": "墾丁", "date": "2026-12-02", "total": 900, "description": "民宿", "paidBy": "阿明", "category": "飲食",
	}, &trip)
	if text, isErr := callText(t, s, "settle_up", map[string]any{"group": "墾丁", "paidBy": "阿傑", "to": "me", "settles": trip.ID}); !isErr || !strings.Contains(text, "阿明") {
		t.Fatalf("paying back the wrong one: %q", text)
	}
	call(t, s, "settle_up", map[string]any{"group": "墾丁", "paidBy": "阿傑", "settles": trip.ID}, &settled)
	if settled.Amount != 300 {
		t.Fatalf("阿傑 paid back %d", settled.Amount)
	}
	call(t, s, "list_shared_expenses", map[string]any{"group": "墾丁"}, &got)
	left := map[string]int64{}
	for _, o := range got.Owing {
		left[o.Member] = o.Left
	}
	if len(left) != 2 || left["阿傑"] != 0 || left["admin"] != 300 {
		t.Fatalf("group owing = %+v", got.Owing)
	}
}

// A friend's and a group's 可修改 and 帳本 through the connector.
func TestMCPSplitSettings(t *testing.T) {
	hs := newHarness(t)
	srv := newTestServer(t, hs)
	hs.addUser("ming", "ming-password")
	admin := hs.browser().mustLogin(adminName, adminPassword)
	ming := hs.browser().mustLogin("ming", "ming-password")
	me, _ := admin.me()
	mingUser, _ := ming.me()
	newLedgerFixture(t, admin)
	other := createBudget(t, admin, "旅費", false)
	saveSplitting(admin, api.SplittingBatch{Requests: []api.FriendRequestInput{{Id: uuid.New(), Username: "ming"}}})
	if code, probs := saveSplitting(ming, api.SplittingBatch{AcceptRequests: []uuid.UUID{me.Id}}); code != http.StatusOK {
		t.Fatalf("accept = %d %+v", code, probs)
	}
	createFriend(t, admin, "小華")
	_, token := newToken(t, admin, "Claude", true)
	s, err := connect(t, srv, token)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()

	name := listFriends(t, admin)[mingUser.Id].DisplayName
	call(t, s, "set_split_settings", map[string]any{"friend": name, "allowEdits": true, "budget": "旅費"}, &struct{}{})
	if fr := listFriends(t, admin)[mingUser.Id]; !fr.IAllow || fr.BudgetId == nil || *fr.BudgetId != other.Id {
		t.Fatalf("friend = %+v", fr)
	}
	if text, isErr := callText(t, s, "set_split_settings", map[string]any{"friend": "小華", "allowEdits": true}); !isErr || !strings.Contains(text, "account") {
		t.Fatalf("a placeholder let edit: %q", text)
	}
	if text, isErr := callText(t, s, "set_split_settings", map[string]any{"friend": name, "editPolicy": "members"}); !isErr || !strings.Contains(text, "allowEdits") {
		t.Fatalf("a friend's policy: %q", text)
	}
	if text, isErr := callText(t, s, "set_split_settings", map[string]any{"friend": name}); !isErr {
		t.Fatalf("nothing to set: %q", text)
	}

	call(t, s, "save_group", map[string]any{"name": "墾丁", "members": []string{"小華"}}, &struct{}{})
	if text, isErr := callText(t, s, "set_split_settings", map[string]any{"group": "墾丁", "editPolicy": "everyone"}); !isErr || !strings.Contains(text, "recorder") {
		t.Fatalf("an unknown policy: %q", text)
	}
	call(t, s, "set_split_settings", map[string]any{"group": "墾丁", "editPolicy": "members"}, &struct{}{})
	var groups []api.Group
	decode(t, admin.do(http.MethodGet, "/api/groups", nil), &groups)
	if len(groups) != 1 || groups[0].EditPolicy != api.Members {
		t.Fatalf("groups = %+v", groups)
	}
}
