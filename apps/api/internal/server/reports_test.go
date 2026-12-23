package server

import (
	"net/http"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"factual/apps/api/internal/api"
)

// Integration tests of the reports (ADR-238): sums per period, by category,
// payee and account; the filter as the register reads it; net worth and the
// budget against what was spent.

func onDay(y int, m time.Month, d int) openapi_types.Date {
	return openapi_types.Date{Time: time.Date(y, m, d, 0, 0, 0, 0, time.UTC)}
}

func runReport(t *testing.T, b *browser, budget api.Budget, spec api.ReportSpec) (api.Report, map[string][]int64) {
	t.Helper()
	rec := b.do(http.MethodPost, budgetPath(budget, "/report"), spec)
	wantStatus(t, rec, http.StatusOK)
	var out api.Report
	decode(t, rec, &out)
	byID := map[string][]int64{}
	for _, r := range out.Rows {
		key := ""
		if r.Id != nil {
			key = r.Id.String()
		}
		if r.Kind != nil && *r.Kind == api.CategoryKindIncome {
			key = "income:" + key
		}
		byID[key] = r.Amounts
	}
	return out, byID
}

type reportFixture struct {
	ledgerFixture
	eatOut, salary api.Category
}

// newReportFixture records October to January around the bank's opening of
// 50,000 on 11/1 (testToday is 2026-11-20).
func newReportFixture(t *testing.T, admin *browser) reportFixture {
	t.Helper()
	f := reportFixture{ledgerFixture: newLedgerFixture(t, admin)}
	mk := func(parent *uuid.UUID, name string, kind api.CategoryKind) api.Category {
		rec := createCategory(t, admin, f.budget, parent, name, kind)
		wantStatus(t, rec, http.StatusCreated)
		var c api.Category
		decode(t, rec, &c)
		return c
	}
	f.eatOut = mk(&f.food.Id, "外食", api.CategoryKindExpense)
	f.salary = mk(nil, "薪資", api.CategoryKindIncome)
	shop, bistro := "全聯", "100%_餐酒館"
	note, memo := "聚餐", "蛋糕"
	split := entry(f.card.Id, &f.eatOut.Id, -300)
	split.Memo = memo
	wantStatus(t, save(admin, f.budget, []api.TransactionInput{
		// History: the bank's opening on 11/1 holds it.
		{Id: uuid.New(), Date: onDay(2026, 10, 20), Payee: shop, Entries: []api.EntryInput{entry(f.bank.Id, &f.food.Id, -500)}},
		{Id: uuid.New(), Date: day(3), Payee: shop, Entries: []api.EntryInput{entry(f.bank.Id, &f.food.Id, -1200)}},
		{Id: uuid.New(), Date: day(5), Payee: bistro, Note: note, Entries: []api.EntryInput{entry(f.card.Id, &f.food.Id, -100), split}},
		{Id: uuid.New(), Date: day(25), Entries: []api.EntryInput{entry(f.bank.Id, &f.salary.Id, 40000)}},
		{Id: uuid.New(), Date: day(28), Entries: []api.EntryInput{entry(f.bank.Id, nil, -400), entry(f.card.Id, nil, 400)}},
		{Id: uuid.New(), Date: onDay(2027, 1, 10), Entries: []api.EntryInput{entry(f.card.Id, &f.eatOut.Id, -700)}},
	}), http.StatusOK)
	return f
}

