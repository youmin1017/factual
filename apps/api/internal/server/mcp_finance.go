package server

// The connector's tools for understanding a budget as a whole (ADR-233):
// its totals (get_summary), several months side by side (get_months) and
// its payees with the category each was last recorded in (list_payees).
// Like every tool they answer from the REST API's own operations, called
// in-process; get_months only lines up what GET .../months/{month} gives
// for each month.

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/modelcontextprotocol/go-sdk/mcp"

	"factual/apps/api/internal/api"
)

type monthsIn struct {
	BudgetID string `json:"budgetId,omitempty" jsonschema:"the budget's id from list_budgets; the caller's default budget when left out"`
	From     string `json:"from,omitempty" jsonschema:"the first month, YYYY-MM; five months before to when left out"`
	To       string `json:"to,omitempty" jsonschema:"the last month, YYYY-MM; this month when left out"`
	Category string `json:"category,omitempty" jsonschema:"only this category and those under it, by path (飲食/外食) or name"`
}

type payeesIn struct {
	BudgetID string `json:"budgetId,omitempty" jsonschema:"the budget's id from list_budgets; the caller's default budget when left out"`
	Query    string `json:"query,omitempty" jsonschema:"only payees whose name, or a seller's name or tax ID, contains this text"`
	Limit    int    `json:"limit,omitempty" jsonschema:"the most payees to return, most used first (default 200)"`
}

func addFinanceTools(srv *mcp.Server, m *mcpCaller, tool func(name, title, description string) *mcp.Tool) {
	mcp.AddTool(srv, tool("get_summary", "Budget summary",
		"A budget's totals today: the pool (money not yet given to an envelope), what the envelopes hold together, the on-budget and off-budget (預算外) accounts' sums and their total (net worth), how many transactions wait in 待分類 (uncategorized) and for review (待確認), and the accounts with transactions to review."),
		answer(m.summary))

	mcp.AddTool(srv, tool("get_months", "Months side by side",
		"Several months of a budget side by side (at most 24; the last six by default), to see trends and where money goes: per month the income, what was spent (spending: the expense categories' activity, refunds netted, as a positive amount), what was allocated and income less spending; "+
			"per expense category its activity in each month (negative is spending), total and monthly average; per income category what came in each month. Categories with nothing in the range are left out."),
		answer(m.months))

	mcp.AddTool(srv, tool("list_payees", "Payees",
		"A budget's payees (收付款對象), most used first: id, name, whether it is a person or a business, how many transactions name it, the category it was last recorded in (the one to use for a new transaction with it) and the companies whose e-invoices were recorded as it."),
		answer(m.payees))
}

func (m *mcpCaller) summary(ctx context.Context, in budgetIn) (any, error) {
	b, err := m.budget(ctx, in.BudgetID)
	if err != nil {
		return nil, err
	}
	base := "/budgets/" + b.Id.String()
	var s api.BudgetSummary
	if err := m.get(ctx, base+"/summary", nil, &s); err != nil {
		return nil, err
	}
	var accounts []api.Account
	if err := m.get(ctx, base+"/accounts", nil, &accounts); err != nil {
		return nil, err
	}
	type reviewOut struct {
		Account string `json:"account"`
		Count   int32  `json:"count"`
	}
	review := []reviewOut{}
	open := 0
	for _, a := range accounts {
		if !a.Closed {
			open++
		}
		if a.ReviewCount > 0 {
			review = append(review, reviewOut{a.Name, a.ReviewCount})
		}
	}
	return map[string]any{
		"budget": b.Name, "currency": b.Currency, "minorUnits": b.MinorUnits,
		"pool": s.Pool, "envelopes": s.EnvelopeBalance,
		"onBudget": s.OnBudgetBalance, "offBudget": s.OffBudgetBalance, "netWorth": s.OnBudgetBalance + s.OffBudgetBalance,
		"uncategorized": s.Uncategorized, "toReview": s.Review, "reviewByAccount": review, "openAccounts": open,
	}, nil
}

type monthTotals struct {
	Month     string `json:"month"`
	Income    int64  `json:"income"`
	Spending  int64  `json:"spending"`
	Allocated int64  `json:"allocated"`
	Net       int64  `json:"net"`
}

type seriesOut struct {
	Path    string  `json:"path"`
	Amounts []int64 `json:"amounts"`
	Total   int64   `json:"total"`
	Average int64   `json:"average"`
}

