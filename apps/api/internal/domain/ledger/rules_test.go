package ledger

import (
	"testing"
	"time"

	"factual/apps/api/internal/domain/ledger/internal/db"
)

func d(y int, m time.Month, dd int) time.Time { return time.Date(y, m, dd, 0, 0, 0, 0, time.UTC) }

func mustRule(t *testing.T, text string, start time.Time, shift db.HolidayShift, off func(time.Time) bool) rule {
	t.Helper()
	rr, err := parseRule(text, start)
	if err != nil {
		t.Fatalf("parseRule(%q): %v", text, err)
	}
	if off == nil {
		off = weekend
	}
	return rule{rr: rr, shift: shift, off: off}
}

func TestParseRuleRejects(t *testing.T) {
	for _, text := range []string{
		"", "FREQ=HOURLY", "FREQ=DAILY;BYHOUR=3", "nonsense", "FREQ=MONTHLY;BYMONTHDAY=40",
		"FREQ=MONTHLY;BYMONTHDAY=5;X-AFTER=0", "FREQ=MONTHLY;BYMONTHDAY=5;X-AFTER=61",
		"FREQ=MONTHLY;BYMONTHDAY=5;X-AFTER=3;X-AFTER=4", "FREQ=MONTHLY;BYMONTHDAY=5;X-AFTER=x",
	} {
		if _, err := parseRule(text, d(2026, 11, 1)); err == nil {
			t.Errorf("parseRule(%q) accepted", text)
		}
	}
}

func TestShiftOffDaysOff(t *testing.T) {
	newYear := func(t time.Time) bool { return weekend(t) || t.Equal(d(2027, 1, 1)) }
	next := mustRule(t, "FREQ=MONTHLY;BYMONTHDAY=1", d(2026, 11, 1), db.HolidayShiftNextWorkday, newYear)
	got := next.between(d(2026, 11, 1), d(2027, 1, 31))
	want := []occurrence{
		{Nominal: d(2026, 11, 1), Date: d(2026, 11, 2)}, // Sunday
		{Nominal: d(2026, 12, 1), Date: d(2026, 12, 1)},
		{Nominal: d(2027, 1, 1), Date: d(2027, 1, 4)}, // a holiday, then the weekend
	}
	if len(got) != len(want) {
		t.Fatalf("between = %v, want %v", got, want)
	}
	for i := range want {
		if !got[i].Nominal.Equal(want[i].Nominal) || !got[i].Date.Equal(want[i].Date) {
			t.Errorf("occurrence %d = %v, want %v", i, got[i], want[i])
		}
	}

	// Moving back crosses into the previous month, and so does the month
	// the money is asked for.
	prev := mustRule(t, "FREQ=MONTHLY;BYMONTHDAY=1", d(2026, 10, 1), db.HolidayShiftPrevWorkday, nil)
	got = prev.between(d(2026, 10, 1), d(2026, 10, 31))
	if len(got) != 2 || !got[1].Date.Equal(d(2026, 10, 30)) {
		t.Fatalf("October = %v, want Oct 1 and Nov 1 moved to Oct 30", got)
	}
	in := targetInput{rule: prev, mode: db.BudgetModeFull, amount: 100}
	if s := monthShare(in, d(2026, 10, 1)); s != 200 {
		t.Errorf("October full = %d, want 200", s)
	}
	if s := monthShare(in, d(2026, 11, 1)); s != 0 {
		t.Errorf("November full = %d, want 0", s)
	}
}

func TestNextSkipsPostedAndSkipped(t *testing.T) {
	r := mustRule(t, "FREQ=MONTHLY;BYMONTHDAY=5", d(2026, 11, 5), db.HolidayShiftNone, nil)
	posted := map[time.Time]bool{d(2026, 11, 5): true}
	skipped := map[time.Time]bool{d(2026, 12, 5): true}
	o, ok := r.next(d(2026, 11, 1), posted, skipped)
	if !ok || !o.Nominal.Equal(d(2027, 1, 5)) {
		t.Fatalf("next = %v %v, want 2027-01-05", o, ok)
	}
	ended := mustRule(t, "FREQ=MONTHLY;BYMONTHDAY=5;COUNT=1", d(2026, 11, 5), db.HolidayShiftNone, nil)
	if _, ok := ended.next(d(2026, 11, 6), nil, nil); ok {
		t.Fatal("a rule with one occurrence has none after it")
	}
	if !r.isOccurrence(d(2027, 2, 5)) || r.isOccurrence(d(2027, 2, 6)) {
		t.Fatal("isOccurrence")
	}
}

