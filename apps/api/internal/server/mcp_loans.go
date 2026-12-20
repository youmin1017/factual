package server

// The connector's tools for credit cards and loans (ADR-233), each sent as
// its page sends it: a card's charges moved out of its latest statement or
// back in (:defer, PUT .../billing), a closed statement's amount aligned
// with the bank's bill (PUT .../statements/{id}/due), a loan's terms set or
// removed (PUT and DELETE .../loan), what it owes aligned with the bank
// (POST .../loan/align), and the table terms would give (POST
// .../loans/preview, which saves nothing). Loan tables are computed only
// on the server (loantable.go).

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/google/uuid"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"factual/apps/api/internal/api"
)

type rateIn struct {
	From string  `json:"from,omitempty" jsonschema:"YYYY-MM-DD the rate applies from; the start date when left out (the first rate)"`
	Rate float64 `json:"rate" jsonschema:"percent a year, up to four decimals: 2.35 is 2.35%"`
}

type loanIn struct {
	Principal         int64    `json:"principal,omitempty" jsonschema:"the amount lent, minor units"`
	TermMonths        int32    `json:"termMonths,omitempty" jsonschema:"months to repay, 1 to 600"`
	StartDate         string   `json:"startDate,omitempty" jsonschema:"撥款日, YYYY-MM-DD"`
	FirstPaymentDate  string   `json:"firstPaymentDate,omitempty" jsonschema:"首期繳款日, YYYY-MM-DD; its day of the month is the payment day"`
	Method            string   `json:"method,omitempty" jsonschema:"annuity (本息平均攤還, the default) or equalPrincipal (本金平均攤還)"`
	GraceMonths       *int32   `json:"graceMonths,omitempty" jsonschema:"months at the start that pay only interest (寬限期)"`
	PrepayMode        string   `json:"prepayMode,omitempty" jsonschema:"what an extra payment does: shortenTerm (the default) or reducePayment"`
	Rates             []rateIn `json:"rates,omitempty" jsonschema:"the rate from the start date, then any later changes"`
	PayFrom           *string  `json:"payFrom,omitempty" jsonschema:"the on-budget account payments come from, by id or name (empty: nothing is posted)"`
	PrincipalCategory *string  `json:"principalCategory,omitempty" jsonschema:"the category the principal is paid from, by path or name"`
	InterestCategory  *string  `json:"interestCategory,omitempty" jsonschema:"the category the interest is paid from, by path or name"`
	HolidayShift      string   `json:"holidayShift,omitempty" jsonschema:"when a payment falls on a day off: none (the default), next or previous"`
}

type setLoanIn struct {
	BudgetID string `json:"budgetId,omitempty" jsonschema:"the budget's id from list_budgets; the caller's default budget when left out"`
	Account  string `json:"account" jsonschema:"the loan account's id or name"`
	loanIn
}

type previewLoanIn struct {
	BudgetID string `json:"budgetId,omitempty" jsonschema:"the budget's id from list_budgets; the caller's default budget when left out"`
	loanIn
}

type alignLoanIn struct {
	BudgetID      string `json:"budgetId,omitempty" jsonschema:"the budget's id from list_budgets; the caller's default budget when left out"`
	Account       string `json:"account" jsonschema:"the loan account's id or name"`
	Date          string `json:"date,omitempty" jsonschema:"YYYY-MM-DD; today when left out"`
	PrincipalLeft int64  `json:"principalLeft" jsonschema:"what the bank shows as owed at the end of that day, positive, minor units"`
}

type deferIn struct {
	BudgetID string   `json:"budgetId,omitempty" jsonschema:"the budget's id from list_budgets; the caller's default budget when left out"`
	Account  string   `json:"account" jsonschema:"the credit card's id or name"`
	IDs      []string `json:"ids" jsonschema:"the transactions' ids (get_register)"`
	Billed   bool     `json:"billed,omitempty" jsonschema:"false (the default): take them out of the latest statement, billed at the next closing; true: put unbilled ones dated up to its closing back in"`
}

