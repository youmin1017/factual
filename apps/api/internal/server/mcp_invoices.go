package server

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"slices"
	"strconv"
	"strings"

	"github.com/google/uuid"
	"github.com/modelcontextprotocol/go-sdk/mcp"

	"factual/apps/api/internal/api"
	"factual/apps/api/internal/domain/ledger"
	"factual/apps/api/internal/invos"
)

// The connector reads the caller's e-invoices (ADR-213): GET
// /budgets/{id}/invoices answered with names, so Claude can say what is
// left to record, and records them with record_invoices (ADR-219), the
// page's batch built from numbers and names.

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
	// The invoices it carries already (ADR-217).
	Invoices []string `json:"invoices,omitempty"`
	// It pays from 待確認付款: an expense someone else recorded that the
	// caller paid (ADR-223).
	Unconfirmed bool `json:"unconfirmed,omitempty"`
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
	Brand      string           `json:"brand"`
	Brands     []string         `json:"brandsLearned,omitempty"`
	Recorded   *invoiceTxOut    `json:"recordedOn,omitempty"`
	Elsewhere  string           `json:"recordedInBudget,omitempty"`
	Suggestion *invoiceTxOut    `json:"suggestion,omitempty"`
	Together   []string         `json:"suggestedWith,omitempty"`
	Candidates []invoiceTxOut   `json:"otherCandidates,omitempty"`
	Others     []invoiceTxOut   `json:"otherAmounts,omitempty"`
	Guess      *invoiceGuessOut `json:"newTransaction,omitempty"`
}

type invoicesOut struct {
	Period        string         `json:"period"`
	CurrentPeriod string         `json:"currentPeriod"`
	Source        string         `json:"source"`
	Matchable     bool           `json:"matchable"`
	Counts        map[string]int `json:"counts"`
	Invoices      []invoiceOut   `json:"invoices"`
	Carriers      []carrierOut   `json:"carriers,omitempty"`
}

type carrierOut struct {
	Carrier string `json:"carrier"`
	Account string `json:"paysFrom,omitempty"`
}

// carrierTypes are the carriers people know by kind.
var carrierTypes = map[string]string{"3J0002": "手機條碼", "1K0001": "悠遊卡", "1H0001": "一卡通"}