func TestReportActivity(t *testing.T) {
	hs := newHarness(t)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	f := newReportFixture(t, admin)
	month := api.ReportSpec{Report: api.ReportKindActivity, Step: api.ReportStepMonth}

	// Every record: from the opening's month (October is history) to the
	// last record, the empty month between them included. The opening is
	// not income.
	r, by := runReport(t, admin, f.budget, month)
	if len(r.Periods) != 3 || r.Periods[0].From != onDay(2026, 11, 1) || r.Periods[0].To != onDay(2026, 11, 30) || r.Periods[2].To != onDay(2027, 1, 31) {
		t.Fatalf("periods = %+v", r.Periods)
	}
	if len(r.Rows) != 3 ||
		!slices.Equal(by[f.food.Id.String()], []int64{-1300, 0, 0}) ||
		!slices.Equal(by[f.eatOut.Id.String()], []int64{-300, 0, -700}) ||
		!slices.Equal(by["income:"+f.salary.Id.String()], []int64{40000, 0, 0}) {
		t.Fatalf("rows = %+v", by)
	}

	// A range cuts the first and the last period; what is after it is not counted.
	from, to := onDay(2026, 11, 4), onDay(2027, 1, 9)
	ranged := month
	ranged.From, ranged.To = &from, &to
	r, by = runReport(t, admin, f.budget, ranged)
	if len(r.Periods) != 3 || r.Periods[0].From != from || r.Periods[2].To != to || !slices.Equal(by[f.food.Id.String()], []int64{-100, 0, 0}) ||
		!slices.Equal(by[f.eatOut.Id.String()], []int64{-300, 0, 0}) {
		t.Fatalf("ranged = %+v %+v", r.Periods, by)
	}

	// Quarters and years.
	quarter := month
	quarter.Step = api.ReportStepQuarter
	r, by = runReport(t, admin, f.budget, quarter)
	if len(r.Periods) != 2 || r.Periods[0].From != onDay(2026, 10, 1) || !slices.Equal(by[f.eatOut.Id.String()], []int64{-300, -700}) {
		t.Fatalf("quarters = %+v %+v", r.Periods, by)
	}
	year := month
	year.Step = api.ReportStepYear
	if r, _ = runReport(t, admin, f.budget, year); len(r.Periods) != 2 || r.Periods[1].From != onDay(2027, 1, 1) {
		t.Fatalf("years = %+v", r.Periods)
	}

	// By payee (the ones without have a line of their own) and by account.
	payee := month
	payee.By = new(api.ReportByPayee)
	r, by = runReport(t, admin, f.budget, payee)
	if len(r.Rows) != 4 || !slices.Equal(by[""], []int64{0, 0, -700}) || !slices.Equal(by["income:"], []int64{40000, 0, 0}) {
		t.Fatalf("payees = %+v", by)
	}
	account := month
	account.By = new(api.ReportByAccount)
	if _, by = runReport(t, admin, f.budget, account); !slices.Equal(by[f.card.Id.String()], []int64{-400, 0, -700}) || !slices.Equal(by[f.bank.Id.String()], []int64{-1200, 0, 0}) {
		t.Fatalf("accounts = %+v", by)
	}

	// Nothing recorded in the range: no columns.
	from, to = onDay(2020, 1, 1), onDay(2020, 12, 31)
	if r, _ = runReport(t, admin, f.budget, ranged); len(r.Periods) != 0 || len(r.Rows) != 0 {
		t.Fatalf("before everything = %+v", r)
	}
	from = onDay(2027, 1, 1)
	wantError(t, admin.do(http.MethodPost, budgetPath(f.budget, "/report"), ranged), http.StatusBadRequest, "report_range")

	// Strangers see nothing.
	wantStatus(t, hs.browser().do(http.MethodPost, budgetPath(f.budget, "/report"), month), http.StatusUnauthorized)
}

