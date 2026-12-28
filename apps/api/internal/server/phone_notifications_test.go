package server

import (
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"factual/apps/api/internal/api"
)

// Integration tests of phone notifications: the token that only sends them
// (ADR-241), and recording transactions from them (ADR-242).

func newPhoneToken(t *testing.T, b *browser, name string) (uuid.UUID, string) {
	t.Helper()
	id, purpose := uuid.New(), api.Phone
	// Asked to write, a phone's token still does not.
	rec := saveTokens(b, api.AccessTokenBatch{Upserts: []api.AccessTokenInput{{Id: id, Name: name, Write: true, Purpose: &purpose}}})
	wantStatus(t, rec, http.StatusOK)
	var saved api.AccessTokensSaved
	decode(t, rec, &saved)
	if len(saved.Created) != 1 || saved.Tokens[0].Purpose != api.Phone || saved.Tokens[0].Write {
		t.Fatalf("saved = %+v", saved)
	}
	return id, saved.Created[0].Token
}

// send posts a notification as MacroDroid does.
func send(hs *harness, token, contentType, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodPost, "/api/phone-notifications", strings.NewReader(body))
	req.Header.Set("Content-Type", contentType)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	hs.h.ServeHTTP(rec, req)
	return rec
}

func sent(t *testing.T, hs *harness, token, body string) api.PhoneNotificationReceipt {
	t.Helper()
	rec := send(hs, token, "text/plain", body)
	wantStatus(t, rec, http.StatusOK)
	var out api.PhoneNotificationReceipt
	decode(t, rec, &out)
	return out
}

func phoneNotifications(t *testing.T, b *browser, query string) api.PhoneNotifications {
	t.Helper()
	rec := b.do(http.MethodGet, "/api/phone-notifications"+query, nil)
	wantStatus(t, rec, http.StatusOK)
	var out api.PhoneNotifications
	decode(t, rec, &out)
	return out
}

func TestPhoneTokenOnlySendsNotifications(t *testing.T) {
	hs := newHarness(t)
	srv := newTestServer(t, hs)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	id, phone := newPhoneToken(t, admin, "手機")
	_, connector := newToken(t, admin, "Claude", true)

	const body = "玉山銀行\n消費通知\n消費 NT$350"
	sent(t, hs, phone, body)

	// The connector's token does not send, nor does no token, or a session.
	for _, token := range []string{"", "fct_nope", connector} {
		wantError(t, send(hs, token, "text/plain", body), http.StatusUnauthorized, "token_required")
	}
	wantError(t, admin.do(http.MethodPost, "/api/phone-notifications", api.PhoneNotificationInput{Text: ptr("x")}), http.StatusUnauthorized, "token_required")

	// The phone's token opens neither the connector nor the API, not even
	// what it sent.
	if s, err := connect(t, srv, phone); err == nil {
		_ = s.Close()
		t.Fatal("the phone's token connected to /api/mcp")
	}
	for _, path := range []string{"/api/budgets", "/api/me", "/api/phone-notifications"} {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.Header.Set("Authorization", "Bearer "+phone)
		rec := httptest.NewRecorder()
		hs.h.ServeHTTP(rec, req)
		wantError(t, rec, http.StatusUnauthorized, "unauthorized")
	}

	// What it is for stays as it was made; renaming keeps it, and it cannot
	// be allowed to write.
	connectorPurpose := api.Connector
	rec := saveTokens(admin, api.AccessTokenBatch{Upserts: []api.AccessTokenInput{{Id: id, Name: "手機", Purpose: &connectorPurpose}}})
	wantStatus(t, rec, http.StatusUnprocessableEntity)
	if !strings.Contains(rec.Body.String(), "token_purpose_fixed") {
		t.Fatalf("changing the purpose: %s", rec.Body)
	}
	rec = saveTokens(admin, api.AccessTokenBatch{Upserts: []api.AccessTokenInput{{Id: id, Name: "Pixel", Write: true}}})
	wantStatus(t, rec, http.StatusOK)
	var saved api.AccessTokensSaved
	decode(t, rec, &saved)
	i := slices.IndexFunc(saved.Tokens, func(a api.AccessToken) bool { return a.Id == id })
	if got := saved.Tokens[i]; got.Name != "Pixel" || got.Purpose != api.Phone || got.Write || got.LastUsedAt == nil {
		t.Fatalf("renamed = %+v", got)
	}

	// Revoked, it stops.
	wantStatus(t, saveTokens(admin, api.AccessTokenBatch{Deletes: []uuid.UUID{id}}), http.StatusOK)
	wantError(t, send(hs, phone, "text/plain", body), http.StatusUnauthorized, "token_required")
}

