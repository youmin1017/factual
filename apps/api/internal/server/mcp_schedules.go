package server

// The connector's schedule tools (ADR-191): a schedule made or changed,
// schedules deleted, an occurrence skipped or posted now, each as the
// schedules page sends it (its batch, :skip, :post). Rules are RRULEs in
// the subset the page reads and writes (schedule-rule.ts), so the page
// shows them as it shows its own; the server checks them and refuses the
// schedules an account's settings keep (autopay, loans, instalments).

import (
	"context"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"factual/apps/api/internal/api"
)

type scheduleIn struct {
	BudgetID     string  `json:"budgetId,omitempty" jsonschema:"the budget's id from list_budgets; the caller's default budget when left out"`
	ID           string  `json:"id,omitempty" jsonschema:"a schedule's id (list_schedules) to change it; left out to make a new one"`
	Rule         string  `json:"rule,omitempty" jsonschema:"how it repeats, an iCalendar RRULE without DTSTART: FREQ (DAILY, WEEKLY, MONTHLY or YEARLY) with INTERVAL, BYDAY (MO..SU, or 1MO, -1FR in a month), BYMONTHDAY (1..31, -1 the last day), BYMONTH, and COUNT or UNTIL=YYYYMMDD. E.g. FREQ=MONTHLY;BYMONTHDAY=5 (每月 5 日), FREQ=WEEKLY;INTERVAL=2;BYDAY=FR (每 2 週五), FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=15. Required for a new schedule"`
	Start        string  `json:"start,omitempty" jsonschema:"the first date it may fall on, YYYY-MM-DD; today when left out for a new one. Occurrences due up to today are posted at once"`
	HolidayShift string  `json:"holidayShift,omitempty" jsonschema:"when it falls on a day off: none (the default for a new one), next (the next workday) or previous"`
	Account      string  `json:"account,omitempty" jsonschema:"the account it is posted to, by id or name; required for a new one"`
	Amount       *int64  `json:"amount,omitempty" jsonschema:"each occurrence's change in the account's balance, minor units: negative for a bill, positive for income; required for a new one"`
	Payee        *string `json:"payee,omitempty" jsonschema:"whom it is paid to or from; left out for a transfer"`
	Category     *string `json:"category,omitempty" jsonschema:"its category by path or name (needed on an on-budget account unless it is a transfer between on-budget accounts)"`
	TransferTo   *string `json:"transferTo,omitempty" jsonschema:"for a transfer, the other account by id or name (empty to make it no transfer)"`
	Note         *string `json:"note,omitempty"`
	Estimate     *bool   `json:"estimate,omitempty" jsonschema:"the amount is a guess (a bill that varies): posted transactions are marked for review"`
	BudgetMode   string  `json:"budgetMode,omitempty" jsonschema:"how it counts in its envelope's target: full (the default: the month it falls in), spread (set aside over the months before it) or none"`
	Paused       *bool   `json:"paused,omitempty" jsonschema:"paused schedules post nothing"`
}

type scheduleIDsIn struct {
	BudgetID string   `json:"budgetId,omitempty" jsonschema:"the budget's id from list_budgets; the caller's default budget when left out"`
	IDs      []string `json:"ids" jsonschema:"the schedules' ids (list_schedules)"`
}

type occurrenceIn struct {
	BudgetID   string `json:"budgetId,omitempty" jsonschema:"the budget's id from list_budgets; the caller's default budget when left out"`
	ID         string `json:"id" jsonschema:"the schedule's id (list_schedules or list_upcoming)"`
	Occurrence string `json:"occurrence" jsonschema:"the occurrence's date as the rule gives it (occurrence in list_upcoming), YYYY-MM-DD"`
}

