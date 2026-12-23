package server

// The connector's report tool (ADR-238): the specification the reports page
// sends (POST .../report), with names for ids, and its lines named and
// totalled: by label, and a pooled parent's subcategories in its envelope,
// as the page folds them. It never sums the ledger itself.

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"factual/apps/api/internal/api"
)

type reportIn struct {
	BudgetID string `json:"budgetId,omitempty" jsonschema:"the budget's id from list_budgets; the caller's default budget when left out"`
	Report   string `json:"report,omitempty" jsonschema:"activity (收支: income and spending, the default), netWorth (淨值: every account's balance at the end of each period) or budget (預算與實際: allocated against spent per envelope)"`
	By       string `json:"by,omitempty" jsonschema:"what a line of activity is: category (the default), label, payee or account"`
	Step     string `json:"step,omitempty" jsonschema:"how long a period is: month (the default), quarter or year"`
	From     string `json:"from,omitempty" jsonschema:"the first day, YYYY-MM-DD, or a month, YYYY-MM; from the first record when left out"`
	To       string `json:"to,omitempty" jsonschema:"the last day, YYYY-MM-DD, or a month, YYYY-MM, both included; to today when left out"`
	Category string `json:"category,omitempty" jsonschema:"only this category and those under it, by path (飲食/外食) or name (activity and budget)"`
	Label    string `json:"label,omitempty" jsonschema:"only categories with this label, a parent's counting for those under it (activity and budget)"`
	Account  string `json:"account,omitempty" jsonschema:"only this account, by id or name (activity and netWorth)"`
	Payee    string `json:"payee,omitempty" jsonschema:"only transactions whose payee contains this text (activity)"`
	Note     string `json:"note,omitempty" jsonschema:"only transactions whose note or a split's memo contains this text (activity)"`
}

type reportLineOut struct {
	Name      string  `json:"name"`
	Kind      string  `json:"kind,omitempty"`
	Amounts   []int64 `json:"amounts"`
	Total     *int64  `json:"total,omitempty"`
	Change    *int64  `json:"change,omitempty"`
	Allocated []int64 `json:"allocated,omitempty"`
}

func addReportTools(srv *mcp.Server, m *mcpCaller, tool func(name, title, description string) *mcp.Tool) {
	mcp.AddTool(srv, tool("get_report", "Report",
		"What a budget adds up to per month, quarter or year, over any range (at most 120 periods), as the reports page (報表) shows it. "+
			"activity: income (positive) and spending (negative) by category, label, payee or account, with each line's total and the net per period; opening balances are not counted as income (get_months does count them). A category's line is what was recorded in it, not in those under it; labels overlap, so they do not add up to the total. "+
			"netWorth: each account's balance at the end of each period, what it changed over the range, and the net worth. "+
			"budget: per envelope what was allocated and what moved (negative is spending) in each period. "+
			"Use it for where money goes, trends and comparisons; get_register for the transactions behind a figure."),
		answer(m.report))
}

// reportDay reads a day, or a month as its first or last day.
func reportDay(text string, last bool) (*openapi_types.Date, error) {
	text = strings.TrimSpace(text)
	if text == "" {
		return nil, nil
	}
	if t, err := time.Parse("2006-01-02", text); err == nil {
		return &openapi_types.Date{Time: t}, nil
	}
	t, err := time.Parse("2006-01", text)
	if err != nil {
		return nil, toolError{fmt.Sprintf("%q is no day: write YYYY-MM-DD or YYYY-MM", text)}
	}
	if last {
		t = t.AddDate(0, 1, -1)
	}
	return &openapi_types.Date{Time: t}, nil
}

// chain is a category and its parents, itself first.
func (n names) chain(id uuid.UUID) []api.Category {
	var out []api.Category
	for cur, ok := n.categories[id]; ok && len(out) < 10; {
		out = append(out, cur)
		if cur.ParentId == nil {
			break
		}
		cur, ok = n.categories[*cur.ParentId]
	}
	return out
}