func (m *mcpCaller) months(ctx context.Context, in monthsIn) (any, error) {
	b, err := m.budget(ctx, in.BudgetID)
	if err != nil {
		return nil, err
	}
	month := func(text string, fallback time.Time) (time.Time, error) {
		if strings.TrimSpace(text) == "" {
			return fallback, nil
		}
		t, err := time.Parse("2006-01", strings.TrimSpace(text))
		if err != nil {
			return t, toolError{fmt.Sprintf("%q is no month: write YYYY-MM", text)}
		}
		return t, nil
	}
	now := time.Now()
	to, err := month(in.To, time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC))
	if err != nil {
		return nil, err
	}
	from, err := month(in.From, to.AddDate(0, -5, 0))
	if err != nil {
		return nil, err
	}
	if from.After(to) {
		return nil, toolError{"from comes after to"}
	}
	var list []string
	for t := from; !t.After(to); t = t.AddDate(0, 1, 0) {
		list = append(list, t.Format("2006-01"))
	}
	if len(list) > 24 {
		return nil, toolError{"at most 24 months at a time"}
	}
	n, err := m.names(ctx, b.Id)
	if err != nil {
		return nil, err
	}
	only := func(uuid.UUID) bool { return true }
	if strings.TrimSpace(in.Category) != "" {
		c, err := findCategory(n, in.Category)
		if err != nil {
			return nil, err
		}
		prefix := n.path(&c)
		only = func(id uuid.UUID) bool {
			p := n.path(&id)
			return p == prefix || strings.HasPrefix(p, prefix+"/")
		}
	}
	totals := make([]monthTotals, len(list))
	spent := map[uuid.UUID][]int64{}
	earned := map[uuid.UUID][]int64{}
	add := func(into map[uuid.UUID][]int64, id uuid.UUID, i int, amount int64) {
		if into[id] == nil {
			into[id] = make([]int64, len(list))
		}
		into[id][i] += amount
	}
	for i, mo := range list {
		var bm api.BudgetMonth
		if err := m.get(ctx, "/budgets/"+b.Id.String()+"/months/"+mo, nil, &bm); err != nil {
			return nil, err
		}
		t := monthTotals{Month: mo}
		for _, e := range bm.Envelopes {
			if !only(e.CategoryId) {
				continue
			}
			t.Spending -= e.Activity
			t.Allocated += e.Allocated
			if e.Activity != 0 {
				add(spent, e.CategoryId, i, e.Activity)
			}
		}
		for _, inc := range bm.Incomes {
			if !only(inc.CategoryId) {
				continue
			}
			t.Income += inc.Received
			add(earned, inc.CategoryId, i, inc.Received)
		}
		t.Net = t.Income - t.Spending
		totals[i] = t
	}
	series := func(from map[uuid.UUID][]int64) []seriesOut {
		out := make([]seriesOut, 0, len(from))
		for id, amounts := range from {
			s := seriesOut{Path: n.path(&id), Amounts: amounts}
			for _, a := range amounts {
				s.Total += a
			}
			s.Average = s.Total / int64(len(amounts))
			out = append(out, s)
		}
		slices.SortFunc(out, func(a, b seriesOut) int { return strings.Compare(a.Path, b.Path) })
		return out
	}
	return map[string]any{
		"budget": b.Name, "currency": b.Currency, "minorUnits": b.MinorUnits, "months": list,
		"totals": totals, "expenses": series(spent), "incomes": series(earned),
	}, nil
}

type payeeOut struct {
	ID           uuid.UUID `json:"id"`
	Name         string    `json:"name"`
	Kind         string    `json:"kind"`
	KindGuessed  bool      `json:"kindGuessed,omitempty"`
	Transactions int32     `json:"transactions"`
	LastCategory string    `json:"lastCategory,omitempty"`
	Sellers      []string  `json:"sellers,omitempty"`
}

func (m *mcpCaller) payees(ctx context.Context, in payeesIn) (any, error) {
	b, err := m.budget(ctx, in.BudgetID)
	if err != nil {
		return nil, err
	}
	var list []api.Payee
	if err := m.get(ctx, "/budgets/"+b.Id.String()+"/payees", nil, &list); err != nil {
		return nil, err
	}
	n, err := m.names(ctx, b.Id)
	if err != nil {
		return nil, err
	}
	query := strings.ToLower(strings.TrimSpace(in.Query))
	limit := in.Limit
	if limit <= 0 {
		limit = 200
	}
	out := []payeeOut{}
	for _, p := range list {
		item := payeeOut{
			ID: p.Id, Name: p.Name, Kind: string(p.KindGuess), KindGuessed: p.Kind == nil,
			Transactions: p.TransactionCount, LastCategory: n.path(p.LastCategoryId),
		}
		if p.Kind != nil {
			item.Kind = string(*p.Kind)
		}
		text := strings.ToLower(p.Name)
		for _, s := range p.Sellers {
			item.Sellers = append(item.Sellers, s.Name+" ("+s.TaxId+")")
			text += " " + strings.ToLower(s.Name+" "+s.TaxId)
		}
		if query != "" && !strings.Contains(text, query) {
			continue
		}
		out = append(out, item)
	}
	slices.SortStableFunc(out, func(a, b payeeOut) int { return int(b.Transactions - a.Transactions) })
	matching := len(out)
	out = out[:min(len(out), limit)]
	return map[string]any{"matching": matching, "returned": len(out), "payees": out}, nil
}