type statementDueIn struct {
	BudgetID  string `json:"budgetId,omitempty" jsonschema:"the budget's id from list_budgets; the caller's default budget when left out"`
	Account   string `json:"account" jsonschema:"the credit card's id or name"`
	Statement string `json:"statement,omitempty" jsonschema:"the closed statement's id (list_statements); the latest when left out"`
	Amount    *int64 `json:"amount,omitempty" jsonschema:"what the bank's bill asks for, positive, minor units; left out to go back to the amount computed"`
}

func addLoanTools(srv *mcp.Server, m *mcpCaller, tool func(name, title, description string) *mcp.Tool, write bool) {
	mcp.AddTool(srv, tool("preview_loan", "Preview a loan",
		"The amortization table loan terms would give, saving nothing: the payment, the total interest and every period. Use it to compare offers or to check terms before set_loan."),
		answer(m.previewLoan))
	if !write {
		return
	}
	writes := func(name, title, description string, destructive bool) *mcp.Tool {
		return &mcp.Tool{Name: name, Title: title, Description: description, Annotations: &mcp.ToolAnnotations{
			DestructiveHint: &destructive, OpenWorldHint: new(false),
		}}
	}
	mcp.AddTool(srv, writes("set_loan", "Set a loan's terms",
		"Set a loan account's terms (principal, months, dates, method, grace months, rates and their changes, the account and categories payments come from), as the loan page saves them, with the schedule that pays it when it has an account to pay from. Changing terms, what is left out stays. Returns the loan as get_loan does.", false),
		answer(m.setLoan))
	mcp.AddTool(srv, writes("remove_loan", "Remove a loan's terms",
		"Remove a loan account's terms and the schedule paying it; the account and the payments posted stay.", true),
		answer(m.removeLoan))
	mcp.AddTool(srv, writes("align_loan", "Align a loan with the bank",
		"Make what a loan account owes on a day what the bank shows, posting the difference on the account. Returns the change posted.", false),
		answer(m.alignLoan))
	mcp.AddTool(srv, writes("defer_card_charges", "Move card charges between statements",
		"Take a credit card's charges out of its latest closed statement so the next closing bills them (the bank billed them a month later), or put them back in (billed), as :defer does.", false),
		answer(m.deferCharges))
	mcp.AddTool(srv, writes("set_statement_due", "Align a card statement",
		"Make a closed card statement ask for what the bank's bill says (its amount due), or go back to the amount computed.", false),
		answer(m.statementDue))
}

func openapiToday() openapi_types.Date { return openapi_types.Date{Time: today()} }

// loanTerms merges what was given into a loan's terms.
func (n names) loanTerms(cur *api.LoanTerms, in *loanIn) (api.LoanTerms, error) {
	t := api.LoanTerms{Method: api.Annuity, PrepayMode: api.ShortenTerm, HolidayShift: api.NoShift}
	if cur != nil {
		t = *cur
	}
	if in.Principal != 0 {
		t.Principal = in.Principal
	}
	if in.TermMonths != 0 {
		t.TermMonths = in.TermMonths
	}
	date := func(text string, into *openapi_types.Date) error {
		if strings.TrimSpace(text) == "" {
			return nil
		}
		d, err := parseDate(text)
		*into = d
		return err
	}
	if err := date(in.StartDate, &t.StartDate); err != nil {
		return t, err
	}
	if err := date(in.FirstPaymentDate, &t.FirstPaymentDate); err != nil {
		return t, err
	}
	switch strings.TrimSpace(in.Method) {
	case "":
	case "annuity":
		t.Method = api.Annuity
	case "equalPrincipal":
		t.Method = api.EqualPrincipal
	default:
		return t, toolError{"method is annuity or equalPrincipal"}
	}
	switch strings.TrimSpace(in.PrepayMode) {
	case "":
	case "shortenTerm":
		t.PrepayMode = api.ShortenTerm
	case "reducePayment":
		t.PrepayMode = api.ReducePayment
	default:
		return t, toolError{"prepayMode is shortenTerm or reducePayment"}
	}
	if in.HolidayShift != "" {
		shift, err := holidayShift(in.HolidayShift)
		if err != nil {
			return t, err
		}
		t.HolidayShift = shift
	}
	if in.GraceMonths != nil {
		t.GraceMonths = *in.GraceMonths
	}
	if len(in.Rates) > 0 {
		t.Rates = nil
		for _, r := range in.Rates {
			var from openapi_types.Date
			if err := date(r.From, &from); err != nil {
				return t, err
			}
			if from.IsZero() {
				from = t.StartDate
			}
			t.Rates = append(t.Rates, api.LoanRate{EffectiveFrom: from, AnnualRate: r.Rate})
		}
	}
	if in.PayFrom != nil {
		t.PayFromAccountId = nil
		if strings.TrimSpace(*in.PayFrom) != "" {
			a, err := n.findAccount(*in.PayFrom)
			if err != nil {
				return t, err
			}
			t.PayFromAccountId = &a.Id
		}
	}
	category := func(text *string, into **uuid.UUID) error {
		if text == nil {
			return nil
		}
		*into = nil
		if strings.TrimSpace(*text) == "" {
			return nil
		}
		id, err := findCategory(n, *text)
		*into = &id
		return err
	}
	if err := category(in.PrincipalCategory, &t.PrincipalCategoryId); err != nil {
		return t, err
	}
	if err := category(in.InterestCategory, &t.InterestCategoryId); err != nil {
		return t, err
	}
	switch {
	case t.Principal <= 0:
		return t, toolError{"a loan needs its principal"}
	case t.TermMonths <= 0:
		return t, toolError{"a loan needs termMonths"}
	case t.StartDate.IsZero() || t.FirstPaymentDate.IsZero():
		return t, toolError{"a loan needs startDate and firstPaymentDate"}
	case len(t.Rates) == 0:
		return t, toolError{"a loan needs its rate (rates)"}
	}
	return t, nil
}

