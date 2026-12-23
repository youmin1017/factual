package ledger

import (
	"context"
	"math"
	"strings"
	"time"

	"github.com/google/uuid"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"factual/apps/api/internal/api"
	"factual/apps/api/internal/domain/ledger/internal/db"
	"factual/apps/api/internal/shared/apperr"
)

// Reports (ADR-195, ADR-238): a specification summed here, so years of data
// do not travel. The browser reads the query (`src/lib/report.ts`) and sends
// what it names as ids; the connector sends the same specification.

// maxReportPeriods is how many columns a report may have: ten years of months.
const maxReportPeriods = 120

func (h *Handlers) RunReport(ctx context.Context, req api.RunReportRequestObject) (api.RunReportResponseObject, error) {
	spec := *req.Body
	if spec.Filter != nil && spec.Report != api.ReportKindActivity {
		return nil, apperr.BadRequest("report_filter", "only the activity report takes a filter")
	}
	if spec.From != nil && spec.To != nil && spec.To.Before(spec.From.Time) {
		return nil, apperr.BadRequest("report_range", "to is before from")
	}
	span, err := h.s.q.ReportSpan(ctx, db.ReportSpanParams{
		BudgetID: req.BudgetId, Today: h.s.today(), Allocations: spec.Report == api.ReportKindBudget,
	})
	if err != nil {
		return nil, err
	}
	periods := reportPeriods(spec, span.FirstDay, span.LastDay)
	if len(periods) > maxReportPeriods {
		return nil, apperr.BadRequest("report_too_long", "too many periods: use longer ones or fewer days")
	}
	t := newReportTable(spec.Step, periods)
	if len(periods) > 0 {
		switch spec.Report {
		case api.ReportKindActivity:
			err = h.s.reportActivity(ctx, req.BudgetId, spec, t)
		case api.ReportKindNetWorth:
			err = h.s.reportNetWorth(ctx, req.BudgetId, spec, t)
		case api.ReportKindBudget:
			err = h.s.reportBudget(ctx, req.BudgetId, spec, t)
		}
		if err != nil {
			return nil, err
		}
	}
	return api.RunReport200JSONResponse{Periods: t.periods, Rows: t.rows()}, nil
}

// reportActivity is what the categories moved, a line per category, payee
// or account.
func (s *Service) reportActivity(ctx context.Context, budgetID uuid.UUID, spec api.ReportSpec, t *reportTable) error {
	by := api.ReportByCategory
	if spec.By != nil {
		by = *spec.By
	}
	params := reportFilter(spec.Filter)
	params.BudgetID, params.By, params.Step = budgetID, string(by), string(spec.Step)
	params.FromDay, params.ToDay = t.from(), t.to()
	rows, err := s.q.SumReport(ctx, params)
	if err != nil {
		return err
	}
	for _, r := range rows {
		kind := api.CategoryKind(r.Kind)
		t.line(r.ID, &kind).Amounts[t.index(r.Period)] += r.Amount
	}
	return nil
}

// reportNetWorth is every account's balance at the end of each period.
func (s *Service) reportNetWorth(ctx context.Context, budgetID uuid.UUID, spec api.ReportSpec, t *reportTable) error {
	rows, err := s.q.SumReportBalances(ctx, db.SumReportBalancesParams{BudgetID: budgetID, Step: string(spec.Step), ToDay: t.to()})
	if err != nil {
		return err
	}
	for _, r := range rows {
		// What came before the first period is in all of them.
		line := t.line(r.AccountID, nil)
		for i := max(t.index(r.Period), 0); i < len(t.periods); i++ {
			line.Amounts[i] += r.Amount
		}
	}
	return nil
}

// reportBudget is what each expense category was allocated and moved.
func (s *Service) reportBudget(ctx context.Context, budgetID uuid.UUID, spec api.ReportSpec, t *reportTable) error {
	kind := api.CategoryKindExpense
	params := reportFilter(nil)
	params.BudgetID, params.By, params.Step = budgetID, string(api.ReportByCategory), string(spec.Step)
	params.FromDay, params.ToDay = t.from(), t.to()
	moved, err := s.q.SumReport(ctx, params)
	if err != nil {
		return err
	}
	allocated, err := s.q.SumReportAllocations(ctx, db.SumReportAllocationsParams{
		BudgetID: budgetID, Step: string(spec.Step), FromDay: t.from(), ToDay: t.to(),
	})
	if err != nil {
		return err
	}
	t.withAllocated = true
	for _, r := range moved {
		if r.Kind == db.CategoryKindExpense {
			t.line(r.ID, &kind).Amounts[t.index(r.Period)] += r.Amount
		}
	}
	for _, r := range allocated {
		(*t.line(r.CategoryID, &kind).Allocated)[t.index(r.Period)] += r.Amount
	}
	return nil
}

// ---------- periods

// stepStart is the first day of the month, quarter or year the day is in,
// as date_trunc has it.
func stepStart(step api.ReportStep, t time.Time) time.Time {
	switch step {
	case api.ReportStepYear:
		return time.Date(t.Year(), 1, 1, 0, 0, 0, 0, time.UTC)
	case api.ReportStepQuarter:
		return time.Date(t.Year(), (t.Month()-1)/3*3+1, 1, 0, 0, 0, 0, time.UTC)
	default:
		return monthStart(t)
	}
}

// stepNext is the first day of the period after the one starting on t.
func stepNext(step api.ReportStep, t time.Time) time.Time {
	switch step {
	case api.ReportStepYear:
		return t.AddDate(1, 0, 0)
	case api.ReportStepQuarter:
		return t.AddDate(0, 3, 0)
	default:
		return t.AddDate(0, 1, 0)
	}
}