// The filter counts what the register's own filter counts (`matcher`).
func TestReportFilter(t *testing.T) {
	hs := newHarness(t)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	f := newReportFixture(t, admin)
	texts := func(s ...string) *[]string { return &s }
	ids := func(s ...uuid.UUID) *[]uuid.UUID {
		if s == nil {
			s = []uuid.UUID{}
		}
		return &s
	}
	amounts := func(a ...api.ReportAmount) *[]api.ReportAmount { return &a }
	cases := map[string]struct {
		filter               api.ReportFilter
		food, eatOut, salary int64
	}{
		"nothing asked":          {api.ReportFilter{}, -1300, -1000, 40000},
		"a category":             {api.ReportFilter{CategoryIds: ids(f.eatOut.Id)}, 0, -1000, 0},
		"no category named":      {api.ReportFilter{CategoryIds: ids()}, 0, 0, 0},
		"without a category":     {api.ReportFilter{NotCategoryIds: ids(f.eatOut.Id)}, -1200, 0, 40000},
		"an account":             {api.ReportFilter{AccountIds: ids(f.card.Id)}, -100, -1000, 0},
		"without an account":     {api.ReportFilter{NotAccountIds: ids(f.card.Id)}, -1200, 0, 40000},
		"both held by the entry": {api.ReportFilter{AccountIds: ids(f.bank.Id), CategoryIds: ids(f.eatOut.Id)}, 0, 0, 0},
		"a payee":                {api.ReportFilter{Payees: texts("全聯")}, -1200, 0, 0},
		"payees":                 {api.ReportFilter{Payees: texts("全聯", "餐酒")}, -1300, -300, 0},
		"signs are themselves":   {api.ReportFilter{Payees: texts("0%_餐")}, -100, -300, 0},
		"not a wildcard":         {api.ReportFilter{Payees: texts("%聯")}, 0, 0, 0},
		"without a payee":        {api.ReportFilter{NotPayees: texts("全聯")}, -100, -1000, 40000},
		"a note":                 {api.ReportFilter{Notes: texts("聚餐")}, -100, -300, 0},
		"a memo":                 {api.ReportFilter{Notes: texts("蛋糕")}, -100, -300, 0},
		"without a note":         {api.ReportFilter{NotNotes: texts("蛋糕")}, -1200, -700, 40000},
		"over an amount":         {api.ReportFilter{Amounts: amounts(api.ReportAmount{Min: new(int64(700))})}, -1200, -700, 40000},
		"a signed amount":        {api.ReportFilter{Amounts: amounts(api.ReportAmount{Max: new(int64(-300)), Signed: true})}, -1200, -1000, 0},
		"either amount":          {api.ReportFilter{Amounts: amounts(api.ReportAmount{Min: new(int64(100)), Max: new(int64(100))}, api.ReportAmount{Min: new(int64(700)), Max: new(int64(700))})}, -100, -700, 0},
		"without an amount":      {api.ReportFilter{NotAmounts: amounts(api.ReportAmount{Min: new(int64(300)), Max: new(int64(300))})}, -1200, -700, 40000},
		"a word":                 {api.ReportFilter{Words: texts("外食")}, -100, -1000, 0},
		"every word":             {api.ReportFilter{Words: texts("玉山", "餐酒")}, -100, -300, 0},
		"a word and not one":     {api.ReportFilter{Words: texts("飲食"), NotWords: texts("聚餐")}, -1200, -700, 0},
	}
	for name, c := range cases {
		_, by := runReport(t, admin, f.budget, api.ReportSpec{Report: api.ReportKindActivity, Step: api.ReportStepYear, Filter: &c.filter})
		sum := func(key string) (total int64) {
			for _, a := range by[key] {
				total += a
			}
			return total
		}
		if food, out, pay := sum(f.food.Id.String()), sum(f.eatOut.Id.String()), sum("income:"+f.salary.Id.String()); food != c.food || out != c.eatOut || pay != c.salary {
			t.Errorf("%s: %d %d %d, want %d %d %d", name, food, out, pay, c.food, c.eatOut, c.salary)
		}
	}
	wantError(t, admin.do(http.MethodPost, budgetPath(f.budget, "/report"),
		api.ReportSpec{Report: api.ReportKindNetWorth, Step: api.ReportStepYear, Filter: &api.ReportFilter{}}), http.StatusBadRequest, "report_filter")
}

func TestReportNetWorthAndBudget(t *testing.T) {
	hs := newHarness(t)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	f := newReportFixture(t, admin)

	// Balances at each month's end: the last ones are the accounts' own.
	r, by := runReport(t, admin, f.budget, api.ReportSpec{Report: api.ReportKindNetWorth, Step: api.ReportStepMonth})
	if len(r.Periods) != 3 || !slices.Equal(by[f.bank.Id.String()], []int64{88400, 88400, 88400}) ||
		!slices.Equal(by[f.card.Id.String()], []int64{0, 0, -700}) || !slices.Equal(by[f.loan.Id.String()], []int64{-600000, -600000, -600000}) {
		t.Fatalf("net worth = %+v %+v", r.Periods, by)
	}
	// A range starting later has the same balances; one ending inside a
	// month has that day's.
	from, to := onDay(2026, 12, 5), onDay(2027, 1, 9)
	if _, by = runReport(t, admin, f.budget, api.ReportSpec{Report: api.ReportKindNetWorth, Step: api.ReportStepMonth, From: &from, To: &to}); !slices.Equal(by[f.bank.Id.String()], []int64{88400, 88400}) || by[f.card.Id.String()] != nil {
		t.Fatalf("net worth from December = %+v", by)
	}

	// Allocations against spending, whole months; next month's allocation
	// brings its column.
	allocate(admin, f.budget, "2026-11", map[uuid.UUID]int64{f.food.Id: 3000})
	allocate(admin, f.budget, "2027-02", map[uuid.UUID]int64{f.food.Id: 500})
	from, to = onDay(2026, 11, 15), onDay(2027, 2, 10)
	r, by = runReport(t, admin, f.budget, api.ReportSpec{Report: api.ReportKindBudget, Step: api.ReportStepMonth, From: &from, To: &to})
	if len(r.Periods) != 4 || r.Periods[0].From != onDay(2026, 11, 1) || r.Periods[3].To != onDay(2027, 2, 28) || len(r.Rows) != 2 {
		t.Fatalf("budget = %+v", r)
	}
	for _, row := range r.Rows {
		want := []int64{0, 0, 0, 0}
		if *row.Id == f.food.Id {
			want = []int64{3000, 0, 0, 500}
		}
		if !slices.Equal(*row.Allocated, want) {
			t.Fatalf("allocated = %+v", *row.Allocated)
		}
	}
	if !slices.Equal(by[f.food.Id.String()], []int64{-1300, 0, 0, 0}) || !slices.Equal(by[f.eatOut.Id.String()], []int64{-300, 0, -700, 0}) {
		t.Fatalf("spent = %+v", by)
	}

	// Ten years of months at most.
	wantStatus(t, save(admin, f.budget, []api.TransactionInput{
		{Id: uuid.New(), Date: onDay(2037, 6, 1), Entries: []api.EntryInput{entry(f.bank.Id, &f.food.Id, -1)}},
	}), http.StatusOK)
	wantError(t, admin.do(http.MethodPost, budgetPath(f.budget, "/report"),
		api.ReportSpec{Report: api.ReportKindNetWorth, Step: api.ReportStepMonth}), http.StatusBadRequest, "report_too_long")
}

