package invos

import (
	"fmt"
	"strconv"
	"time"
)

// Periods: an invoice belongs to a two-month period named by the year in
// the ROC calendar (the Western year less 1911) and the pair's even
// month: 11512 is November and December 2026. They are worked out here,
// never asked of the server (ADR-210).

// PeriodOf is the period of the day t is in Taiwan.
func PeriodOf(t time.Time) string {
	t = t.In(Taipei)
	m := int(t.Month())
	if m%2 == 1 {
		m++
	}
	return fmt.Sprintf("%03d%02d", t.Year()-1911, m)
}

// ValidPeriod reports whether p names a period.
func ValidPeriod(p string) bool { return periodPattern.MatchString(p) }

// parsePeriod is the period's Western year and even month.
func parsePeriod(p string) (int, int, bool) {
	if !ValidPeriod(p) {
		return 0, 0, false
	}
	y, _ := strconv.Atoi(p[:3])
	m, _ := strconv.Atoi(p[3:])
	return y + 1911, m, true
}

// Shift is the period n periods after p (before, for a negative n); p
// itself when it is not a period.
func Shift(p string, n int) string {
	y, m, ok := parsePeriod(p)
	if !ok {
		return p
	}
	first := time.Date(y, time.Month(m-1), 1, 0, 0, 0, 0, time.UTC).AddDate(0, 2*n, 0)
	return fmt.Sprintf("%03d%02d", first.Year()-1911, int(first.Month())+1)
}

// Span is the first and the last day of the period, as dates (UTC).
func Span(p string) (time.Time, time.Time, bool) {
	y, m, ok := parsePeriod(p)
	if !ok {
		return time.Time{}, time.Time{}, false
	}
	from := time.Date(y, time.Month(m-1), 1, 0, 0, 0, 0, time.UTC)
	return from, from.AddDate(0, 2, -1), true
}

// SettleDays after a period ends, everything of it has been uploaded (an
// invoice must be within 48 hours; a day to spare), so a fetch from then
// on reads it whole (ADR-214).
const SettleDays = 3

// Settled reports whether a fetch at t read the period whole: t is at
// least SettleDays after the period ended in Taiwan.
func Settled(p string, t time.Time) bool {
	_, last, ok := Span(p)
	if !ok {
		return false
	}
	settled := time.Date(last.Year(), last.Month(), last.Day()+1+SettleDays, 0, 0, 0, 0, Taipei)
	return !t.Before(settled)
}