// reportPeriods are the columns: the periods the days asked for touch, those
// with nothing recorded before or after them left out, the first and the
// last cut to the days asked for (whole months where allocations count). It
// stops one past the most a report may have.
func reportPeriods(spec api.ReportSpec, first, last time.Time) []api.ReportPeriod {
	from := stepStart(spec.Step, first)
	to := stepNext(spec.Step, stepStart(spec.Step, last)).AddDate(0, 0, -1)
	if spec.From != nil {
		asked := spec.From.Time
		if spec.Report == api.ReportKindBudget {
			asked = monthStart(asked)
		}
		from = later(from, asked)
	}
	if spec.To != nil {
		asked := spec.To.Time
		if spec.Report == api.ReportKindBudget {
			asked = monthStart(asked).AddDate(0, 1, -1)
		}
		if asked.Before(to) {
			to = asked
		}
	}
	out := []api.ReportPeriod{}
	for start := from; !start.After(to) && len(out) <= maxReportPeriods; {
		next := stepNext(spec.Step, stepStart(spec.Step, start))
		end := next.AddDate(0, 0, -1)
		if end.After(to) {
			end = to
		}
		out = append(out, api.ReportPeriod{From: openapi_types.Date{Time: start}, To: openapi_types.Date{Time: end}})
		start = next
	}
	return out
}

// ---------- lines

type reportKey struct {
	id   uuid.UUID
	kind api.CategoryKind
}

// reportTable gathers a report's lines, an amount per period.
type reportTable struct {
	periods []api.ReportPeriod
	starts  map[time.Time]int
	step    api.ReportStep
	order   []reportKey
	lines   map[reportKey]*api.ReportRow
	// withAllocated gives every line its allocations beside its amounts.
	withAllocated bool
}

func newReportTable(step api.ReportStep, periods []api.ReportPeriod) *reportTable {
	t := &reportTable{periods: periods, starts: map[time.Time]int{}, step: step, lines: map[reportKey]*api.ReportRow{}}
	for i, p := range periods {
		t.starts[stepStart(step, p.From.Time)] = i
	}
	return t
}

func (t *reportTable) from() time.Time { return t.periods[0].From.Time }
func (t *reportTable) to() time.Time   { return t.periods[len(t.periods)-1].To.Time }

// index is the period starting on the day, or -1 for one before the first.
func (t *reportTable) index(start time.Time) int {
	if i, ok := t.starts[day(start)]; ok {
		return i
	}
	return -1
}

// line is the line of an id (the zero UUID: none) and kind, made when new.
func (t *reportTable) line(id uuid.UUID, kind *api.CategoryKind) *api.ReportRow {
	key := reportKey{id: id}
	if kind != nil {
		key.kind = *kind
	}
	if l, ok := t.lines[key]; ok {
		return l
	}
	l := &api.ReportRow{Kind: kind, Amounts: make([]int64, len(t.periods))}
	if id != uuid.Nil {
		l.Id = &id
	}
	if t.withAllocated {
		allocated := make([]int64, len(t.periods))
		l.Allocated = &allocated
	}
	t.lines[key] = l
	t.order = append(t.order, key)
	return l
}

// rows are the lines with something in them.
func (t *reportTable) rows() []api.ReportRow {
	out := make([]api.ReportRow, 0, len(t.order))
	for _, key := range t.order {
		l := t.lines[key]
		some := false
		for i := range l.Amounts {
			some = some || l.Amounts[i] != 0 || (l.Allocated != nil && (*l.Allocated)[i] != 0)
		}
		if some {
			out = append(out, *l)
		}
	}
	return out
}

// ---------- the filter

// reportFilter is the filter as the query takes it; nil asks nothing.
func reportFilter(f *api.ReportFilter) db.SumReportParams {
	if f == nil {
		f = &api.ReportFilter{}
	}
	p := db.SumReportParams{
		// Left out is null, which asks nothing; empty names none.
		Categories: listed(f.CategoryIds), Accounts: listed(f.AccountIds),
		NotCategories: orEmpty(listed(f.NotCategoryIds)), NotAccounts: orEmpty(listed(f.NotAccountIds)),
		Payees: patterns("", f.Payees), NotPayees: patterns("", f.NotPayees),
		Notes: patterns("", f.Notes), NotNotes: patterns("", f.NotNotes),
		Words: append(patterns("+", f.Words), patterns("-", f.NotWords)...),
	}
	p.AmountMin, p.AmountMax, p.AmountSigned = amountRanges(f.Amounts)
	p.NotAmountMin, p.NotAmountMax, p.NotAmountSigned = amountRanges(f.NotAmounts)
	return p
}

// listed are the ids of a list: nil for one left out, never nil for one given.
func listed(ids *[]uuid.UUID) []uuid.UUID {
	if ids == nil {
		return nil
	}
	return append([]uuid.UUID{}, *ids...)
}

var likeEscaper = strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)

// patterns are the texts as LIKE patterns finding them anywhere, in lower
// case, each after a prefix.
func patterns(prefix string, texts *[]string) []string {
	out := []string{}
	if texts == nil {
		return out
	}
	for _, t := range *texts {
		out = append(out, prefix+"%"+likeEscaper.Replace(strings.ToLower(t))+"%")
	}
	return out
}

func amountRanges(ranges *[]api.ReportAmount) (from, to []int64, signed []bool) {
	from, to, signed = []int64{}, []int64{}, []bool{}
	if ranges == nil {
		return from, to, signed
	}
	for _, r := range *ranges {
		lo, hi := int64(math.MinInt64), int64(math.MaxInt64)
		if r.Min != nil {
			lo = *r.Min
		}
		if r.Max != nil {
			hi = *r.Max
		}
		from, to, signed = append(from, lo), append(to, hi), append(signed, r.Signed)
	}
	return from, to, signed
}