func addInvoiceTools(srv *mcp.Server, m *mcpCaller, tool func(name, title, description string) *mcp.Tool, write bool) {
	mcp.AddTool(srv, tool("list_invoices", "E-invoices",
		"The caller's e-invoices (統一發票, fetched from the 發票存摺 app by Factual) of one two-month period, checked against the budget: "+
			"each invoice's number, date, amount, seller, brand (what the budget calls the seller: a payee), items and status: recorded (recordedOn, the transaction carrying its number), "+
			"recorded_elsewhere (in another of the caller's budgets), dismissed (the caller will not record it), "+
			"suggested (suggestion: a transaction within three days whose amount, less the invoices it carries already, is the invoice's; "+
			"suggestedWith names other invoices issued within the hour that add up to it together) "+
			"or unrecorded (newTransaction: what a new transaction would be, payee, account, category and note guessed from what the budget learned). "+
			"Record them with record_invoices, asking first about anything guessed. "+
			"otherCandidates are other transactions that fit the amount within three days; "+
			"otherAmounts are transactions within three days whose amount is not the invoice's (a coupon the seller's invoice does not show, a delivery fee billed on its own invoice), never suggested: link one only when the user says the invoice belongs to it; "+
			"carriers says which account each carrier pays from. "+
			"A transaction marked unconfirmed is a shared expense someone else recorded that the caller paid, still paid from 待確認付款: linking the invoice to it may say which account paid (account). Amounts are TWD."),
		answer(m.invoices))
	if !write {
		return
	}
	destructive := false
	mcp.AddTool(srv, &mcp.Tool{
		Name: "record_invoices", Title: "Record e-invoices",
		Annotations: &mcp.ToolAnnotations{DestructiveHint: &destructive, OpenWorldHint: new(false)},
		Description: "Record invoices of one period (as list_invoices gives them) in the budget, as the 發票 page's save does, all or none: " +
			"link one to a transaction (the suggestion's or a candidate's id; its number is added to the transaction's, so a payment may carry several; for an unconfirmed one, account names the account that paid, which the carrier's account or newTransaction's guess suggests), " +
			"create a transaction from it (dated its day, its amount paid from the account, the brand as payee; account and category default to newTransaction's guesses), " +
			"split it: record it as an expense shared with a friend or a group (by name, as get_splitting gives them, one whose side is recorded in this budget), which the caller paid in full from the account and is divided equally among the two of them, or the group's members or those named in among; category is the caller's share's, and the number goes on the caller's transaction of it (another division, as exact amounts, is changed afterwards on the friend's or group's page in Factual), " +
			"dismiss it (the caller will not record it), restore it, or unlink it (its number comes off its transaction). " +
			"itemsAsNote makes the transaction's note the items of its invoices (by default yes for create, and for link when the transaction has no note). " +
			"brands teaches what a seller is called without recording (a recorded invoice's transaction takes it as its payee); " +
			"carriers says which account a carrier pays from (an empty account: it is not a means of payment). Say what will be done before calling.",
	}, answer(m.recordInvoices))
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
		carriers[c.Id.String()] = carrierWord(c)
	}
	tx := func(t api.InvoiceTransaction) invoiceTxOut {
		return invoiceTxOut{
			ID: t.Id.String(), Date: t.Date.String(), Payee: t.Payee, Account: n.account(t.AccountId), Note: t.Note, Paid: t.Paid,
			Invoices: t.Numbers, Unconfirmed: t.Unconfirmed,
		}
	}

	out := invoicesOut{
		Period: page.Period, CurrentPeriod: page.CurrentPeriod, Matchable: page.Matchable,
		Source: sourceWords(page.Source), Counts: map[string]int{}, Invoices: []invoiceOut{},
	}
	for _, c := range page.Carriers {
		co := carrierOut{Carrier: carriers[c.Id.String()]}
		if c.AccountId != nil {
			co.Account = n.account(*c.AccountId)
		}
		out.Carriers = append(out.Carriers, co)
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
			Brand: inv.Brand, Brands: inv.Brands, Together: inv.Together,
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
		for _, c := range inv.Others {
			o.Others = append(o.Others, tx(c))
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

// carrierWord is a carrier as the tools name it: its kind, else its name.
func carrierWord(c api.InvoiceCarrier) string {
	if name := carrierTypes[c.Type]; name != "" {
		return name
	}
	if c.Name != "" {
		return c.Name
	}
	return c.Type
}

// ---------- recording (ADR-219)

type invoiceRecordIn struct {
	Number        string   `json:"number" jsonschema:"the invoice's number, e.g. XY12345678"`
	Action        string   `json:"action" jsonschema:"link, create, split, dismiss, restore or unlink"`
	TransactionID string   `json:"transactionId,omitempty" jsonschema:"link: the transaction's id (list_invoices' suggestion, otherCandidates or otherAmounts, or get_register)"`
	Brand         string   `json:"brand,omitempty" jsonschema:"create and split: the payee (the invoice's brand when left out); link: the transaction's payee from now on (left out, it keeps its own)"`
	Account       string   `json:"account,omitempty" jsonschema:"create and split: the account it was paid from, by name (newTransaction's guess when left out); link to an unconfirmed transaction: the account that paid (left out, it stays 待確認付款)"`
	Category      string   `json:"category,omitempty" jsonschema:"create: the category, by path or name (newTransaction's guess when left out), needed on an on-budget account; split: the category of the caller's share"`
	Note          string   `json:"note,omitempty" jsonschema:"create: the note, split: the shared expense's description, when itemsAsNote is false"`
	ItemsAsNote   *bool    `json:"itemsAsNote,omitempty" jsonschema:"link and create: the transaction's note becomes the items of its invoices; split: the shared expense's description becomes its items"`
	Friend        string   `json:"friend,omitempty" jsonschema:"split: the friend it is shared with, by name (give this or group)"`
	Group         string   `json:"group,omitempty" jsonschema:"split: the group it is shared in, by name (give this or friend)"`
	Among         []string `json:"among,omitempty" jsonschema:"split in a group: who share it equally, by name (me for the caller); every member when left out"`
}

type invoiceBrandIn struct {
	Number string `json:"number"`
	Brand  string `json:"brand" jsonschema:"what the seller is called: a payee, made if new"`
}

type carrierAccountIn struct {
	Carrier string `json:"carrier" jsonschema:"the carrier as list_invoices' carriers name it"`
	Account string `json:"account" jsonschema:"the account it pays from, by name; empty when it is not a means of payment"`
}

type recordInvoicesIn struct {
	BudgetID string             `json:"budgetId,omitempty" jsonschema:"the budget's id from list_budgets; the caller's default budget when left out"`
	Period   string             `json:"period,omitempty" jsonschema:"the period the invoices are in, as list_invoices gives it; the current one when left out"`
	Invoices []invoiceRecordIn  `json:"invoices,omitempty"`
	Brands   []invoiceBrandIn   `json:"brands,omitempty"`
	Carriers []carrierAccountIn `json:"carriers,omitempty"`
}

type invoiceRecordedOut struct {
	Number        string `json:"number"`
	TransactionID string `json:"transactionId"`
}

func (m *mcpCaller) recordInvoices(ctx context.Context, in recordInvoicesIn) (any, error) {
	if len(in.Invoices)+len(in.Brands)+len(in.Carriers) == 0 {
		return nil, toolError{"nothing to record: give invoices, brands or carriers"}
	}
	b, err := m.budget(ctx, in.BudgetID)
	if err != nil {
		return nil, err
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
	byNumber := make(map[string]api.Invoice, len(page.Invoices))
	numberOf := make(map[uuid.UUID]string, len(page.Invoices))
	for _, inv := range page.Invoices {
		byNumber[inv.Number], numberOf[inv.Id] = inv, inv.Number
	}
	find := func(text string) (api.Invoice, error) {
		number, _ := ledger.NormalizeInvoiceNumber(text)
		inv, ok := byNumber[number]
		if !ok {
			return inv, toolError{fmt.Sprintf("invoice %q is not in period %s: give the period list_invoices showed it in", text, page.Period)}
		}
		return inv, nil
	}

	batch := api.InvoiceBatch{}
	actions := []api.InvoiceAction{}
	for _, r := range in.Invoices {
		inv, err := find(r.Number)
		if err != nil {
			return nil, err
		}
		a := api.InvoiceAction{InvoiceId: &inv.Id, Action: api.InvoiceActionAction(strings.TrimSpace(r.Action)), ItemsNote: r.ItemsAsNote}
		brand := strings.TrimSpace(r.Brand)
		switch a.Action {
		case api.InvoiceActionLink:
			id, err := uuid.Parse(strings.TrimSpace(r.TransactionID))
			if err != nil {
				return nil, toolError{fmt.Sprintf("%s: link needs the transaction's id", inv.Number)}
			}
			a.TransactionId = &id
			if brand != "" {
				a.Payee = &brand
			}
			if t := strings.TrimSpace(r.Account); t != "" {
				acc, err := n.findAccount(t)
				if err != nil {
					return nil, err
				}
				a.AccountId = &acc.Id
			}
			// By default the items go into a note that is empty, and the
			// brand onto a transaction without a payee.
			for _, c := range slices.Concat(inv.Candidates, inv.Others, derefTx(inv.Transaction)) {
				if c.Id != id {
					continue
				}
				if a.ItemsNote == nil {
					empty := strings.TrimSpace(c.Note) == ""
					a.ItemsNote = &empty
				}
				if a.Payee == nil && c.Payee == "" && inv.Brand != "" {
					a.Payee = &inv.Brand
				}
			}
		case api.InvoiceActionCreate, api.InvoiceActionSplit:
			if brand == "" {
				brand = inv.Brand
			}
			a.Payee = &brand
			if a.Action == api.InvoiceActionSplit {
				p, err := m.party(ctx, strings.TrimSpace(r.Friend), strings.TrimSpace(r.Group))
				if err != nil {
					return nil, err
				}
				a.FriendId, a.GroupId = p.friend, p.group
				if len(r.Among) > 0 {
					among := []uuid.UUID{}
					for _, name := range r.Among {
						id, err := p.find(name)
						if err != nil {
							return nil, err
						}
						among = append(among, id)
					}
					a.Among = &among
				}
			}
			account := inv.Guess.AccountId
			if t := strings.TrimSpace(r.Account); t != "" {
				acc, err := n.findAccount(t)
				if err != nil {
					return nil, err
				}
				account = &acc.Id
			}
			if account == nil {
				return nil, toolError{fmt.Sprintf("%s: say which account paid it", inv.Number)}
			}
			a.AccountId = account
			a.CategoryId = inv.Guess.CategoryId
			if t := strings.TrimSpace(r.Category); t != "" {
				id, err := findCategory(n, t)
				if err != nil {
					return nil, err
				}
				a.CategoryId = &id
			}
			if a.ItemsNote == nil {
				yes := strings.TrimSpace(r.Note) == ""
				a.ItemsNote = &yes
			}
			if note := strings.TrimSpace(r.Note); note != "" {
				a.Note = &note
			}
		case api.InvoiceActionDismiss, api.InvoiceActionRestore, api.InvoiceActionUnlink:
		default:
			return nil, toolError{fmt.Sprintf("%s: an action is link, create, split, dismiss, restore or unlink", inv.Number)}
		}
		actions = append(actions, a)
	}
	batch.Actions = &actions
	brands := []api.InvoiceBrand{}
	for _, r := range in.Brands {
		inv, err := find(r.Number)
		if err != nil {
			return nil, err
		}
		brands = append(brands, api.InvoiceBrand{InvoiceId: &inv.Id, Payee: strings.TrimSpace(r.Brand)})
	}
	batch.Brands = &brands
	carriers := []api.InvoiceCarrierAccount{}
	for _, r := range in.Carriers {
		var found []api.InvoiceCarrier
		for _, c := range page.Carriers {
			if strings.EqualFold(carrierWord(c), strings.TrimSpace(r.Carrier)) || strings.EqualFold(c.Name, strings.TrimSpace(r.Carrier)) {
				found = append(found, c)
			}
		}
		if len(found) != 1 {
			return nil, toolError{fmt.Sprintf("%d carriers are called %q: use list_invoices' carriers", len(found), r.Carrier)}
		}
		ca := api.InvoiceCarrierAccount{CarrierId: found[0].Id}
		if t := strings.TrimSpace(r.Account); t != "" {
			acc, err := n.findAccount(t)
			if err != nil {
				return nil, err
			}
			ca.AccountId = &acc.Id
		}
		carriers = append(carriers, ca)
	}
	batch.Carriers = &carriers

	var saved api.InvoiceBatchSaved
	err = m.call(ctx, "POST", "/budgets/"+b.Id.String()+"/invoices/batch", nil, batch, &saved)
	var bp batchProblems
	if errors.As(err, &bp) {
		lines := make([]string, 0, len(bp.problems))
		for _, p := range bp.problems {
			line := p.Message + " (" + p.Code + ")"
			if number := numberOf[p.Id]; number != "" {
				line = number + ": " + line
			}
			lines = append(lines, line)
		}
		return nil, toolError{"nothing was saved: " + strings.Join(lines, "; ")}
	}
	if err != nil {
		return nil, err
	}
	out := struct {
		Recorded []invoiceRecordedOut `json:"recorded"`
		Actions  int                  `json:"actions"`
		Brands   int                  `json:"brands"`
		Carriers int                  `json:"carriers"`
	}{Recorded: []invoiceRecordedOut{}, Actions: len(actions), Brands: len(brands), Carriers: len(carriers)}
	for _, r := range saved.Recorded {
		out.Recorded = append(out.Recorded, invoiceRecordedOut{Number: numberOf[r.InvoiceId], TransactionID: r.TransactionId.String()})
	}
	return out, nil
}

// derefTx is the transaction an invoice is on, as a list of none or one.
func derefTx(t *api.InvoiceTransaction) []api.InvoiceTransaction {
	if t == nil {
		return nil
	}
	return []api.InvoiceTransaction{*t}
}