func holidayShift(text string) (api.HolidayShift, error) {
	for shift, name := range shiftNames {
		if strings.EqualFold(strings.TrimSpace(text), name) {
			return shift, nil
		}
	}
	return "", toolError{"holidayShift is none, next or previous"}
}

func (m *mcpCaller) previewLoan(ctx context.Context, in previewLoanIn) (any, error) {
	b, err := m.budget(ctx, in.BudgetID)
	if err != nil {
		return nil, err
	}
	terms, err := names{}.loanTerms(nil, &loanIn{
		Principal: in.Principal, TermMonths: in.TermMonths, StartDate: in.StartDate, FirstPaymentDate: in.FirstPaymentDate,
		Method: in.Method, GraceMonths: in.GraceMonths, PrepayMode: in.PrepayMode, Rates: in.Rates, HolidayShift: in.HolidayShift,
	})
	if err != nil {
		return nil, err
	}
	var out api.LoanPreview
	if err := m.call(ctx, "POST", "/budgets/"+b.Id.String()+"/loans/preview", nil, terms, &out); err != nil {
		return nil, err
	}
	return map[string]any{"minorUnits": b.MinorUnits, "preview": out}, nil
}

// loanAccount resolves a loan account by id or name.
func (m *mcpCaller) loanAccount(ctx context.Context, budgetID, account string) (api.Budget, names, api.Account, error) {
	b, err := m.budget(ctx, budgetID)
	if err != nil {
		return b, names{}, api.Account{}, err
	}
	n, err := m.names(ctx, b.Id)
	if err != nil {
		return b, n, api.Account{}, err
	}
	a, err := n.findAccount(account)
	if err == nil && a.Kind != api.AccountKindLoan {
		err = toolError{fmt.Sprintf("%s is not a loan account", a.Name)}
	}
	return b, n, a, err
}

func (m *mcpCaller) setLoan(ctx context.Context, in setLoanIn) (any, error) {
	b, n, a, err := m.loanAccount(ctx, in.BudgetID, in.Account)
	if err != nil {
		return nil, err
	}
	path := "/budgets/" + b.Id.String() + "/accounts/" + a.Id.String() + "/loan"
	var cur *api.LoanTerms
	var details api.LoanDetails
	if err := m.get(ctx, path, nil, &details); err == nil {
		cur = &details.Terms
	} else if te := (toolError{}); !errors.As(err, &te) {
		return nil, err
	}
	terms, err := n.loanTerms(cur, &in.loanIn)
	if err != nil {
		return nil, err
	}
	var out api.LoanDetails
	if err := m.call(ctx, "PUT", path, nil, terms, &out); err != nil {
		return nil, err
	}
	return map[string]any{"minorUnits": b.MinorUnits, "loan": out}, nil
}

