package server

import (
	"context"
	"fmt"
	"net/url"
	"strconv"
	"strings"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"factual/apps/api/internal/api"
	"factual/apps/api/internal/invos"
)

// The connector reads the caller's e-invoices (ADR-213): GET
// /budgets/{id}/invoices answered with names, so Claude can say what is
// left to record and record it with add_transactions (invoiceNumber) or
// put a number on a transaction with update_transaction.

type invoicesIn struct {
	BudgetID string `json:"budgetId,omitempty" jsonschema:"the budget's id from list_budgets; the caller's default budget when left out"`
	Period   string `json:"period,omitempty" jsonschema:"the two-month period as the ROC year and the pair's even month (11512 is November and December 2026, 11602 January and February 2027); the current one when left out"`
	Show     string `json:"show,omitempty" jsonschema:"todo (the default: not recorded yet, with or without a matching transaction), all, recorded or dismissed"`
}

type invoiceTxOut struct {
	ID      string `json:"id"`
	Date    string `json:"date"`
	Payee   string `json:"payee,omitempty"`
	Account string `json:"account"`
	Note    string `json:"note,omitempty"`
	Paid    int64  `json:"paid"`
}

type invoiceGuessOut struct {
	Payee    string `json:"payee,omitempty"`
	Account  string `json:"account,omitempty"`
	Category string `json:"category,omitempty"`
	Note     string `json:"note,omitempty"`
}

type invoiceOut struct {
	Number     string           `json:"number"`
	Date       string           `json:"date"`
	Time       string           `json:"time"`
	Amount     int64            `json:"amount"`
	Seller     string           `json:"seller"`
	SellerName string           `json:"sellerName,omitempty"`
	TaxID      string           `json:"sellerTaxId,omitempty"`
	Items      []string         `json:"items,omitempty"`
	Carrier    string           `json:"carrier,omitempty"`
	Prize      int64            `json:"prize,omitempty"`
	Status     string           `json:"status"`
	Recorded   *invoiceTxOut    `json:"recordedOn,omitempty"`
	Elsewhere  string           `json:"recordedInBudget,omitempty"`
	Suggestion *invoiceTxOut    `json:"suggestion,omitempty"`
	Candidates []invoiceTxOut   `json:"otherCandidates,omitempty"`
	Guess      *invoiceGuessOut `json:"newTransaction,omitempty"`
}

type invoicesOut struct {
	Period        string         `json:"period"`
	CurrentPeriod string         `json:"currentPeriod"`
	Source        string         `json:"source"`
	Matchable     bool           `json:"matchable"`
	Counts        map[string]int `json:"counts"`
	Invoices      []invoiceOut   `json:"invoices"`
}

// carrierTypes are the carriers people know by kind.
var carrierTypes = map[string]string{"3J0002": "手機條碼", "1K0001": "悠遊卡", "1H0001": "一卡通"}

func addInvoiceTools(srv *mcp.Server, m *mcpCaller, tool func(name, title, description string) *mcp.Tool) {
	mcp.AddTool(srv, tool("list_invoices", "E-invoices",
		"The caller's e-invoices (統一發票, fetched from the 發票存摺 app by Factual) of one two-month period, checked against the budget: "+
			"each invoice's number, date, amount, seller, items and status: recorded (recordedOn, the transaction with its number), "+
			"recorded_elsewhere (in another of the caller's budgets), dismissed (the caller will not record it), "+
			"suggested (suggestion: a transaction of the same amount within three days that fits; give it the number with update_transaction) "+
			"or unrecorded (newTransaction: what a new transaction would be, payee, account, category and note guessed from what the budget learned; "+
			"record it with add_transactions and its invoiceNumber, asking first about anything guessed). "+
			"otherCandidates are other transactions of the amount within three days. Amounts are TWD."),
		answer(m.invoices))
}