func TestMCPReport(t *testing.T) {
	hs := newHarness(t)
	srv := newTestServer(t, hs)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	f := newReportFixture(t, admin)
	allocate(admin, f.budget, "2026-11", map[uuid.UUID]int64{f.food.Id: 3000})
	_, token := newToken(t, admin, "唯讀", false)
	s, err := connect(t, srv, token)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()

	type out struct {
		Periods   []api.ReportPeriod `json:"periods"`
		Lines     []reportLineOut    `json:"lines"`
		Income    []int64            `json:"income"`
		Spending  []int64            `json:"spending"`
		Net       []int64            `json:"net"`
		NetWorth  []int64            `json:"netWorth"`
		Allocated []int64            `json:"allocated"`
	}
	var r out
	call(t, s, "get_report", map[string]any{"to": "2026-11"}, &r)
	if len(r.Periods) != 1 || r.Income[0] != 40000 || r.Spending[0] != 1600 || r.Net[0] != 38400 || len(r.Lines) != 3 ||
		r.Lines[0].Name != "薪資" || r.Lines[2].Name != "飲食/外食" || *r.Lines[2].Total != -300 {
		t.Fatalf("activity = %+v", r)
	}
	r = out{}
	call(t, s, "get_report", map[string]any{"by": "payee", "category": "外食", "step": "year"}, &r)
	if len(r.Periods) != 2 || len(r.Lines) != 2 || r.Spending[0] != 300 || r.Spending[1] != 700 {
		t.Fatalf("payees = %+v", r)
	}
	r = out{}
	call(t, s, "get_report", map[string]any{"report": "netWorth"}, &r)
	if len(r.Lines) != 3 || r.NetWorth[2] != 88400-700-600000 {
		t.Fatalf("net worth = %+v", r)
	}
	r = out{}
	call(t, s, "get_report", map[string]any{"report": "budget", "category": "飲食", "to": "2026-11"}, &r)
	if r.Allocated[0] != 3000 || r.Spending[0] != 1600 {
		t.Fatalf("budget = %+v", r)
	}
	// 外食 shares 飲食's budget: asking for it brings the whole envelope.
	wantStatus(t, admin.do(http.MethodPut, budgetPath(f.budget, "/categories/"+f.food.Id.String()),
		api.CategoryUpdate{Name: "飲食", Pooled: true}), http.StatusOK)
	r = out{}
	call(t, s, "get_report", map[string]any{"report": "budget", "category": "外食", "to": "2026-11"}, &r)
	if len(r.Lines) != 1 || r.Lines[0].Name != "飲食" || r.Allocated[0] != 3000 || r.Spending[0] != 1600 {
		t.Fatalf("a part of a budget = %+v", r)
	}
	if text, isErr := callText(t, s, "get_report", map[string]any{"report": "netWorth", "payee": "全聯"}); !isErr {
		t.Fatalf("a payee filters net worth: %q", text)
	}
}