func addScheduleTools(srv *mcp.Server, m *mcpCaller) {
	writes := func(name, title, description string, destructive bool) *mcp.Tool {
		return &mcp.Tool{Name: name, Title: title, Description: description, Annotations: &mcp.ToolAnnotations{
			DestructiveHint: &destructive, OpenWorldHint: new(false),
		}}
	}
	mcp.AddTool(srv, writes("save_schedule", "Make or change a schedule",
		"Make a schedule (a recurring bill, income or transfer that posts itself) or change one: its rule, start, account, payee, category or transfer, amount, note, whether the amount is an estimate, how it counts in its envelope's target, paused. Changing one, what is left out stays. Schedules kept by an account's settings (a card's autopay, a loan's payments, instalments) cannot be changed here. Returns the schedule with its next date.", false),
		answer(m.saveSchedule))
	mcp.AddTool(srv, writes("delete_schedules", "Delete schedules",
		"Delete schedules by id; what they posted stays. All are deleted or none.", true),
		answer(m.deleteSchedules))
	mcp.AddTool(srv, writes("skip_occurrence", "Skip an occurrence",
		"Skip one occurrence of a schedule (it will not post), e.g. a month a bill does not come. One autopay payment for several cards is skipped whole, every card in its entries.", false),
		answer(m.skipOccurrence))
	mcp.AddTool(srv, writes("post_occurrence", "Post an occurrence now",
		"Post one upcoming occurrence of a schedule now, as it is, before its date comes. One paid with another amount or on another day is recorded with add_transactions instead (scheduleId and occurrence).", false),
		answer(m.postOccurrence))
}

// ---------- reading schedules with names

type scheduleOut struct {
	ID           uuid.UUID `json:"id"`
	Rule         string    `json:"rule"`
	Start        string    `json:"start"`
	HolidayShift string    `json:"holidayShift"`
	Account      string    `json:"account"`
	TransferTo   string    `json:"transferTo,omitempty"`
	Category     string    `json:"category,omitempty"`
	Payee        string    `json:"payee,omitempty"`
	Note         string    `json:"note,omitempty"`
	Amount       int64     `json:"amount"`
	Estimate     bool      `json:"estimate,omitempty"`
	BudgetMode   string    `json:"budgetMode"`
	Paused       bool      `json:"paused,omitempty"`
	Next         string    `json:"nextDate,omitempty"`
	Skips        []string  `json:"skipped,omitempty"`
	Managed      string    `json:"keptBy,omitempty"`
}

var shiftNames = map[api.HolidayShift]string{api.NoShift: "none", api.NextWorkday: "next", api.PrevWorkday: "previous"}

var modeNames = map[api.BudgetMode]string{
	api.BudgetModeFull: "full", api.BudgetModeSpread: "spread", api.BudgetModeNotBudgeted: "none",
}

func (n names) scheduleOut(s api.Schedule) scheduleOut {
	out := scheduleOut{
		ID: s.Id, Rule: s.Rule, Start: s.Start.String(), HolidayShift: shiftNames[s.HolidayShift],
		Account: n.account(s.AccountId), Category: n.path(s.CategoryId), Payee: s.Payee, Note: s.Note,
		Amount: s.Amount, Estimate: s.Estimate, BudgetMode: modeNames[s.BudgetMode], Paused: s.Paused,
	}
	if s.TransferAccountId != nil {
		out.TransferTo = n.account(*s.TransferAccountId)
	}
	if s.NextDate != nil {
		out.Next = s.NextDate.String()
	}
	for _, d := range s.Skips {
		out.Skips = append(out.Skips, d.String())
	}
	if s.Managed != nil {
		out.Managed = map[api.ScheduleManagedKind]string{
			api.ScheduleManagedKindAutopay: "a card's autopay", api.ScheduleManagedKindLoan: "a loan's payments",
			api.ScheduleManagedKindInstallment: "an instalment plan",
		}[s.Managed.Kind]
	}
	return out
}