func (m *mcpCaller) removeLoan(ctx context.Context, in accountIn) (any, error) {
	b, _, a, err := m.loanAccount(ctx, in.BudgetID, in.Account)
	if err != nil {
		return nil, err
	}
	if err := m.call(ctx, "DELETE", "/budgets/"+b.Id.String()+"/accounts/"+a.Id.String()+"/loan", nil, nil, nil); err != nil {
		return nil, err
	}
	return map[string]any{"removed": a.Name}, nil
}

func (m *mcpCaller) alignLoan(ctx context.Context, in alignLoanIn) (any, error) {
	b, _, a, err := m.loanAccount(ctx, in.BudgetID, in.Account)
	if err != nil {
		return nil, err
	}
	date, err := parseDate(in.Date)
	if err != nil {
		return nil, err
	}
	var out api.LoanAligned
	body := api.LoanAlign{Date: date, PrincipalLeft: in.PrincipalLeft}
	if err := m.call(ctx, "POST", "/budgets/"+b.Id.String()+"/accounts/"+a.Id.String()+"/loan/align", nil, body, &out); err != nil {
		return nil, err
	}
	return map[string]any{"minorUnits": b.MinorUnits, "adjustment": out.Adjustment, "transactionId": out.TransactionId}, nil
}

// cardAccount resolves a credit card by id or name.
func (m *mcpCaller) cardAccount(ctx context.Context, budgetID, account string) (api.Budget, api.Account, error) {
	b, a, err := m.account(ctx, accountIn{BudgetID: budgetID, Account: account})
	if err == nil && a.Kind != api.AccountKindCreditCard {
		err = toolError{fmt.Sprintf("%s is not a credit card", a.Name)}
	}
	return b, a, err
}

func (m *mcpCaller) deferCharges(ctx context.Context, in deferIn) (any, error) {
	if len(in.IDs) == 0 {
		return nil, toolError{"give the ids of the transactions"}
	}
	b, a, err := m.cardAccount(ctx, in.BudgetID, in.Account)
	if err != nil {
		return nil, err
	}
	body := api.BillingChange{Billed: in.Billed}
	for _, text := range in.IDs {
		id, err := parseID(text, "transaction")
		if err != nil {
			return nil, err
		}
		body.TransactionIds = append(body.TransactionIds, id)
	}
	var out api.BillingChanged
	if err := m.call(ctx, "PUT", "/budgets/"+b.Id.String()+"/accounts/"+a.Id.String()+"/billing", nil, body, &out); err != nil {
		return nil, err
	}
	return map[string]any{"moved": out.Changed, "statementId": out.StatementId}, nil
}

func (m *mcpCaller) statementDue(ctx context.Context, in statementDueIn) (any, error) {
	b, a, err := m.cardAccount(ctx, in.BudgetID, in.Account)
	if err != nil {
		return nil, err
	}
	base := "/budgets/" + b.Id.String()
	id := strings.TrimSpace(in.Statement)
	if id == "" {
		var s api.CardStatements
		if err := m.get(ctx, base+"/accounts/"+a.Id.String()+"/statements", nil, &s); err != nil {
			return nil, err
		}
		if len(s.Statements) == 0 {
			return nil, toolError{"the card has no closed statement yet"}
		}
		id = s.Statements[0].Id.String()
	} else if _, err := parseID(id, "statement"); err != nil {
		return nil, err
	}
	if err := m.call(ctx, "PUT", base+"/statements/"+id+"/due", nil, api.StatementDue{Amount: in.Amount}, nil); err != nil {
		return nil, err
	}
	var s api.CardStatements
	if err := m.get(ctx, base+"/accounts/"+a.Id.String()+"/statements", nil, &s); err != nil {
		return nil, err
	}
	for _, st := range s.Statements {
		if st.Id.String() == id {
			return map[string]any{"minorUnits": b.MinorUnits, "statement": st}, nil
		}
	}
	return map[string]any{"saved": true}, nil
}
