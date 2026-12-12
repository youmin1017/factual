package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"factual/apps/api/internal/api"
	"factual/apps/api/internal/invos"
	"factual/apps/api/internal/invos/invostest"
)

// Integration tests of invoices from 發票存摺 (ADR-210) and the 發票 page's
// matching and batch (ADR-211, ADR-212), against a fake of its server
// with made-up invoices.

const invoiceKey = "inv_fake_key_for_tests_9876"

// testToday is 2026-11-20: the current period is 11512, the one before 11510.
func fakeInvoices(t *testing.T, hs *harness) *invostest.Server {
	t.Helper()
	fake := invostest.New(t, invoiceKey, "11512")
	hs.ledger.SetInvoiceClient(invos.New(fake.URL()))
	return fake
}

func nov(d int, clock string) string { return "2026-11-" + twoDigits(d) + " " + clock }

func twoDigits(d int) string {
	if d < 10 {
		return "0" + string(rune('0'+d))
	}
	return string(rune('0'+d/10)) + string(rune('0'+d%10))
}

func invoiceSource(t *testing.T, b *browser) api.InvoiceSource {
	t.Helper()
	rec := b.do(http.MethodGet, "/api/invoice-source", nil)
	wantStatus(t, rec, http.StatusOK)
	var out api.InvoiceSource
	decode(t, rec, &out)
	return out
}

func invoicePage(t *testing.T, b *browser, budget api.Budget, period string) api.InvoicePage {
	t.Helper()
	rec := b.do(http.MethodGet, budgetPath(budget, "/invoices?period="+period), nil)
	wantStatus(t, rec, http.StatusOK)
	var out api.InvoicePage
	decode(t, rec, &out)
	return out
}

func byNumber(t *testing.T, page api.InvoicePage) map[string]api.Invoice {
	t.Helper()
	out := map[string]api.Invoice{}
	for _, inv := range page.Invoices {
		out[inv.Number] = inv
	}
	return out
}

func notificationsOf(t *testing.T, b *browser, kind api.NotificationKind) []api.Notification {
	t.Helper()
	rec := b.do(http.MethodGet, "/api/notifications", nil)
	wantStatus(t, rec, http.StatusOK)
	var list api.Notifications
	decode(t, rec, &list)
	var out []api.Notification
	for _, n := range list.Items {
		if n.Kind == kind {
			out = append(out, n)
		}
	}
	return out
}

func dateOf(y int, m time.Month, d int) *openapi_types.Date {
	return &openapi_types.Date{Time: time.Date(y, m, d, 0, 0, 0, 0, time.UTC)}
}