func (m *mcpCaller) schedules(ctx context.Context, in budgetIn) (any, error) {
	b, err := m.budget(ctx, in.BudgetID)
	if err != nil {
		return nil, err
	}
	var list []api.Schedule
	if err := m.get(ctx, "/budgets/"+b.Id.String()+"/schedules", nil, &list); err != nil {
		return nil, err
	}
	n, err := m.names(ctx, b.Id)
	if err != nil {
		return nil, err
	}
	out := make([]scheduleOut, 0, len(list))
	for _, s := range list {
		out = append(out, n.scheduleOut(s))
	}
	return map[string]any{"minorUnits": b.MinorUnits, "schedules": out}, nil
}

// ---------- writing

// checkScheduleRule says what in an RRULE the schedules page could not read
// back (readRRule in schedule-rule.ts), or "".
func checkScheduleRule(rule string) string {
	freq := false
	parts := strings.Split(rule, ";")
	for _, part := range parts {
		key, value, _ := strings.Cut(part, "=")
		ints := func(lo, hi int, minus bool) bool {
			for v := range strings.SplitSeq(value, ",") {
				n, err := strconv.Atoi(v)
				if err != nil || n > hi || (n < lo && (!minus || n != -1)) {
					return false
				}
			}
			return value != ""
		}
		switch key {
		case "FREQ":
			if !slices.Contains([]string{"DAILY", "WEEKLY", "MONTHLY", "YEARLY"}, value) {
				return "FREQ is DAILY, WEEKLY, MONTHLY or YEARLY"
			}
			freq = true
		case "INTERVAL":
			if !ints(1, 999, false) {
				return "INTERVAL is a number from 1"
			}
		case "BYMONTH":
			if !ints(1, 12, false) {
				return "BYMONTH is 1 to 12"
			}
		case "BYMONTHDAY":
			if !ints(1, 31, true) {
				return "BYMONTHDAY is 1 to 31, or -1 for the last day"
			}
		case "BYDAY":
			for v := range strings.SplitSeq(value, ",") {
				day := strings.TrimLeft(v, "-0123456789")
				if !slices.Contains([]string{"MO", "TU", "WE", "TH", "FR", "SA", "SU"}, day) {
					return "BYDAY is MO, TU, WE, TH, FR, SA or SU, with an ordinal in a month (1MO, -1FR)"
				}
				if n := strings.TrimSuffix(v, day); n != "" {
					if k, err := strconv.Atoi(n); err != nil || k < -5 || k > 5 || k == 0 {
						return "a BYDAY ordinal is 1 to 5 or -1 to -5"
					}
				}
			}
		case "COUNT":
			if !ints(1, 9999, false) {
				return "COUNT is a number from 1"
			}
		case "UNTIL":
			if _, err := time.Parse("20060102", value[:min(8, len(value))]); err != nil {
				return "UNTIL is YYYYMMDD"
			}
		case "BYSETPOS":
			if value != "-1" || !strings.Contains(rule, "BYMONTHDAY=28,") {
				return "BYSETPOS is only used as BYMONTHDAY=28,29,30;BYSETPOS=-1 (the 30th, or the month's last day)"
			}
		default:
			return fmt.Sprintf("%s is not used here", key)
		}
	}
	if !freq {
		return "a rule needs FREQ"
	}
	return ""
}