func TestSendingPhoneNotifications(t *testing.T) {
	hs := newHarness(t)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	_, phone := newPhoneToken(t, admin, "手機")
	now := testToday
	hs.ledger.SetClock(func() time.Time { return now })

	// Quotes, line breaks and what PostgreSQL cannot store do no harm.
	first := sent(t, hs, phone, "玉山銀行\n消費通知\n\"全聯\"\n消費 NT$350\x00 \xff")
	list := phoneNotifications(t, admin, "")
	if list.Waiting != 1 || len(list.Items) != 1 {
		t.Fatalf("list = %+v", list)
	}
	if n := list.Items[0]; n.Id != first.Id || n.App != "玉山銀行" || n.Title != "消費通知" || n.Text != "\"全聯\"\n消費 NT$350 �" ||
		n.Status != api.PhoneNotificationStatusWaiting || n.Times != 1 || n.TransactionId != nil {
		t.Fatalf("notification = %+v", n)
	}

	// JSON from a sender that escapes; nothing to keep is refused.
	wantStatus(t, send(hs, phone, "application/json; charset=utf-8", `{"app":"LINE Pay","text":"付款 80 元"}`), http.StatusOK)
	// An iPhone's keyboard writes a field's first letter large, and its
	// Shortcuts may have no title to send: the same notification again.
	wantStatus(t, send(hs, phone, "application/json", `{"App":"LINE Pay","Title":"","Text ":"付款 80 元"}`), http.StatusOK)
	if list = phoneNotifications(t, admin, "?contains=LINE"); len(list.Items) != 1 || list.Items[0].Times != 2 {
		t.Fatalf("from an iPhone = %+v", list.Items)
	}
	wantError(t, send(hs, phone, "text/plain", "玉山銀行\n \n"), http.StatusBadRequest, "notification_empty")
	wantStatus(t, send(hs, phone, "application/json", `{"text":"壞`), http.StatusBadRequest)
	wantStatus(t, send(hs, phone, "text/plain", strings.Repeat("x", maxTokenBody+1)), http.StatusBadRequest)

	// The same again within two minutes is a repeat, also at the same
	// moment; later it is another one.
	var wg sync.WaitGroup
	for range 4 {
		wg.Go(func() { send(hs, phone, "text/plain", "悠遊付\n付款\n35 元") })
	}
	wg.Wait()
	list = phoneNotifications(t, admin, "?contains=悠遊付")
	if len(list.Items) != 1 || list.Items[0].Times != 4 {
		t.Fatalf("repeated = %+v", list.Items)
	}
	now = now.Add(3 * time.Minute)
	if again := sent(t, hs, phone, "悠遊付\n付款\n35 元"); again.Id == list.Items[0].Id || again.Times != 1 {
		t.Fatalf("three minutes later = %+v", again)
	}

	// Pages, newest first.
	list = phoneNotifications(t, admin, "?limit=1")
	if len(list.Items) != 1 || list.Waiting != 4 || !list.Items[0].ReceivedAt.Equal(now) {
		t.Fatalf("page = %+v", list)
	}
	before := list.Items[0].ReceivedAt.UTC().Format(time.RFC3339Nano)
	if list = phoneNotifications(t, admin, "?before="+before); len(list.Items) != 3 {
		t.Fatalf("next page = %+v", list)
	}

	// After 90 days they are gone.
	now = now.Add(91 * 24 * time.Hour)
	sent(t, hs, phone, "玉山銀行\n消費通知\n新的")
	if list = phoneNotifications(t, admin, "?show=all"); len(list.Items) != 1 {
		t.Fatalf("after 91 days = %+v", list)
	}

	// They are the user's alone.
	hs.addUser("bob", "correct horse battery")
	bob := hs.browser().mustLogin("bob", "correct horse battery")
	if theirs := phoneNotifications(t, bob, "?show=all"); len(theirs.Items) != 0 || theirs.Waiting != 0 {
		t.Fatalf("bob sees %+v", theirs)
	}
	rec := bob.do(http.MethodPost, "/api/phone-notifications/batch", api.PhoneNotificationBatch{Dismiss: []uuid.UUID{list.Items[0].Id}, Restore: []uuid.UUID{}})
	wantStatus(t, rec, http.StatusUnprocessableEntity)
}

