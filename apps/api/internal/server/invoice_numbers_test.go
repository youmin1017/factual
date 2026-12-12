package server

import (
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"

	"factual/apps/api/internal/api"
)

// Integration tests of a transaction's invoice numbers (ADR-209, ADR-217).

func strp(s string) *string { return &s }

// nums is a transaction's invoice numbers as the input takes them.
func nums(numbers ...string) *[]string {
	if numbers == nil {
		numbers = []string{}
	}
	return &numbers
}

func invoiceOf(t *testing.T, txs []api.Transaction, id uuid.UUID) string {
	t.Helper()
	for _, tx := range txs {
		if tx.Id == id {
			return strings.Join(tx.InvoiceNumbers, " ")
		}
	}
	t.Fatalf("transaction %s not in the register", id)
	return ""
}

func TestInvoiceNumbers(t *testing.T) {
	hs := newHarness(t)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	f := newLedgerFixture(t, admin)

	lunch, coffee := uuid.New(), uuid.New()
	rec := save(admin, f.budget, []api.TransactionInput{
		{Id: lunch, Date: day(3), Payee: "鼎泰豐", InvoiceNumbers: nums(" xy-1234 5678 "),
			Entries: []api.EntryInput{entry(f.card.Id, &f.food.Id, -2400)}},
		{Id: coffee, Date: day(3), Payee: "路易莎", Entries: []api.EntryInput{entry(f.card.Id, &f.food.Id, -80)}},
	})
	wantStatus(t, rec, http.StatusOK)
	card := register(t, admin, f.budget, f.card)
	if got := invoiceOf(t, card, lunch); got != "XY12345678" {
		t.Fatalf("the number is tidied and kept: %q", got)
	}
	if got := invoiceOf(t, card, coffee); got != "" {
		t.Fatalf("no number: %q", got)
	}

	// Saving again without the field keeps the number (the phone, older drafts).
	rec = save(admin, f.budget, []api.TransactionInput{
		{Id: lunch, Date: day(4), Payee: "鼎泰豐", Note: "改日期", Entries: []api.EntryInput{entry(f.card.Id, &f.food.Id, -2400)}},
	})
	wantStatus(t, rec, http.StatusOK)
	if got := invoiceOf(t, register(t, admin, f.budget, f.card), lunch); got != "XY12345678" {
		t.Fatalf("left out keeps the number: %q", got)
	}

	// A number is on one transaction of the budget; a malformed one is refused.
	rec = save(admin, f.budget, []api.TransactionInput{
		{Id: coffee, Date: day(3), Payee: "路易莎", InvoiceNumbers: nums("XY12345678"),
			Entries: []api.EntryInput{entry(f.card.Id, &f.food.Id, -80)}},
	})
	if p := wantProblems(t, rec)[coffee]; p.Code != "invoice_taken" || p.Field != "invoice" {
		t.Fatalf("taken = %+v", p)
	}
	rec = save(admin, f.budget, []api.TransactionInput{
		{Id: coffee, Date: day(3), Payee: "路易莎", InvoiceNumbers: nums("XY1234"),
			Entries: []api.EntryInput{entry(f.card.Id, &f.food.Id, -80)}},
	})
	if p := wantProblems(t, rec)[coffee]; p.Code != "invalid_invoice" {
		t.Fatalf("malformed = %+v", p)
	}
	other := uuid.New()
	rec = save(admin, f.budget, []api.TransactionInput{
		{Id: coffee, Date: day(3), InvoiceNumbers: nums("AB12345678"), Entries: []api.EntryInput{entry(f.card.Id, &f.food.Id, -80)}},
		{Id: other, Date: day(3), InvoiceNumbers: nums("AB12345678"), Entries: []api.EntryInput{entry(f.card.Id, &f.food.Id, -20)}},
	})
	if p := wantProblems(t, rec)[other]; p.Code != "invoice_taken" {
		t.Fatalf("twice in a batch = %+v", p)
	}

	// Moving a number in one batch: taken off one, put on the other.
	rec = save(admin, f.budget, []api.TransactionInput{
		{Id: lunch, Date: day(4), Payee: "鼎泰豐", InvoiceNumbers: nums(), Entries: []api.EntryInput{entry(f.card.Id, &f.food.Id, -2400)}},
		{Id: coffee, Date: day(3), Payee: "路易莎", InvoiceNumbers: nums("XY12345678"),
			Entries: []api.EntryInput{entry(f.card.Id, &f.food.Id, -80)}},
	})
	wantStatus(t, rec, http.StatusOK)
	card = register(t, admin, f.budget, f.card)
	if invoiceOf(t, card, lunch) != "" || invoiceOf(t, card, coffee) != "XY12345678" {
		t.Fatalf("moved: %q %q", invoiceOf(t, card, lunch), invoiceOf(t, card, coffee))
	}

	// Deleting the holder frees the number in the same batch.
	rec = save(admin, f.budget, []api.TransactionInput{
		{Id: lunch, Date: day(4), Payee: "鼎泰豐", InvoiceNumbers: nums("XY12345678"), Entries: []api.EntryInput{entry(f.card.Id, &f.food.Id, -2400)}},
	}, coffee)
	wantStatus(t, rec, http.StatusOK)
	if got := invoiceOf(t, register(t, admin, f.budget, f.card), lunch); got != "XY12345678" {
		t.Fatalf("freed by the delete: %q", got)
	}

	// Several numbers on one transaction (ADR-217), each once.
	rec = save(admin, f.budget, []api.TransactionInput{
		{Id: lunch, Date: day(4), Payee: "鼎泰豐", InvoiceNumbers: nums("XY12345678", "cd 00000002", "XY12345678"),
			Entries: []api.EntryInput{entry(f.card.Id, &f.food.Id, -2400)}},
	})
	wantStatus(t, rec, http.StatusOK)
	if got := invoiceOf(t, register(t, admin, f.budget, f.card), lunch); got != "CD00000002 XY12345678" {
		t.Fatalf("several: %q", got)
	}

	// Another budget may hold the same number.
	other2 := createBudget(t, admin, "旅行", false)
	cash := createAccount(t, admin, other2, accountInput("現金", api.NewAccountKindCash, false, 0))
	trip := uuid.New()
	rec = save(admin, other2, []api.TransactionInput{
		{Id: trip, Date: day(5), InvoiceNumbers: nums("XY12345678"), Entries: []api.EntryInput{entry(cash.Id, nil, -100)}},
	})
	wantStatus(t, rec, http.StatusOK)
}