func (m *mcpCaller) saveSchedule(ctx context.Context, in scheduleIn) (any, error) {
	b, err := m.budget(ctx, in.BudgetID)
	if err != nil {
		return nil, err
	}
	base := "/budgets/" + b.Id.String()
	n, err := m.names(ctx, b.Id)
	if err != nil {
		return nil, err
	}
	var s api.ScheduleInput
	if in.ID != "" {
		id, err := parseID(in.ID, "schedule")
		if err != nil {
			return nil, err
		}
		var list []api.Schedule
		if err := m.get(ctx, base+"/schedules", nil, &list); err != nil {
			return nil, err
		}
		i := slices.IndexFunc(list, func(x api.Schedule) bool { return x.Id == id })
		if i < 0 {
			return nil, toolError{"no such schedule in this budget: call list_schedules for the ids"}
		}
		old := list[i]
		if old.Managed != nil {
			return nil, toolError{"this schedule is kept by " + n.scheduleOut(old).Managed + ": change it in the account's settings or from its purchase"}
		}
		s = api.ScheduleInput{
			Id: old.Id, Source: old.Source, Rule: old.Rule, Start: old.Start, HolidayShift: old.HolidayShift,
			Payee: old.Payee, Note: old.Note, AccountId: old.AccountId, TransferAccountId: old.TransferAccountId,
			CategoryId: old.CategoryId, Amount: old.Amount, Estimate: old.Estimate, BudgetMode: old.BudgetMode,
			Paused: old.Paused,
		}
	} else {
		switch {
		case in.Rule == "":
			return nil, toolError{"a new schedule needs its rule"}
		case in.Account == "":
			return nil, toolError{"a new schedule needs its account"}
		case in.Amount == nil:
			return nil, toolError{"a new schedule needs its amount"}
		}
		s = api.ScheduleInput{
			Id: uuid.New(), Start: openapi_types.Date{Time: today()}, HolidayShift: api.NoShift,
			BudgetMode: api.BudgetModeFull,
		}
	}

	if in.Rule != "" {
		rule := strings.ToUpper(strings.TrimPrefix(strings.TrimSpace(in.Rule), "RRULE:"))
		if why := checkScheduleRule(rule); why != "" {
			return nil, toolError{"the rule: " + why}
		}
		// The page shows rules from the RRULE (describeRRule); what it was
		// typed as is only kept.
		s.Rule, s.Source = rule, ""
	}
	if in.Start != "" {
		if s.Start, err = parseDate(in.Start); err != nil {
			return nil, err
		}
	}
	if in.HolidayShift != "" {
		shift, ok := map[string]api.HolidayShift{"none": api.NoShift, "next": api.NextWorkday, "previous": api.PrevWorkday}[in.HolidayShift]
		if !ok {
			return nil, toolError{"holidayShift is none, next or previous"}
		}
		s.HolidayShift = shift
	}
	if in.BudgetMode != "" {
		mode, ok := map[string]api.BudgetMode{"full": api.BudgetModeFull, "spread": api.BudgetModeSpread, "none": api.BudgetModeNotBudgeted}[in.BudgetMode]
		if !ok {
			return nil, toolError{"budgetMode is full, spread or none"}
		}
		s.BudgetMode = mode
	}
	if in.Account != "" {
		a, err := n.findAccount(in.Account)
		if err != nil {
			return nil, err
		}
		s.AccountId = a.Id
	}
	if in.TransferTo != nil {
		if strings.TrimSpace(*in.TransferTo) == "" {
			s.TransferAccountId = nil
		} else {
			o, err := n.findAccount(*in.TransferTo)
			if err != nil {
				return nil, err
			}
			s.TransferAccountId = &o.Id
			s.Payee = ""
		}
	}
	if in.Category != nil {
		if strings.TrimSpace(*in.Category) == "" {
			s.CategoryId = nil
		} else {
			c, err := findCategory(n, *in.Category)
			if err != nil {
				return nil, err
			}
			s.CategoryId = &c
		}
	}
	if in.Payee != nil && s.TransferAccountId == nil {
		s.Payee = strings.TrimSpace(*in.Payee)
	}
	if in.Note != nil {
		s.Note = strings.TrimSpace(*in.Note)
	}
	if in.Amount != nil {
		s.Amount = *in.Amount
	}
	if in.Estimate != nil {
		s.Estimate = *in.Estimate
	}
	if in.Paused != nil {
		s.Paused = *in.Paused
	}
	// A transfer between two accounts on the same side of the budget has
	// no category, as the page's lines have none (lineCategoryMode).
	if s.TransferAccountId != nil {
		a, o := n.accounts[s.AccountId], n.accounts[*s.TransferAccountId]
		if a.OnBudget == o.OnBudget {
			s.CategoryId = nil
		}
	} else if a := n.accounts[s.AccountId]; !a.OnBudget {
		s.CategoryId = nil
	} else if s.CategoryId == nil {
		return nil, toolError{"a schedule on an on-budget account needs a category: call list_categories for their paths"}
	}

	var saved api.ScheduleBatchSaved
	batch := api.ScheduleBatch{Upserts: []api.ScheduleInput{s}, Deletes: []uuid.UUID{}}
	if err := m.call(ctx, "POST", base+"/schedules/batch", nil, batch, &saved); err != nil {
		return nil, err
	}
	var list []api.Schedule
	if err := m.get(ctx, base+"/schedules", nil, &list); err != nil {
		return nil, err
	}
	out := map[string]any{"minorUnits": b.MinorUnits, "postedNow": saved.Posted}
	if i := slices.IndexFunc(list, func(x api.Schedule) bool { return x.Id == s.Id }); i >= 0 {
		out["schedule"] = n.scheduleOut(list[i])
	}
	return out, nil
}