func TestMCPRecordsPhoneNotifications(t *testing.T) {
	hs := newHarness(t)
	srv := newTestServer(t, hs)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	f := newLedgerFixture(t, admin)
	hs.addUser("gone", "correct horse battery")
	_, phone := newPhoneToken(t, admin, "手機")
	now := testToday
	hs.ledger.SetClock(func() time.Time { now = now.Add(time.Second); return now })

	_, readToken := newToken(t, admin, "唯讀", false)
	rs, err := connect(t, srv, readToken)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rs.Close() }()
	if names := toolNames(t, rs); !slices.Contains(names, "list_phone_notifications") || slices.Contains(names, "dismiss_phone_notifications") {
		t.Fatalf("a read-only token lists %v", names)
	}
	_, token := newToken(t, admin, "Claude", true)
	s, err := connect(t, srv, token)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()

	bank := sent(t, hs, phone, "台新銀行\n消費通知\n全聯 NT$350").Id.String()
	wallet := sent(t, hs, phone, "Google 錢包\n全聯\nNT$350").Id.String()
	ad := sent(t, hs, phone, "台新銀行\n優惠\n刷卡抽獎").Id.String()

	type listing struct {
		Waiting       int                    `json:"waiting"`
		Notifications []phoneNotificationOut `json:"notifications"`
	}
	list := func(args map[string]any) listing {
		t.Helper()
		var out listing
		call(t, s, "list_phone_notifications", args, &out)
		return out
	}
	if l := list(nil); l.Waiting != 3 || len(l.Notifications) != 3 || l.Notifications[0].ID.String() != ad || l.Notifications[0].Title != "優惠" {
		t.Fatalf("waiting = %+v", l)
	}

	// A payment two apps announced is one transaction.
	expense := map[string]any{"account": "台新", "amount": -350, "payee": "全聯", "category": "飲食", "phoneNotifications": []string{bank, wallet}}
	var added struct {
		Transactions []transactionOut `json:"transactions"`
	}
	call(t, s, "add_transactions", map[string]any{"transactions": []any{expense}}, &added)
	tx := added.Transactions[0].ID
	if l := list(map[string]any{"show": "recorded"}); l.Waiting != 1 || len(l.Notifications) != 2 || *l.Notifications[0].TransactionID != tx {
		t.Fatalf("recorded = %+v", l)
	}

	// It is not recorded twice, by a second call or within one.
	count := len(register(t, admin, f.budget, f.bank))
	if text, isErr := callText(t, s, "add_transactions", map[string]any{"transactions": []any{expense}}); !isErr || !strings.Contains(text, "notification_recorded") {
		t.Fatalf("recorded again: %q", text)
	}
	twice := map[string]any{"account": "台新", "amount": -1, "category": "飲食", "phoneNotifications": []string{ad}}
	if text, isErr := callText(t, s, "add_transactions", map[string]any{"transactions": []any{twice, twice}}); !isErr || !strings.Contains(text, "notification_recorded") {
		t.Fatalf("one on two transactions: %q", text)
	}
	unknown := map[string]any{"account": "台新", "amount": -1, "category": "飲食", "phoneNotifications": []string{uuid.NewString()}}
	if text, isErr := callText(t, s, "add_transactions", map[string]any{"transactions": []any{unknown}}); !isErr || !strings.Contains(text, "notification_not_found") {
		t.Fatalf("an unknown one: %q", text)
	}
	if n := len(register(t, admin, f.budget, f.bank)); n != count {
		t.Fatalf("refused calls saved: %d transactions, was %d", n, count)
	}

	// The register saving the transaction leaves them on it.
	wantStatus(t, save(admin, f.budget, []api.TransactionInput{
		{Id: tx, Date: day(18), Payee: "全聯", Entries: []api.EntryInput{entry(f.bank.Id, &f.food.Id, -360)}},
	}), http.StatusOK)
	if l := list(nil); l.Waiting != 1 {
		t.Fatalf("after the register's save = %+v", l)
	}

	// The page's list says what each was recorded as, while its reader is
	// in that budget.
	recorded := phoneNotifications(t, admin, "?show=recorded").Items
	if len(recorded) != 2 || recorded[0].Transaction == nil || *recorded[0].BudgetId != f.budget.Id {
		t.Fatalf("recorded = %+v", recorded)
	}
	if r := *recorded[0].Transaction; r.Payee != "全聯" || r.AccountId != f.bank.Id || r.Amount != -360 || !r.Date.Equal(day(18).Time) {
		t.Fatalf("recorded as %+v", r)
	}
	if n := phoneNotifications(t, admin, "").Items; len(n) != 1 || n[0].Transaction != nil {
		t.Fatalf("one waiting = %+v", n)
	}
	member := func(sql string) {
		t.Helper()
		if _, err := hs.pool.Exec(t.Context(), sql, f.budget.Id); err != nil {
			t.Fatal(err)
		}
	}
	member(`update budget_members set user_id = (select id from users where username = 'gone') where budget_id = $1`)
	if n := phoneNotifications(t, admin, "?show=recorded").Items; len(n) != 2 || n[0].Transaction != nil || n[0].BudgetId != nil ||
		n[0].Status != api.PhoneNotificationStatusRecorded {
		t.Fatalf("recorded in a budget the reader left = %+v", n)
	}
	member(`update budget_members set user_id = (select id from users where username = '` + adminName + `') where budget_id = $1`)

	// Dismissed and brought back; one recorded is not dismissed.
	call(t, s, "dismiss_phone_notifications", map[string]any{"ids": []string{ad}}, &struct{}{})
	if l := list(map[string]any{"show": "dismissed"}); l.Waiting != 0 || len(l.Notifications) != 1 {
		t.Fatalf("dismissed = %+v", l)
	}
	if text, isErr := callText(t, s, "dismiss_phone_notifications", map[string]any{"ids": []string{bank}}); !isErr || !strings.Contains(text, "notification_recorded") {
		t.Fatalf("dismissing a recorded one: %q", text)
	}
	call(t, s, "dismiss_phone_notifications", map[string]any{"ids": []string{ad, wallet}, "restore": true}, &struct{}{})
	if l := list(nil); l.Waiting != 2 {
		t.Fatalf("restored = %+v", l)
	}

	// One about a transaction already there is linked to it.
	call(t, s, "update_transaction", map[string]any{"id": tx.String(), "phoneNotifications": []string{wallet}}, &struct{}{})
	if l := list(nil); l.Waiting != 1 {
		t.Fatalf("linked = %+v", l)
	}

	// Deleting the transaction lets them wait again.
	call(t, s, "delete_transactions", map[string]any{"ids": []string{tx.String()}}, &struct{}{})
	if l := list(nil); l.Waiting != 3 {
		t.Fatalf("after deleting = %+v", l)
	}
}