func TestFullCountsEveryOccurrenceInTheMonth(t *testing.T) {
	weekly := mustRule(t, "FREQ=WEEKLY;BYDAY=MO", d(2026, 11, 1), db.HolidayShiftNone, nil)
	in := targetInput{rule: weekly, mode: db.BudgetModeFull, amount: 50, skipped: map[time.Time]bool{}}
	if s := monthShare(in, d(2026, 11, 1)); s != 250 { // Nov 2, 9, 16, 23, 30
		t.Errorf("five Mondays = %d, want 250", s)
	}
	in.skipped[d(2026, 11, 9)] = true
	if s := monthShare(in, d(2026, 11, 1)); s != 200 {
		t.Errorf("with one skipped = %d, want 200", s)
	}
	in.mode = db.BudgetModeNone
	if s := monthShare(in, d(2026, 11, 1)); s != 0 {
		t.Errorf("not budgeted = %d", s)
	}
}

func TestSpreadSavesUpBeforeEachOccurrence(t *testing.T) {
	yearly := mustRule(t, "FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=15", d(2027, 3, 15), db.HolidayShiftNone, nil)
	in := targetInput{rule: yearly, mode: db.BudgetModeSpread, created: d(2026, 11, 10), amount: 1200}
	// The first one from the month the schedule was made: Nov..Mar.
	for m := d(2026, 11, 1); !m.After(d(2027, 3, 1)); m = m.AddDate(0, 1, 0) {
		if s := monthShare(in, m); s != 240 {
			t.Errorf("%s = %d, want 240", m.Format("2006-01"), s)
		}
	}
	if s := monthShare(in, d(2026, 10, 1)); s != 0 {
		t.Errorf("before the schedule = %d, want 0", s)
	}
	// Then twelve months each, the remainder in the month it is due.
	in.amount = 1000
	var sum int64
	for m := d(2027, 4, 1); !m.After(d(2028, 3, 1)); m = m.AddDate(0, 1, 0) {
		s := monthShare(in, m)
		want := int64(83)
		if m.Month() == time.March {
			want = 87
		}
		if s != want {
			t.Errorf("%s = %d, want %d", m.Format("2006-01"), s, want)
		}
		sum += s
	}
	if sum != 1000 {
		t.Errorf("a year adds up to %d, want 1000", sum)
	}

	// Monthly or more often, spreading is the same as full.
	monthly := mustRule(t, "FREQ=MONTHLY;BYMONTHDAY=5", d(2026, 1, 5), db.HolidayShiftNone, nil)
	spread := targetInput{rule: monthly, mode: db.BudgetModeSpread, created: d(2026, 1, 1), amount: 300}
	full := spread
	full.mode = db.BudgetModeFull
	for _, m := range []time.Time{d(2026, 1, 1), d(2026, 6, 1), d(2027, 2, 1)} {
		if a, b := monthShare(spread, m), monthShare(full, m); a != b || a != 300 {
			t.Errorf("%s spread %d, full %d, want 300", m.Format("2006-01"), a, b)
		}
	}
}

