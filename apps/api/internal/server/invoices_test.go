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

	// Saved after a try, then the current period fetched at once (ADR-214).
	rec := admin.do(http.MethodPut, "/api/invoice-source", api.InvoiceSourceInput{Key: strp(" " + invoiceKey + " "), ExpiresOn: dateOf(2026, 11, 25)})
	wantStatus(t, rec, http.StatusOK)
	var s api.InvoiceSource
	decode(t, rec, &s)
	if s.Status != api.InvoiceSourceStatusOk || s.KeyHint != "9876" || s.Invoices != 3 || s.SyncedAt == nil || s.Error != "" ||
		s.ExpiresOn == nil || s.ExpiresOn.String() != "2026-11-25" {
		t.Fatalf("after saving: %+v", s)
	}
	if n := fake.Lists.Load(); n != 1 {
		t.Fatalf("the first fetch read %d periods, want 1", n)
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
	if page.Period != "11512" || page.CurrentPeriod != "11512" || !page.Matchable || len(page.Invoices) != 3 || len(page.Carriers) != 2 ||
		page.FetchDue || page.FetchedAt == nil {
		t.Fatalf("page = %+v", page)
	}
	// An older period is fetched when the page opens it; one to come never.
	if p := invoicePage(t, admin, budget, "11510"); !p.FetchDue || p.FetchedAt != nil || len(p.Invoices) != 0 {
		t.Fatalf("11510 before it is fetched: %+v", p)
	}
	wantStatus(t, admin.do(http.MethodPost, "/api/invoice-source/sync?period=11510", nil), http.StatusOK)
	if p := invoicePage(t, admin, budget, "11510"); p.FetchDue || len(p.Invoices) != 1 {
		t.Fatalf("11510 fetched: %+v", p)
	}
	if invoicePage(t, admin, budget, "11602").FetchDue {
		t.Error("a period to come is due")
	}
	wantError(t, admin.do(http.MethodPost, "/api/invoice-source/sync?period=11602", nil), http.StatusBadRequest, "invalid_period")
	for _, c := range invoicePage(t, admin, budget, "11512").Carriers {
		if c.Type == "3J0002" && (c.Invoices != 2 || c.LastDate == nil || c.LastDate.String() != "2026-11-19") {
			t.Errorf("the carriers' list: %+v", c)
		}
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

	// :sync reads the current period; an invoice a period no longer lists
	// was voided, an empty answer drops nothing.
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
	if s.Invoices != 3 || fake.Lists.Load() != 1 {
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
	wantStatus(t, admin.do(http.MethodPost, "/api/invoice-source/sync?period=11510", nil), http.StatusOK)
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

	// The job fetches the current period 12 hours after it was fetched,
	// and not the previous one, settled (fetched after November 3rd).
	if n, err := hs.ledger.SyncDueInvoices(context.Background()); err != nil || n != 0 {
		t.Fatalf("fresh sources fetched again: %d, %v", n, err)
	}
	if _, err := hs.pool.Exec(context.Background(), `update invoice_periods set fetched_at = $1`, testToday.Add(-13*time.Hour)); err != nil {
		t.Fatal(err)
	}
	fake.Lists.Store(0)
	if n, err := hs.ledger.SyncDueInvoices(context.Background()); err != nil || n != 1 || fake.Lists.Load() != 1 {
		t.Fatalf("a stale period: %d, %v, %d calls", n, err, fake.Lists.Load())
	}

	// A key deleted in the app is refused: the source says so, once.
	fake.SetKey("inv_another")
	wantError(t, admin.do(http.MethodPost, "/api/invoice-source/sync", nil), http.StatusUnprocessableEntity, "invoice_key_refused")
	if s := invoiceSource(t, admin); s.Status != api.InvoiceSourceStatusInvalid || s.Error == "" {
		t.Fatalf("after a refusal: %+v", s)
	}
	wantError(t, admin.do(http.MethodPost, "/api/invoice-source/sync", nil), http.StatusConflict, "invoice_key_invalid")
	if _, err := hs.pool.Exec(context.Background(), `update invoice_periods set fetched_at = $1`, testToday.Add(-13*time.Hour)); err != nil {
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
	if invoicePage(t, admin, budget, "11508").FetchDue {
		t.Error("due without a key")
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
		{Id: bread, Date: day(3), Payee: "麵包店", InvoiceNumbers: nums("AB00000003"), Entries: []api.EntryInput{entry(f.card.Id, &f.food.Id, -120)}},
		{Id: lunch, Date: day(19), Payee: "便當", InvoiceNumbers: nums("ZZ99999999"), Entries: []api.EntryInput{entry(f.card.Id, &f.food.Id, -60)}},
	}), http.StatusOK)
	// Another budget of the caller recorded one of them.
	work := createBudget(t, admin, "公司帳", false)
	workCash := createAccount(t, admin, work, accountInput("零用金", api.NewAccountKindCash, false, 1000))
	wantStatus(t, save(admin, work, []api.TransactionInput{
		{Id: uuid.New(), Date: day(19), InvoiceNumbers: nums("AB00000007"), Entries: []api.EntryInput{entry(workCash.Id, nil, -60)}},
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
	id := func(n string) *uuid.UUID { u := inv[n].Id; return &u }
	uid := func(u uuid.UUID) *uuid.UUID { return &u }

	// Problems, per invoice; nothing is saved.
	newTx := uuid.New()
	probs := wantProblems(t, batch(acts(
		api.InvoiceAction{InvoiceId: id("AB00000001"), Action: api.InvoiceActionLink, TransactionId: uid(uuid.New())},
		api.InvoiceAction{InvoiceId: id("AB00000002"), Action: api.InvoiceActionCreate, Payee: strp("小吃店")},
		api.InvoiceAction{InvoiceId: id("AB00000004"), Action: api.InvoiceActionCreate, AccountId: &f.bank.Id},
		api.InvoiceAction{InvoiceId: id("AB00000005"), Action: api.InvoiceActionDismiss},
		api.InvoiceAction{InvoiceId: id("AB00000005"), Action: api.InvoiceActionRestore},
		api.InvoiceAction{InvoiceId: uid(uuid.New()), Action: api.InvoiceActionDismiss},
		api.InvoiceAction{InvoiceId: id("AB00000006"), Action: api.InvoiceActionCreate, TransactionId: &bread, AccountId: &f.card.Id, CategoryId: &f.food.Id},
	)))
	for n, code := range map[string]string{
		"AB00000001": "not_found", "AB00000002": "account_required", "AB00000004": "category_required",
		"AB00000005": "duplicate_id", "AB00000006": "duplicate_id",
	} {
		if p := probs[*id(n)]; p.Code != code {
			t.Errorf("%s: %+v, want %s", n, p, code)
		}
	}
	if len(probs) != 6 {
		t.Errorf("problems = %+v", probs)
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
			len(tx.Entries) != 1 || tx.Entries[0].Amount != -45 || strings.Join(tx.InvoiceNumbers, " ") != "AB00000002") {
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
	)))[*id("AB00000005")]; p.Code != "not_found" {
		t.Errorf("ming's batch: %+v", p)
	}
	wantStatus(t, admin.do(http.MethodGet, budgetPath(mine, "/invoices"), nil), http.StatusNotFound)
}

// ADR-215..218: brands learned per company, a payment with several
// invoices, items as the note, invoices named by number.
func TestInvoiceFollowups(t *testing.T) {
	hs := newHarness(t)
	fake := fakeInvoices(t, hs)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	f := newLedgerFixture(t, admin)

	const juice, eats = "12345678", "24681357"
	fake.SetPeriod("11512",
		invostest.Invoice{Number: "CD00000001", Time: nov(2, "10:00:00"), Amount: "65", TaxID: juice, Seller: "澐怡商行",
			Items: []invostest.Item{{Name: "芒果冰沙", Quantity: "1", Total: "65"}}},
		invostest.Invoice{Number: "CD00000002", Time: nov(6, "15:00:00"), Amount: "70", TaxID: juice, Seller: "澐怡商行"},
		invostest.Invoice{Number: "CD00000003", Time: nov(8, "19:00:00"), Amount: "300", TaxID: "13572468", Seller: "某某餐廳有限公司",
			Items: []invostest.Item{{Name: "排骨飯", Quantity: "2", Total: "300"}}},
		invostest.Invoice{Number: "CD00000004", Time: nov(8, "19:15:00"), Amount: "39", TaxID: eats, Seller: "優食台灣股份有限公司",
			Items: []invostest.Item{{Name: "外送服務費", Quantity: "1", Total: "39"}}},
		invostest.Invoice{Number: "CD00000005", Time: nov(10, "12:00:00"), Amount: "20", Seller: "加點的店"},
	)
	wantStatus(t, admin.do(http.MethodPut, "/api/invoice-source", api.InvoiceSourceInput{Key: strp(invoiceKey)}), http.StatusOK)

	// The register records the drink as 果果迪 with its number: the company
	// is learned as 果果迪 (ADR-215).
	drink, delivery, noPayee := uuid.New(), uuid.New(), uuid.New()
	wantStatus(t, save(admin, f.budget, []api.TransactionInput{
		{Id: drink, Date: day(2), Payee: "果果迪", InvoiceNumbers: nums("CD00000001"), Entries: []api.EntryInput{entry(f.card.Id, &f.food.Id, -65)}},
		{Id: delivery, Date: day(8), Payee: "Uber Eats", Note: "晚餐", Entries: []api.EntryInput{entry(f.card.Id, &f.food.Id, -339)}},
		{Id: noPayee, Date: day(10), Entries: []api.EntryInput{entry(f.card.Id, &f.food.Id, -20)}},
	}), http.StatusOK)
	inv := byNumber(t, invoicePage(t, admin, f.budget, "11512"))
	if b := inv["CD00000002"]; b.Brand != "果果迪" || len(b.Brands) != 1 || b.Guess.Payee != "果果迪" {
		t.Fatalf("learned from the register: %+v", b)
	}
	if p := payees(t, admin, f.budget)["果果迪"]; len(p.Sellers) != 1 || p.Sellers[0].TaxId != juice || p.Sellers[0].Name != "澐怡商行" {
		t.Fatalf("the payee's companies: %+v", p.Sellers)
	}

	// Food and fee add up to the delivery: suggested together (ADR-217).
	food, fee := inv["CD00000003"], inv["CD00000004"]
	if food.Status != api.InvoiceStatusSuggested || food.Suggestion == nil || *food.Suggestion != delivery ||
		len(food.Together) != 1 || food.Together[0] != "CD00000004" || fee.Suggestion == nil || *fee.Suggestion != delivery {
		t.Fatalf("together: %+v / %+v", food, fee)
	}

	// Named by number, both linked with their items as the note; another
	// brand typed for the juice company; the payee-less one takes its brand.
	n := func(s string) *string { return &s }
	yes := true
	rec := admin.do(http.MethodPost, budgetPath(f.budget, "/invoices/batch"), api.InvoiceBatch{
		Actions: &[]api.InvoiceAction{
			{Number: n("cd00000003"), Action: api.InvoiceActionLink, TransactionId: &delivery},
			{Number: n("CD00000004"), Action: api.InvoiceActionLink, TransactionId: &delivery, ItemsNote: &yes},
			{Number: n("CD00000005"), Action: api.InvoiceActionLink, TransactionId: &noPayee, Payee: n("加點")},
		},
		Brands: &[]api.InvoiceBrand{{Number: n("CD00000002"), Payee: "果汁吧"}},
	})
	wantStatus(t, rec, http.StatusOK)
	for _, tx := range register(t, admin, f.budget, f.card) {
		switch tx.Id {
		case delivery:
			if strings.Join(tx.InvoiceNumbers, " ") != "CD00000003 CD00000004" || tx.Note != "排骨飯 ×2；外送服務費" {
				t.Errorf("the delivery: %v %q", tx.InvoiceNumbers, tx.Note)
			}
		case noPayee:
			if tx.PayeeName == nil || *tx.PayeeName != "加點" {
				t.Errorf("the payee-less one: %+v", tx.PayeeName)
			}
		}
	}
	inv = byNumber(t, invoicePage(t, admin, f.budget, "11512"))
	if b := inv["CD00000002"]; b.Brand != "果汁吧" || len(b.Brands) != 2 || b.Brands[0] != "果汁吧" || b.Brands[1] != "果果迪" {
		t.Fatalf("a second brand: %+v", b)
	}
	if d := inv["CD00000003"]; d.Status != api.InvoiceStatusRecorded || d.Transaction == nil || len(d.Transaction.Numbers) != 2 {
		t.Fatalf("recorded together: %+v", d)
	}
	if p := wantProblems(t, admin.do(http.MethodPost, budgetPath(f.budget, "/invoices/batch"), api.InvoiceBatch{
		Actions: &[]api.InvoiceAction{{Number: n("ZZ00000000"), Action: api.InvoiceActionDismiss}},
	}))[uuid.Nil]; p.Code != "not_found" || !strings.Contains(p.Message, "ZZ00000000") {
		t.Fatalf("an unknown number: %+v", p)
	}

	// A recorded invoice's brand renames its transaction's payee.
	wantStatus(t, admin.do(http.MethodPost, budgetPath(f.budget, "/invoices/batch"), api.InvoiceBatch{
		Brands: &[]api.InvoiceBrand{{Number: n("CD00000001"), Payee: "果果迪 信義店"}},
	}), http.StatusOK)
	for _, tx := range register(t, admin, f.budget, f.card) {
		if tx.Id == drink && (tx.PayeeName == nil || *tx.PayeeName != "果果迪 信義店") {
			t.Errorf("renamed: %+v", tx.PayeeName)
		}
	}

	// A company wrongly learned is forgotten on the payees' page; merging
	// keeps the others.
	ps := payees(t, admin, f.budget)
	wantStatus(t, admin.do(http.MethodDelete, budgetPath(f.budget, "/payees/"+ps["果汁吧"].Id.String()+"/sellers/"+juice), nil), http.StatusNoContent)
	wantError(t, admin.do(http.MethodDelete, budgetPath(f.budget, "/payees/"+ps["果汁吧"].Id.String()+"/sellers/"+juice), nil),
		http.StatusNotFound, "not_found")
	wantStatus(t, admin.do(http.MethodPost, budgetPath(f.budget, "/payees/"+ps["果果迪"].Id.String()+"/merge"),
		api.PayeeMerge{SourceIds: []uuid.UUID{ps["果果迪 信義店"].Id}}), http.StatusOK)
	if p := payees(t, admin, f.budget)["果果迪"]; len(p.Sellers) != 1 || p.Sellers[0].TaxId != juice {
		t.Fatalf("after merging: %+v", p.Sellers)
	}
	if p := payees(t, admin, f.budget)["果汁吧"]; len(p.Sellers) != 0 {
		t.Fatalf("after forgetting: %+v", p.Sellers)
	}

	// Unlinking takes one number off, the other stays.
	wantStatus(t, admin.do(http.MethodPost, budgetPath(f.budget, "/invoices/batch"), api.InvoiceBatch{
		Actions: &[]api.InvoiceAction{{Number: n("CD00000004"), Action: api.InvoiceActionUnlink}},
	}), http.StatusOK)
	if got := invoiceOf(t, register(t, admin, f.budget, f.card), delivery); got != "CD00000003" {
		t.Fatalf("after unlinking one: %q", got)
	}
	// The fee is now what is left of the delivery: its candidate (加到這筆).
	if fee := byNumber(t, invoicePage(t, admin, f.budget, "11512"))["CD00000004"]; fee.Suggestion == nil || *fee.Suggestion != delivery {
		t.Fatalf("what is left: %+v", fee)
	}
}