func TestInvoiceSource(t *testing.T) {
	hs := newHarness(t)
	fake := fakeInvoices(t, hs)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	budget := createBudget(t, admin, "家用", false)

	fake.SetPeriod("11512",
		invostest.Invoice{Number: "AB00000001", Time: nov(18, "12:00:00"), Amount: "80", TaxID: "12345678", Seller: "大大股份有限公司", Brand: "大大超市",
			CarrierType: "3J0002", Barcode: "/AAA1111"},
		invostest.Invoice{Number: "AB00000002", Time: nov(19, "08:30:00"), Amount: "45", TaxID: "87654321", Seller: "小吃店",
			CarrierType: "3J0002", Barcode: "/AAA1111"},
		invostest.Invoice{Number: "AB00000003", Time: nov(1, "00:10:00"), Amount: "35", TaxID: "11112222", Seller: "捷運公司",
			CarrierType: "1K0001", Barcode: "easycard-1", CarrierName: "悠遊卡", Items: []invostest.Item{{Name: "單程票", Quantity: "1", Total: "35"}}},
	)
	fake.SetPeriod("11510", invostest.Invoice{Number: "AB00000009", Time: "2026-10-02 10:00:00", Amount: "100", Seller: "書店"})

	if s := invoiceSource(t, admin); s.Status != api.InvoiceSourceStatusNone || !s.CanSave || s.Invoices != 0 {
		t.Fatalf("before a key: %+v", s)
	}
	wantError(t, admin.do(http.MethodPost, "/api/invoice-source/sync", nil), http.StatusNotFound, "not_found")
	wantError(t, admin.do(http.MethodPut, "/api/invoice-source", api.InvoiceSourceInput{}), http.StatusBadRequest, "key_required")
	wantError(t, admin.do(http.MethodPut, "/api/invoice-source", api.InvoiceSourceInput{Key: strp("inv_wrong")}),
		http.StatusUnprocessableEntity, "invoice_key_refused")
	wantError(t, admin.do(http.MethodPut, "/api/invoice-source", api.InvoiceSourceInput{Key: strp("inv two words")}),
		http.StatusBadRequest, "invalid_key")

	// Saved after a try, then the last six periods fetched at once.
	rec := admin.do(http.MethodPut, "/api/invoice-source", api.InvoiceSourceInput{Key: strp(" " + invoiceKey + " "), ExpiresOn: dateOf(2026, 11, 25)})
	wantStatus(t, rec, http.StatusOK)
	var s api.InvoiceSource
	decode(t, rec, &s)
	if s.Status != api.InvoiceSourceStatusOk || s.KeyHint != "9876" || s.Invoices != 4 || s.SyncedAt == nil || s.Error != "" ||
		s.ExpiresOn == nil || s.ExpiresOn.String() != "2026-11-25" {
		t.Fatalf("after saving: %+v", s)
	}
	if n := fake.Lists.Load(); n != 6 {
		t.Fatalf("the first fetch read %d periods, want 6", n)
	}
	// The key is kept sealed, never as it is.
	var sealed string
	if err := hs.pool.QueryRow(context.Background(), `select key_sealed from invoice_sources`).Scan(&sealed); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(sealed, invoiceKey) || strings.Contains(rec.Body.String(), invoiceKey) {
		t.Fatal("the key is kept or answered in the clear")
	}

	page := invoicePage(t, admin, budget, "11512")
	if page.Period != "11512" || page.CurrentPeriod != "11512" || !page.Matchable || len(page.Invoices) != 3 || len(page.Carriers) != 2 {
		t.Fatalf("page = %+v", page)
	}
	if page.Invoices[0].Number != "AB00000002" {
		t.Errorf("newest first: %s", page.Invoices[0].Number)
	}
	metro := byNumber(t, page)["AB00000003"]
	if metro.Date.String() != "2026-11-01" || metro.Amount != 35 || len(metro.Items) != 1 || metro.Items[0].Name != "單程票" ||
		metro.CarrierId == nil || metro.Status != api.InvoiceStatusUnrecorded || metro.Guess.Payee != "捷運公司" {
		t.Errorf("metro = %+v", metro)
	}
	rec = admin.do(http.MethodGet, budgetPath(budget, "/invoices"), nil)
	wantStatus(t, rec, http.StatusOK)
	wantError(t, admin.do(http.MethodGet, budgetPath(budget, "/invoices?period=11511"), nil), http.StatusBadRequest, "invalid_period")

	// Fetching again reads the current and the previous period; an invoice
	// a period no longer lists was voided, an empty answer drops nothing.
	fake.SetPeriod("11512",
		invostest.Invoice{Number: "AB00000001", Time: nov(18, "12:00:00"), Amount: "80", TaxID: "12345678", Seller: "大大股份有限公司", Brand: "大大超市",
			CarrierType: "3J0002", Barcode: "/AAA1111", CarrierName: "改了名字"},
		invostest.Invoice{Number: "AB00000003", Time: nov(1, "00:10:00"), Amount: "35", Seller: "捷運公司", CarrierType: "1K0001", Barcode: "easycard-1"},
	)
	fake.SetPeriod("11510")
	fake.Lists.Store(0)
	rec = admin.do(http.MethodPost, "/api/invoice-source/sync", nil)
	wantStatus(t, rec, http.StatusOK)
	decode(t, rec, &s)
	if s.Invoices != 3 || fake.Lists.Load() != 2 {
		t.Fatalf("after :sync: %+v, %d calls", s, fake.Lists.Load())
	}
	page = invoicePage(t, admin, budget, "11512")
	if _, voided := byNumber(t, page)["AB00000002"]; voided || len(page.Carriers) != 2 {
		t.Fatalf("after voiding: %+v", page)
	}
	for _, c := range page.Carriers {
		if c.Type == "3J0002" && c.Name != "改了名字" {
			t.Errorf("a renamed carrier is the same carrier with its new name: %+v", page.Carriers)
		}
	}
	if len(invoicePage(t, admin, budget, "11510").Invoices) != 1 {
		t.Error("an empty period dropped its invoices")
	}

	// Within a week of its expiry the owner is told, once.
	if err := hs.ledger.RemindInvoiceKeys(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := hs.ledger.RemindInvoiceKeys(context.Background()); err != nil {
		t.Fatal(err)
	}
	if n := notificationsOf(t, admin, api.NotificationKindInvoices); len(n) != 1 || !strings.Contains(n[0].Text, "2026-11-25") {
		t.Fatalf("reminders = %+v", n)
	}

	// The job fetches only what was not fetched in the last 12 hours.
	if n, err := hs.ledger.SyncDueInvoices(context.Background()); err != nil || n != 0 {
		t.Fatalf("fresh sources fetched again: %d, %v", n, err)
	}
	if _, err := hs.pool.Exec(context.Background(), `update invoice_sources set synced_at = $1`, testToday.Add(-13*time.Hour)); err != nil {
		t.Fatal(err)
	}
	if n, err := hs.ledger.SyncDueInvoices(context.Background()); err != nil || n != 1 {
		t.Fatalf("a stale source: %d, %v", n, err)
	}

	// A key deleted in the app is refused: the source says so, once.
	fake.SetKey("inv_another")
	wantError(t, admin.do(http.MethodPost, "/api/invoice-source/sync", nil), http.StatusUnprocessableEntity, "invoice_key_refused")
	if s := invoiceSource(t, admin); s.Status != api.InvoiceSourceStatusInvalid || s.Error == "" {
		t.Fatalf("after a refusal: %+v", s)
	}
	wantError(t, admin.do(http.MethodPost, "/api/invoice-source/sync", nil), http.StatusConflict, "invoice_key_invalid")
	if _, err := hs.pool.Exec(context.Background(), `update invoice_sources set synced_at = $1`, testToday.Add(-13*time.Hour)); err != nil {
		t.Fatal(err)
	}
	if n, err := hs.ledger.SyncDueInvoices(context.Background()); err != nil || n != 0 {
		t.Fatalf("an invalid source is fetched: %d, %v", n, err)
	}
	if n := notificationsOf(t, admin, api.NotificationKindInvoices); len(n) != 2 || !strings.Contains(n[0].Text, "拒絕") {
		t.Fatalf("notifications = %+v", n)
	}

	// A new key works again; only the expiry can be changed without one.
	fake.SetKey(invoiceKey)
	wantStatus(t, admin.do(http.MethodPut, "/api/invoice-source", api.InvoiceSourceInput{Key: strp(invoiceKey)}), http.StatusOK)
	if s := invoiceSource(t, admin); s.Status != api.InvoiceSourceStatusOk || s.ExpiresOn != nil {
		t.Fatalf("a new key: %+v", s)
	}
	wantStatus(t, admin.do(http.MethodPut, "/api/invoice-source", api.InvoiceSourceInput{ExpiresOn: dateOf(2026, 11, 19)}), http.StatusOK)
	if s := invoiceSource(t, admin); s.Status != api.InvoiceSourceStatusExpired || s.KeyHint != "9876" {
		t.Fatalf("expired: %+v", s)
	}
	wantError(t, admin.do(http.MethodPost, "/api/invoice-source/sync", nil), http.StatusConflict, "invoice_key_expired")

	// Forgetting the key keeps the invoices.
	wantStatus(t, admin.do(http.MethodDelete, "/api/invoice-source", nil), http.StatusNoContent)
	if s := invoiceSource(t, admin); s.Status != api.InvoiceSourceStatusNone || s.Invoices != 3 {
		t.Fatalf("after forgetting: %+v", s)
	}
}

func TestInvoiceMatchingAndBatch(t *testing.T) {
	hs := newHarness(t)
	fake := fakeInvoices(t, hs)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	f := newLedgerFixture(t, admin)

	const mart, snack, bakery = "12345678", "87654321", "55556666"
	fake.SetPeriod("11512",
		invostest.Invoice{Number: "AB00000001", Time: nov(5, "18:00:00"), Amount: "80", TaxID: mart, Seller: "大大股份有限公司信義分公司", Brand: "大大超市",
			Items: []invostest.Item{{Name: "牛奶", Quantity: "1", Total: "50"}, {Name: "麵包", Quantity: "1", Total: "30"}}},
		invostest.Invoice{Number: "AB00000002", Time: nov(12, "12:00:00"), Amount: "45", TaxID: snack, Seller: "好吃小吃店"},
		invostest.Invoice{Number: "AB00000003", Time: nov(3, "09:00:00"), Amount: "120", TaxID: bakery, Seller: "麵包店"},
		invostest.Invoice{Number: "AB00000004", Time: nov(15, "08:00:00"), Amount: "35", TaxID: "11112222", Seller: "捷運公司",
			CarrierType: "1K0001", Barcode: "easycard-1", CarrierName: "悠遊卡"},
		invostest.Invoice{Number: "AB00000005", Time: nov(16, "08:00:00"), Amount: "999", Seller: "不記的店"},
		invostest.Invoice{Number: "AB00000006", Time: nov(18, "19:00:00"), Amount: "210", TaxID: mart, Seller: "大大股份有限公司信義分公司", Brand: "大大超市"},
		invostest.Invoice{Number: "AB00000007", Time: nov(19, "19:00:00"), Amount: "60", Seller: "公司附近"},
	)
	wantStatus(t, admin.do(http.MethodPut, "/api/invoice-source", api.InvoiceSourceInput{Key: strp(invoiceKey)}), http.StatusOK)

	// What the budget recorded: a purchase at the brand the same day, one
	// three days off, one with its number already, and one more of 60.
	groceries, snackTx, bread, lunch := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	wantStatus(t, save(admin, f.budget, []api.TransactionInput{
		{Id: groceries, Date: day(5), Payee: "大大超市", Entries: []api.EntryInput{entry(f.card.Id, &f.food.Id, -80)}},
		{Id: snackTx, Date: day(9), Entries: []api.EntryInput{entry(f.card.Id, &f.food.Id, -45)}},
		{Id: bread, Date: day(3), Payee: "麵包店", InvoiceNumber: strp("AB00000003"), Entries: []api.EntryInput{entry(f.card.Id, &f.food.Id, -120)}},
		{Id: lunch, Date: day(19), Payee: "便當", InvoiceNumber: strp("ZZ99999999"), Entries: []api.EntryInput{entry(f.card.Id, &f.food.Id, -60)}},
	}), http.StatusOK)
	// Another budget of the caller recorded one of them.
	work := createBudget(t, admin, "公司帳", false)
	workCash := createAccount(t, admin, work, accountInput("零用金", api.NewAccountKindCash, false, 1000))
	wantStatus(t, save(admin, work, []api.TransactionInput{
		{Id: uuid.New(), Date: day(19), InvoiceNumber: strp("AB00000007"), Entries: []api.EntryInput{entry(workCash.Id, nil, -60)}},
	}), http.StatusOK)

	page := invoicePage(t, admin, f.budget, "11512")
	inv := byNumber(t, page)
	if a := inv["AB00000001"]; a.Status != api.InvoiceStatusSuggested || a.Suggestion == nil || *a.Suggestion != groceries ||
		len(a.Candidates) != 1 || a.Candidates[0].Score != 6 || a.Candidates[0].AccountId != f.card.Id || a.Candidates[0].Paid != 80 {
		t.Fatalf("same day at the brand: %+v", a)
	}
	if b := inv["AB00000002"]; b.Status != api.InvoiceStatusUnrecorded || len(b.Candidates) != 1 || b.Candidates[0].Id != snackTx ||
		b.Guess.Payee != "好吃小吃店" || b.Guess.AccountId != nil {
		t.Fatalf("three days off: %+v", b)
	}
	if c := inv["AB00000003"]; c.Status != api.InvoiceStatusRecorded || c.Transaction == nil || c.Transaction.Id != bread || c.Transaction.Payee != "麵包店" {
		t.Fatalf("recorded: %+v", c)
	}
	if g := inv["AB00000007"]; g.Status != api.InvoiceStatusElsewhere || g.Elsewhere == nil || *g.Elsewhere != "公司帳" {
		t.Fatalf("elsewhere: %+v", g)
	}

	batch := func(b api.InvoiceBatch) *httptest.ResponseRecorder {
		return admin.do(http.MethodPost, budgetPath(f.budget, "/invoices/batch"), b)
	}
	acts := func(a ...api.InvoiceAction) api.InvoiceBatch { return api.InvoiceBatch{Actions: &a} }
	id := func(n string) uuid.UUID { return inv[n].Id }
	uid := func(u uuid.UUID) *uuid.UUID { return &u }

	// Problems, per invoice; nothing is saved.
	newTx := uuid.New()
	probs := wantProblems(t, batch(acts(
		api.InvoiceAction{InvoiceId: id("AB00000001"), Action: api.InvoiceActionLink, TransactionId: uid(uuid.New())},
		api.InvoiceAction{InvoiceId: id("AB00000002"), Action: api.InvoiceActionCreate, Payee: strp("小吃店")},
		api.InvoiceAction{InvoiceId: id("AB00000004"), Action: api.InvoiceActionCreate, AccountId: &f.bank.Id},
		api.InvoiceAction{InvoiceId: id("AB00000005"), Action: api.InvoiceActionDismiss},
		api.InvoiceAction{InvoiceId: id("AB00000005"), Action: api.InvoiceActionRestore},
		api.InvoiceAction{InvoiceId: uuid.New(), Action: api.InvoiceActionDismiss},
		api.InvoiceAction{InvoiceId: id("AB00000006"), Action: api.InvoiceActionCreate, TransactionId: &bread, AccountId: &f.card.Id, CategoryId: &f.food.Id},
	)))
	for n, code := range map[string]string{
		"AB00000001": "not_found", "AB00000002": "account_required", "AB00000004": "category_required",
		"AB00000005": "duplicate_id", "AB00000006": "duplicate_id",
	} {
		if p := probs[id(n)]; p.Code != code {
			t.Errorf("%s: %+v, want %s", n, p, code)
		}
	}
	if len(probs) != 6 {
		t.Errorf("problems = %+v", probs)
	}
	// A transaction with another invoice is found while saving.
	if p := wantProblems(t, batch(acts(
		api.InvoiceAction{InvoiceId: id("AB00000002"), Action: api.InvoiceActionLink, TransactionId: &lunch},
	)))[id("AB00000002")]; p.Code != "transaction_has_invoice" {
		t.Errorf("has another invoice: %+v", p)
	}

	// Accepting, recording, dismissing and saying a carrier is a means of payment.
	var metroCarrier uuid.UUID
	for _, c := range page.Carriers {
		if c.Type == "1K0001" {
			metroCarrier = c.Id
		}
	}
	all := []api.InvoiceAction{
		{InvoiceId: id("AB00000001"), Action: api.InvoiceActionLink, TransactionId: &groceries},
		{InvoiceId: id("AB00000002"), Action: api.InvoiceActionCreate, TransactionId: &newTx, Payee: strp("小吃店"), AccountId: &f.card.Id,
			CategoryId: &f.food.Id, Note: strp("炒飯")},
		{InvoiceId: id("AB00000005"), Action: api.InvoiceActionDismiss},
	}
	rec := admin.do(http.MethodPost, budgetPath(f.budget, "/invoices/batch"), api.InvoiceBatch{
		Actions:  &all,
		Carriers: &[]api.InvoiceCarrierAccount{{CarrierId: metroCarrier, AccountId: &f.bank.Id}},
	})
	wantStatus(t, rec, http.StatusOK)
	var saved api.InvoiceBatchSaved
	decode(t, rec, &saved)
	if len(saved.Recorded) != 2 || saved.Recorded[1].TransactionId != newTx {
		t.Fatalf("saved = %+v", saved)
	}
	card := register(t, admin, f.budget, f.card)
	if got := invoiceOf(t, card, groceries); got != "AB00000001" {
		t.Errorf("accepted: %q", got)
	}
	for _, tx := range card {
		if tx.Id == newTx && (tx.Date.String() != "2026-11-12" || tx.PayeeName == nil || *tx.PayeeName != "小吃店" || tx.Note != "炒飯" ||
			len(tx.Entries) != 1 || tx.Entries[0].Amount != -45 || *tx.InvoiceNumber != "AB00000002") {
			t.Errorf("recorded = %+v", tx)
		}
	}

	page = invoicePage(t, admin, f.budget, "11512")
	inv = byNumber(t, page)
	for n, want := range map[string]api.InvoiceStatus{
		"AB00000001": api.InvoiceStatusRecorded, "AB00000002": api.InvoiceStatusRecorded, "AB00000005": api.InvoiceStatusDismissed,
	} {
		if inv[n].Status != want {
			t.Errorf("%s is %s, want %s", n, inv[n].Status, want)
		}
	}
	// The carrier pays from the bank; the seller was learned as 大大超市,
	// whose account and category the next invoice of it guesses.
	if g := inv["AB00000004"].Guess; g.AccountId == nil || *g.AccountId != f.bank.Id {
		t.Errorf("by the carrier: %+v", g)
	}
	if g := inv["AB00000006"].Guess; g.Payee != "大大超市" || g.AccountId == nil || *g.AccountId != f.card.Id ||
		g.CategoryId == nil || *g.CategoryId != f.food.Id {
		t.Errorf("learned: %+v", g)
	}

	// Merging the payee keeps what was learned.
	wantStatus(t, save(admin, f.budget, []api.TransactionInput{
		{Id: uuid.New(), Date: day(1), Payee: "大大", Entries: []api.EntryInput{entry(f.bank.Id, &f.food.Id, -1)}},
	}), http.StatusOK)
	ps := payees(t, admin, f.budget)
	wantStatus(t, admin.do(http.MethodPost, budgetPath(f.budget, "/payees/"+ps["大大"].Id.String()+"/merge"),
		api.PayeeMerge{SourceIds: []uuid.UUID{ps["大大超市"].Id}}), http.StatusOK)
	if g := byNumber(t, invoicePage(t, admin, f.budget, "11512"))["AB00000006"].Guess; g.Payee != "大大" {
		t.Errorf("after merging: %+v", g)
	}

	// Taking a number back off; restoring a dismissed one.
	wantStatus(t, batch(acts(
		api.InvoiceAction{InvoiceId: id("AB00000001"), Action: api.InvoiceActionUnlink},
		api.InvoiceAction{InvoiceId: id("AB00000005"), Action: api.InvoiceActionRestore},
	)), http.StatusOK)
	inv = byNumber(t, invoicePage(t, admin, f.budget, "11512"))
	if inv["AB00000001"].Status != api.InvoiceStatusSuggested || inv["AB00000005"].Status != api.InvoiceStatusUnrecorded {
		t.Errorf("after undoing: %s, %s", inv["AB00000001"].Status, inv["AB00000005"].Status)
	}
	if got := invoiceOf(t, register(t, admin, f.budget, f.card), groceries); got != "" {
		t.Errorf("unlinked keeps %q", got)
	}

	// Another user sees nothing of the caller's invoices.
	hs.addUser("ming", "ming-password")
	ming := hs.browser().mustLogin("ming", "ming-password")
	mine := createBudget(t, ming, "明的帳", false)
	if p := invoicePage(t, ming, mine, "11512"); len(p.Invoices) != 0 || len(p.Carriers) != 0 || p.Source.Status != api.InvoiceSourceStatusNone {
		t.Errorf("ming sees %+v", p)
	}
	if p := wantProblems(t, ming.do(http.MethodPost, budgetPath(mine, "/invoices/batch"), acts(
		api.InvoiceAction{InvoiceId: id("AB00000005"), Action: api.InvoiceActionDismiss},
	)))[id("AB00000005")]; p.Code != "not_found" {
		t.Errorf("ming's batch: %+v", p)
	}
	wantStatus(t, admin.do(http.MethodGet, budgetPath(mine, "/invoices"), nil), http.StatusNotFound)
}