func TestSetAside(t *testing.T) {
	// A yearly 1,200 on 3/15 spread over the year before it: by the end of
	// November, eight months (April to November) of 100 are put by.
	yearly := mustRule(t, "FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=15", d(2026, 3, 15), db.HolidayShiftNone, nil)
	in := targetInput{rule: yearly, mode: db.BudgetModeSpread, created: d(2026, 3, 1), amount: 1200}
	posted := map[time.Time]bool{d(2026, 3, 15): true}
	if s := setAside(in, d(2026, 11, 1), posted); s != 800 {
		t.Errorf("spread set aside in November = %d, want 800", s)
	}
	if s := setAside(in, d(2027, 2, 1), posted); s != 1100 {
		t.Errorf("spread set aside in February = %d, want 1100", s)
	}
	// In its month, all of it until it is posted; nothing once posted.
	if s := setAside(in, d(2027, 3, 1), posted); s != 1200 {
		t.Errorf("spread set aside in its month = %d, want 1200", s)
	}
	posted[d(2027, 3, 15)] = true
	if s := setAside(in, d(2027, 3, 1), posted); s != 0 {
		t.Errorf("spread set aside once posted = %d, want 0", s)
	}

	// A full monthly 3,000 on the 25th: held in its month until posted.
	monthly := mustRule(t, "FREQ=MONTHLY;BYMONTHDAY=25", d(2026, 11, 25), db.HolidayShiftNone, nil)
	full := targetInput{rule: monthly, mode: db.BudgetModeFull, amount: 3000, skipped: map[time.Time]bool{}}
	if s := setAside(full, d(2026, 11, 1), nil); s != 3000 {
		t.Errorf("full set aside before posting = %d, want 3000", s)
	}
	if s := setAside(full, d(2026, 10, 1), nil); s != 0 {
		t.Errorf("full set aside before its first month = %d, want 0", s)
	}
	if s := setAside(full, d(2026, 11, 1), map[time.Time]bool{d(2026, 11, 25): true}); s != 0 {
		t.Errorf("full set aside once posted = %d, want 0", s)
	}
	full.skipped[d(2026, 11, 25)] = true
	if s := setAside(full, d(2026, 11, 1), nil); s != 0 {
		t.Errorf("full set aside when skipped = %d, want 0", s)
	}
}

// An occurrence dated before its account's opening balance is history, as
// the budget counts it (ADR-199): it asks nothing and nothing is held for it
// (ADR-207). A payment on the 1st with the account opened on the 2nd.
func TestHistoryAsksNothing(t *testing.T) {
	monthly := mustRule(t, "FREQ=MONTHLY;BYMONTHDAY=1", d(2026, 11, 1), db.HolidayShiftNone, nil)
	full := targetInput{rule: monthly, mode: db.BudgetModeFull, amount: 13040, opened: d(2026, 12, 2)}
	if s := monthShare(full, d(2026, 12, 1)); s != 0 {
		t.Errorf("full share of a month whose payment is history = %d, want 0", s)
	}
	if s := monthShare(full, d(2027, 1, 1)); s != 13040 {
		t.Errorf("full share of the month after = %d, want 13040", s)
	}
	if s := setAside(full, d(2026, 12, 1), nil); s != 0 {
		t.Errorf("full set aside for a payment that is history = %d, want 0", s)
	}
	// Opened on the day of the payment: the payment is after it, as
	// budget_entries counts it (dated before, not on).
	full.opened = d(2026, 12, 1)
	if s := monthShare(full, d(2026, 12, 1)); s != 13040 {
		t.Errorf("full share with the opening the same day = %d, want 13040", s)
	}

	// Spread: the yearly occurrence before the opening asks nothing in any
	// month; the next one is spread as before.
	yearly := mustRule(t, "FREQ=YEARLY;BYMONTH=12;BYMONTHDAY=1", d(2025, 12, 1), db.HolidayShiftNone, nil)
	spread := targetInput{rule: yearly, mode: db.BudgetModeSpread, created: d(2025, 1, 1), amount: 1200, opened: d(2026, 12, 2)}
	if s := monthShare(spread, d(2026, 12, 1)); s != 0 {
		t.Errorf("spread share of the occurrence that is history = %d, want 0", s)
	}
	if s := monthShare(spread, d(2027, 1, 1)); s != 100 {
		t.Errorf("spread share of the next occurrence = %d, want 100", s)
	}
	if s := setAside(spread, d(2026, 12, 1), nil); s != 0 {
		t.Errorf("spread set aside at the end of the opening's month = %d, want 0", s)
	}
}