func (m *mcpCaller) invoices(ctx context.Context, in invoicesIn) (any, error) {
	b, err := m.budget(ctx, in.BudgetID)
	if err != nil {
		return nil, err
	}
	show := strings.TrimSpace(in.Show)
	if show == "" {
		show = "todo"
	}
	switch show {
	case "todo", "all", "recorded", "dismissed":
	default:
		return nil, toolError{"show is todo, all, recorded or dismissed"}
	}
	query := url.Values{}
	if p := strings.TrimSpace(in.Period); p != "" {
		query.Set("period", p)
	}
	var page api.InvoicePage
	if err := m.get(ctx, "/budgets/"+b.Id.String()+"/invoices", query, &page); err != nil {
		return nil, err
	}
	n, err := m.names(ctx, b.Id)
	if err != nil {
		return nil, err
	}
	carriers := map[string]string{}
	for _, c := range page.Carriers {
		name := carrierTypes[c.Type]
		if name == "" {
			name = c.Name
		}
		if name == "" {
			name = c.Type
		}
		carriers[c.Id.String()] = name
	}
	tx := func(t api.InvoiceTransaction) invoiceTxOut {
		return invoiceTxOut{ID: t.Id.String(), Date: t.Date.String(), Payee: t.Payee, Account: n.account(t.AccountId), Note: t.Note, Paid: t.Paid}
	}

	out := invoicesOut{
		Period: page.Period, CurrentPeriod: page.CurrentPeriod, Matchable: page.Matchable,
		Source: sourceWords(page.Source), Counts: map[string]int{}, Invoices: []invoiceOut{},
	}
	for _, inv := range page.Invoices {
		status := string(inv.Status)
		if inv.Status == api.InvoiceStatusElsewhere {
			status = "recorded_elsewhere"
		}
		out.Counts[status]++
		todo := inv.Status == api.InvoiceStatusSuggested || inv.Status == api.InvoiceStatusUnrecorded
		done := inv.Status == api.InvoiceStatusRecorded || inv.Status == api.InvoiceStatusElsewhere
		if (show == "todo" && !todo) || (show == "recorded" && !done) || (show == "dismissed" && inv.Status != api.InvoiceStatusDismissed) {
			continue
		}
		o := invoiceOut{
			Number: inv.Number, Date: inv.Date.String(), Time: inv.IssuedAt.In(invos.Taipei).Format("15:04"), Amount: inv.Amount,
			Seller: inv.SellerBrand, SellerName: inv.SellerName, TaxID: inv.SellerTaxId, Prize: inv.Prize, Status: status,
		}
		if o.Seller == "" {
			o.Seller, o.SellerName = inv.SellerName, ""
		}
		if inv.CarrierId != nil {
			o.Carrier = carriers[inv.CarrierId.String()]
		}
		for _, it := range inv.Items {
			item := it.Name
			if it.Quantity != 1 {
				item += " ×" + strconv.FormatFloat(it.Quantity, 'f', -1, 64)
			}
			o.Items = append(o.Items, item)
		}
		if inv.Transaction != nil {
			t := tx(*inv.Transaction)
			o.Recorded = &t
		}
		if inv.Elsewhere != nil {
			o.Elsewhere = *inv.Elsewhere
		}
		for _, c := range inv.Candidates {
			if inv.Suggestion != nil && c.Id == *inv.Suggestion {
				t := tx(c)
				o.Suggestion = &t
				continue
			}
			o.Candidates = append(o.Candidates, tx(c))
		}
		if inv.Status == api.InvoiceStatusUnrecorded || inv.Status == api.InvoiceStatusDismissed {
			g := &invoiceGuessOut{Payee: inv.Guess.Payee, Category: n.path(inv.Guess.CategoryId), Note: inv.Guess.Note}
			if inv.Guess.AccountId != nil {
				g.Account = n.account(*inv.Guess.AccountId)
			}
			o.Guess = g
		}
		out.Invoices = append(out.Invoices, o)
	}
	return out, nil
}

// sourceWords says whether invoices are being fetched.
func sourceWords(s api.InvoiceSource) string {
	switch s.Status {
	case api.InvoiceSourceStatusNone:
		return "not connected: the owner saves a 發票存摺 key on Factual's settings page 發票 (設定 → 發票)"
	case api.InvoiceSourceStatusInvalid:
		return "the 發票存摺 key was refused: the owner saves a new one on the settings page 發票"
	case api.InvoiceSourceStatusExpired:
		return "the 發票存摺 key has expired: the owner saves a new one on the settings page 發票"
	}
	if s.SyncedAt == nil {
		return "connected, not fetched yet"
	}
	return fmt.Sprintf("connected, last fetched %s", s.SyncedAt.In(invos.Taipei).Format("2006-01-02 15:04"))
}