func (m *mcpCaller) deleteSchedules(ctx context.Context, in scheduleIDsIn) (any, error) {
	if len(in.IDs) == 0 {
		return nil, toolError{"give the ids of the schedules to delete"}
	}
	b, err := m.budget(ctx, in.BudgetID)
	if err != nil {
		return nil, err
	}
	base := "/budgets/" + b.Id.String()
	var list []api.Schedule
	if err := m.get(ctx, base+"/schedules", nil, &list); err != nil {
		return nil, err
	}
	batch := api.ScheduleBatch{Upserts: []api.ScheduleInput{}}
	for _, text := range in.IDs {
		id, err := parseID(text, "schedule")
		if err != nil {
			return nil, err
		}
		if !slices.ContainsFunc(list, func(x api.Schedule) bool { return x.Id == id }) {
			return nil, toolError{fmt.Sprintf("no schedule %s in this budget: nothing was deleted", id)}
		}
		batch.Deletes = append(batch.Deletes, id)
	}
	if err := m.call(ctx, "POST", base+"/schedules/batch", nil, batch, nil); err != nil {
		return nil, err
	}
	return map[string]any{"deleted": len(batch.Deletes)}, nil
}

// occurrence resolves an occurrence tool's budget, schedule and date.
func (m *mcpCaller) occurrence(ctx context.Context, in occurrenceIn) (string, api.OccurrenceRef, error) {
	b, err := m.budget(ctx, in.BudgetID)
	if err != nil {
		return "", api.OccurrenceRef{}, err
	}
	id, err := parseID(in.ID, "schedule")
	if err != nil {
		return "", api.OccurrenceRef{}, err
	}
	if strings.TrimSpace(in.Occurrence) == "" {
		return "", api.OccurrenceRef{}, toolError{"give the occurrence's date (occurrence in list_upcoming)"}
	}
	date, err := parseDate(in.Occurrence)
	if err != nil {
		return "", api.OccurrenceRef{}, err
	}
	return "/budgets/" + b.Id.String() + "/schedules/" + id.String(), api.OccurrenceRef{Occurrence: date}, nil
}

func (m *mcpCaller) skipOccurrence(ctx context.Context, in occurrenceIn) (any, error) {
	path, ref, err := m.occurrence(ctx, in)
	if err != nil {
		return nil, err
	}
	skip := api.OccurrenceSkip{Occurrence: ref.Occurrence, Together: new(true)}
	if err := m.call(ctx, "POST", path+"/skips", nil, skip, nil); err != nil {
		return nil, err
	}
	return map[string]any{"skipped": ref.Occurrence.String()}, nil
}

func (m *mcpCaller) postOccurrence(ctx context.Context, in occurrenceIn) (any, error) {
	path, ref, err := m.occurrence(ctx, in)
	if err != nil {
		return nil, err
	}
	var posted api.Posted
	if err := m.call(ctx, "POST", path+"/post", nil, ref, &posted); err != nil {
		return nil, err
	}
	return map[string]any{"posted": ref.Occurrence.String(), "transactionId": posted.TransactionId}, nil
}
