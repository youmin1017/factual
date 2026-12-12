package server

import (
	"strings"
	"testing"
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
		{"account": "玉山卡", "date": "2026-11-18", "amount": -58, "payee": "全聯", "category": "飲食", "invoiceNumber": "xy87654321"},
	}}, &added)
	if len(added.Transactions) != 1 || added.Transactions[0].InvoiceNumber != "XY87654321" {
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
	if len(reg.Transactions) == 0 || reg.Transactions[0].InvoiceNumber != "XY87654321" {
		t.Fatalf("get_register = %+v", reg)
	}
	var updated struct {
		Transaction transactionOut `json:"transaction"`
	}
	call(t, s, "update_transaction", map[string]any{"id": id.String(), "note": "豆漿"}, &updated)
	if updated.Transaction.InvoiceNumber != "XY87654321" {
		t.Fatalf("kept = %+v", updated.Transaction)
	}
	var cleared struct {
		Transaction transactionOut `json:"transaction"`
	}
	call(t, s, "update_transaction", map[string]any{"id": id.String(), "invoiceNumber": ""}, &cleared)
	if got := invoiceOf(t, register(t, admin, f.budget, f.card), id); got != "" || cleared.Transaction.InvoiceNumber != "" {
		t.Fatalf("taken off: %q, %+v", got, cleared.Transaction)
	}

	// A number on two transactions is refused, as the register refuses it.
	call(t, s, "update_transaction", map[string]any{"id": id.String(), "invoiceNumber": "AB12345678"}, &updated)
	text, isErr := callText(t, s, "add_transactions", map[string]any{"transactions": []map[string]any{
		{"account": "玉山卡", "amount": -10, "category": "飲食", "invoiceNumber": "AB12345678"},
	}})
	if !isErr || !strings.Contains(text, "invoice") {
		t.Fatalf("taken: %q", text)
	}
}