// A payment a schedule was going to post is recorded as its occurrence, so
// the schedule does not post it again (ADR-246).
func TestMCPRecordsAScheduledPayment(t *testing.T) {
	hs := newHarness(t)
	srv := newTestServer(t, hs)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	f := newLedgerFixture(t, admin)
	_, phone := newPhoneToken(t, admin, "手機")
	_, token := newToken(t, admin, "Claude", true)
	s, err := connect(t, srv, token)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()

	soon := testToday.AddDate(0, 0, 3)
	var saved struct {
		Schedule scheduleOut `json:"schedule"`
	}
	call(t, s, "save_schedule", map[string]any{
		"rule": "FREQ=MONTHLY", "start": soon.Format(time.DateOnly),
		"account": "台新", "amount": -65, "payee": "導航王", "category": "飲食", "estimate": true,
	}, &saved)
	upcoming := func() []occurrenceOut {
		t.Helper()
		var out struct {
			Upcoming []occurrenceOut `json:"upcoming"`
		}
		call(t, s, "list_upcoming", map[string]any{"until": testToday.AddDate(0, 0, 20).Format(time.DateOnly)}, &out)
		return out.Upcoming
	}
	next := upcoming()
	if len(next) != 1 || next[0].Occurrence != soon.Format(time.DateOnly) || next[0].Schedule != saved.Schedule.ID {
		t.Fatalf("upcoming = %+v", next)
	}

	// Charged two days early, for another amount than estimated.
	n := sent(t, hs, phone, "永豐銀行\n\n末四碼2700 金額60元 GOOGLE *KINGWAYTEK").Id.String()
	charge := map[string]any{
		"account": "台新", "date": testToday.AddDate(0, 0, 1).Format(time.DateOnly), "amount": -60, "payee": "導航王", "category": "飲食",
		"phoneNotifications": []string{n}, "scheduleId": next[0].Schedule.String(),
	}
	if text, isErr := callText(t, s, "add_transactions", map[string]any{"transactions": []any{charge}}); !isErr || !strings.Contains(text, "occurrence") {
		t.Fatalf("a schedule without its occurrence: %q", text)
	}
	charge["occurrence"] = next[0].Occurrence
	var added struct {
		Transactions []transactionOut `json:"transactions"`
	}
	call(t, s, "add_transactions", map[string]any{"transactions": []any{charge}}, &struct{}{})
	call(t, s, "get_register", map[string]any{"account": "台新"}, &added)
	tx := added.Transactions[0]
	if tx.ScheduleID == nil || *tx.ScheduleID != saved.Schedule.ID || tx.NeedsReview || tx.Entries[0].Amount != -60 {
		t.Fatalf("recorded = %+v", tx)
	}
	if left := upcoming(); len(left) != 0 {
		t.Fatalf("still upcoming = %+v", left)
	}

	// Its day comes: nothing more is posted, and it is not recorded again.
	hs.ledger.SetClock(func() time.Time { return soon })
	defer hs.ledger.SetClock(func() time.Time { return testToday })
	if _, err := hs.ledger.PostAllDue(t.Context()); err != nil {
		t.Fatal(err)
	}
	if txs := register(t, admin, f.budget, f.bank); len(txs) != 2 { // and its opening balance
		t.Fatalf("register = %+v", txs)
	}
	delete(charge, "phoneNotifications")
	if text, isErr := callText(t, s, "add_transactions", map[string]any{"transactions": []any{charge}}); !isErr || !strings.Contains(text, "already_posted") {
		t.Fatalf("posted twice: %q", text)
	}
}