// labels are those a category counts in, its parents' included (ADR-164).
func (n names) labels(id uuid.UUID) []string {
	var out []string
	for _, c := range n.chain(id) {
		for _, l := range c.Labels {
			if !slices.Contains(out, l) {
				out = append(out, l)
			}
		}
	}
	return out
}

// envelope is the category that holds this one's budget: its topmost pooled
// parent, else itself (ADR-061).
func (n names) envelope(id uuid.UUID) uuid.UUID {
	out := id
	for _, c := range n.chain(id) {
		if c.Pooled {
			out = c.Id
		}
	}
	return out
}

func (m *mcpCaller) report(ctx context.Context, in reportIn) (any, error) {
	b, err := m.budget(ctx, in.BudgetID)
	if err != nil {
		return nil, err
	}
	n, err := m.names(ctx, b.Id)
	if err != nil {
		return nil, err
	}
	pick := func(text, name, fallback string, of ...string) (string, error) {
		if text = strings.TrimSpace(text); text == "" {
			return fallback, nil
		}
		if !slices.Contains(of, text) {
			return "", toolError{name + " is one of " + strings.Join(of, ", ")}
		}
		return text, nil
	}
	kind, err := pick(in.Report, "report", "activity", "activity", "netWorth", "budget")
	if err != nil {
		return nil, err
	}
	step, err := pick(in.Step, "step", "month", "month", "quarter", "year")
	if err != nil {
		return nil, err
	}
	by, err := pick(in.By, "by", "category", "category", "label", "payee", "account")
	if err != nil {
		return nil, err
	}
	activity, budget := kind == "activity", kind == "budget"
	switch {
	case !activity && in.By != "" && by != "category":
		return nil, toolError{"only the activity report has lines by label, payee or account"}
	case !activity && (in.Payee != "" || in.Note != ""):
		return nil, toolError{"payee and note filter only the activity report"}
	case budget && in.Account != "", kind == "netWorth" && (in.Category != "" || in.Label != ""):
		return nil, toolError{"category and label filter activity and budget, account activity and netWorth"}
	}

	spec := api.ReportSpec{Report: api.ReportKind(kind), Step: api.ReportStep(step)}
	if spec.From, err = reportDay(in.From, false); err != nil {
		return nil, err
	}
	if spec.To, err = reportDay(in.To, true); err != nil {
		return nil, err
	}
	// Which categories and accounts the names given mean.
	var only map[uuid.UUID]bool
	if strings.TrimSpace(in.Category) != "" || strings.TrimSpace(in.Label) != "" {
		only = map[uuid.UUID]bool{}
		prefix := ""
		if strings.TrimSpace(in.Category) != "" {
			c, err := findCategory(n, in.Category)
			if err != nil {
				return nil, err
			}
			prefix = n.path(&c)
		}
		for id := range n.categories {
			p := n.path(&id)
			under := prefix == "" || p == prefix || strings.HasPrefix(p, prefix+"/")
			label := strings.TrimSpace(in.Label)
			if under && (label == "" || slices.Contains(n.labels(id), label)) {
				only[id] = true
			}
		}
		if len(only) == 0 {
			return nil, toolError{"no category is like that: call list_categories for their paths and labels"}
		}
	}
	var account *api.Account
	if strings.TrimSpace(in.Account) != "" {
		list := make([]api.Account, 0, len(n.accounts))
		for _, a := range n.accounts {
			list = append(list, a)
		}
		a, err := findAccount(list, in.Account)
		if err != nil {
			return nil, err
		}
		account = &a
	}
	// An allocation is the whole envelope's: part of one brings all of it.
	var envelopes map[uuid.UUID]bool
	if budget && only != nil {
		envelopes = map[uuid.UUID]bool{}
		for id := range only {
			envelopes[n.envelope(id)] = true
		}
	}
	payees := map[uuid.UUID]string{}
	if activity {
		spec.Filter = &api.ReportFilter{}
		if only != nil {
			ids := make([]uuid.UUID, 0, len(only))
			for id := range only {
				ids = append(ids, id)
			}
			spec.Filter.CategoryIds = &ids
		}
		if account != nil {
			spec.Filter.AccountIds = &[]uuid.UUID{account.Id}
		}
		if t := strings.TrimSpace(in.Payee); t != "" {
			spec.Filter.Payees = &[]string{t}
		}
		if t := strings.TrimSpace(in.Note); t != "" {
			spec.Filter.Notes = &[]string{t}
		}
		switch by {
		case "payee":
			spec.By = new(api.ReportByPayee)
			var list []api.Payee
			if err := m.get(ctx, "/budgets/"+b.Id.String()+"/payees", nil, &list); err != nil {
				return nil, err
			}
			for _, p := range list {
				payees[p.Id] = p.Name
			}
		case "account":
			spec.By = new(api.ReportByAccount)
		}
	}
	var r api.Report
	if err := m.call(ctx, "POST", "/budgets/"+b.Id.String()+"/report", nil, spec, &r); err != nil {
		return nil, err
	}

	// What a row is called: the lines it counts in (several labels, none).
	called := func(row api.ReportRow) []string {
		if row.Id == nil {
			return []string{"(no payee)"}
		}
		id := *row.Id
		switch {
		case kind == "netWorth" || by == "account":
			return []string{n.account(id)}
		case by == "payee":
			return []string{payees[id]}
		case budget:
			id = n.envelope(id)
			return []string{n.path(&id)}
		case by == "label":
			if labels := n.labels(id); len(labels) > 0 {
				return labels
			}
			return []string{"(no label)"}
		}
		return []string{n.path(&id)}
	}
	size := len(r.Periods)
	lines := map[string]*reportLineOut{}
	order := []*reportLineOut{}
	income, spending, net, allocated := make([]int64, size), make([]int64, size), make([]int64, size), make([]int64, size)
	for _, row := range r.Rows {
		if account != nil && kind == "netWorth" && *row.Id != account.Id {
			continue
		}
		if envelopes != nil && !envelopes[n.envelope(*row.Id)] {
			continue
		}
		rowKind := ""
		if row.Kind != nil {
			rowKind = string(*row.Kind)
		}
		for i, a := range row.Amounts {
			net[i] += a
			if rowKind == string(api.CategoryKindIncome) {
				income[i] += a
			} else {
				spending[i] -= a
			}
			if row.Allocated != nil {
				allocated[i] += (*row.Allocated)[i]
			}
		}
		for _, name := range called(row) {
			l := lines[rowKind+"/"+name]
			if l == nil {
				l = &reportLineOut{Name: name, Kind: rowKind, Amounts: make([]int64, size)}
				if budget {
					l.Allocated = make([]int64, size)
				}
				lines[rowKind+"/"+name] = l
				order = append(order, l)
			}
			for i, a := range row.Amounts {
				l.Amounts[i] += a
				if row.Allocated != nil {
					l.Allocated[i] += (*row.Allocated)[i]
				}
			}
		}
	}
	for _, l := range order {
		if kind == "netWorth" {
			if size > 0 {
				l.Change = new(l.Amounts[size-1] - l.Amounts[0])
			}
			continue
		}
		var total int64
		for _, a := range l.Amounts {
			total += a
		}
		l.Total = &total
	}
	slices.SortFunc(order, func(a, b *reportLineOut) int {
		if a.Kind != b.Kind {
			return -strings.Compare(a.Kind, b.Kind) // income first
		}
		return strings.Compare(a.Name, b.Name)
	})
	out := map[string]any{
		"budget": b.Name, "currency": b.Currency, "minorUnits": b.MinorUnits, "report": kind,
		"periods": r.Periods, "lines": order,
	}
	switch kind {
	case "activity":
		out["income"], out["spending"], out["net"] = income, spending, net
	case "netWorth":
		out["netWorth"] = net
	case "budget":
		out["spending"], out["allocated"] = spending, allocated
	}
	return out, nil
}
