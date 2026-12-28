package ledger

import (
	"testing"
	"time"

	"github.com/google/uuid"
)

func ymd(y int, m time.Month, d int) time.Time { return time.Date(y, m, d, 0, 0, 0, 0, time.UTC) }

func after(n int) dueRule { return dueRule{day: n, afterStatement: true} }

func TestCardCycle(t *testing.T) {
	never := func(time.Time) bool { return false }
	for _, c := range []struct {
		name string
		got  time.Time
		want time.Time
	}{
		{"a month without the day closes on its last", closingDay(2027, time.February, 31), ymd(2027, 2, 28)},
		{"months run on past December", closingDay(2026, 13, 5), ymd(2027, 1, 5)},
		{"and back before January", closingDay(2027, 0, 5), ymd(2026, 12, 5)},
		{"the statement day itself", closingOnOrAfter(ymd(2026, 11, 5), 5), ymd(2026, 11, 5)},
		{"after it, the next month's", closingOnOrAfter(ymd(2026, 11, 6), 5), ymd(2026, 12, 5)},
		{"day 31 in November", closingOnOrAfter(ymd(2026, 11, 20), 31), ymd(2026, 11, 30)},
		{"the bill before a day after the statement day", closingBefore(ymd(2026, 11, 20), 5), ymd(2026, 11, 5)},
		{"on the statement day, the month before's", closingBefore(ymd(2026, 11, 5), 5), ymd(2026, 10, 5)},
		{"before it, back past January", closingBefore(ymd(2027, 1, 3), 5), ymd(2026, 12, 5)},
		{"day 31 in February closes on its last", closingBefore(ymd(2027, 3, 1), 31), ymd(2027, 2, 28)},
		{"due later in the same month", dueFor(ymd(2026, 12, 5), 5, dueRule{day: 25}, never), ymd(2026, 12, 25)},
		{"due the next month", dueFor(ymd(2026, 11, 25), 25, dueRule{day: 10}, never), ymd(2026, 12, 10)},
		{"due on the same day number: next month", dueFor(ymd(2026, 11, 15), 15, dueRule{day: 15}, never), ymd(2026, 12, 15)},
		{"due day 31 in February", dueFor(ymd(2027, 1, 31), 31, dueRule{day: 31}, never), ymd(2027, 2, 28)},
		// 2026-12-26 is a Saturday.
		{"a due date off work moves to Monday", dueFor(ymd(2026, 12, 5), 5, dueRule{day: 26}, weekend), ymd(2026, 12, 28)},
		// 結帳日 + N 天 (ADR-148): the day of the month follows the month's length.
		{"18 days after, into the next month", dueFor(ymd(2027, 1, 20), 20, after(18), never), ymd(2027, 2, 7)},
		{"18 days after, past a short February", dueFor(ymd(2027, 2, 20), 20, after(18), never), ymd(2027, 3, 10)},
		{"15 days after, in the same month", dueFor(ymd(2026, 12, 5), 5, after(15), never), ymd(2026, 12, 20)},
		{"after day 31 closing on February's last", dueFor(ymd(2027, 2, 28), 31, after(15), never), ymd(2027, 3, 15)},
		{"N days after, off work, moves to Monday", dueFor(ymd(2026, 12, 5), 5, after(21), weekend), ymd(2026, 12, 28)},
	} {
		if !c.got.Equal(c.want) {
			t.Errorf("%s: %s, want %s", c.name, c.got.Format(time.DateOnly), c.want.Format(time.DateOnly))
		}
	}
}

func TestAutopayRule(t *testing.T) {
	never := func(time.Time) bool { return false }
	for _, c := range []struct {
		dueDay int
		from   time.Time
		want   time.Time
	}{
		{25, ymd(2026, 11, 26), ymd(2026, 12, 25)},
		{31, ymd(2027, 2, 1), ymd(2027, 2, 28)},
		{30, ymd(2027, 2, 1), ymd(2027, 2, 28)},
		{30, ymd(2027, 3, 1), ymd(2027, 3, 30)},
		{29, ymd(2028, 2, 1), ymd(2028, 2, 29)},
	} {
		rr, err := parseRule(autopayRule(5, dueRule{day: c.dueDay}), ymd(2026, 11, 20))
		if err != nil {
			t.Fatalf("%d: %v", c.dueDay, err)
		}
		o, ok := (rule{rr: rr, off: never}).next(c.from, nil, nil)
		if !ok || !o.Nominal.Equal(c.want) {
			t.Errorf("due day %d from %s: %s, want %s", c.dueDay, c.from.Format(time.DateOnly), o.Nominal.Format(time.DateOnly), c.want.Format(time.DateOnly))
		}
		// The statement's due date agrees.
		if due := dueFor(closingDay(c.want.Year(), c.want.Month(), 5), 5, dueRule{day: c.dueDay}, never); !due.Equal(c.want) {
			t.Errorf("due day %d: the statement is due %s", c.dueDay, due.Format(time.DateOnly))
		}
	}
}

// An autopay N days after the statement day runs on the statements' due
// dates, the first one included when its statement closed before the
// schedule was made (ADR-148).
func TestAutopayAfterStatement(t *testing.T) {
	never := func(time.Time) bool { return false }
	for _, c := range []struct {
		statementDay, days int
		from, want         time.Time
	}{
		{20, 18, ymd(2027, 1, 25), ymd(2027, 2, 7)},
		{20, 18, ymd(2027, 2, 8), ymd(2027, 3, 10)},
		{31, 15, ymd(2027, 3, 1), ymd(2027, 3, 15)},
		{5, 25, ymd(2027, 1, 25), ymd(2027, 1, 30)},
		{5, 15, ymd(2027, 1, 25), ymd(2027, 2, 20)},
	} {
		due := after(c.days)
		rr, err := parseRule(autopayRule(c.statementDay, due), ymd(2027, 1, 25))
		if err != nil {
			t.Fatalf("%d+%d: %v", c.statementDay, c.days, err)
		}
		ru := rule{rr: rr, off: never}
		o, ok := ru.next(c.from, nil, nil)
		if !ok || !o.Nominal.Equal(c.want) {
			t.Errorf("%d+%d from %s: %s, want %s", c.statementDay, c.days, c.from.Format(time.DateOnly), o.Nominal.Format(time.DateOnly), c.want.Format(time.DateOnly))
		}
		if !ru.isOccurrence(c.want) || len(ru.between(c.want, c.want)) != 1 {
			t.Errorf("%d+%d: %s is not an occurrence", c.statementDay, c.days, c.want.Format(time.DateOnly))
		}
		if got := rr.GetDTStart(); !got.Equal(ymd(2027, 1, 25)) {
			t.Errorf("%d+%d: starts %s", c.statementDay, c.days, got.Format(time.DateOnly))
		}
		closing := closingBefore(c.want, c.statementDay)
		if d := dueFor(closing, c.statementDay, due, never); !d.Equal(c.want) {
			t.Errorf("%d+%d: the statement closing %s is due %s", c.statementDay, c.days, closing.Format(time.DateOnly), d.Format(time.DateOnly))
		}
	}
}

func TestAvailableCredit(t *testing.T) {
	bank, other := uuid.New(), uuid.New()
	ids := []uuid.UUID{uuid.New(), uuid.New(), uuid.New()}
	for _, c := range []struct {
		name  string
		cards []cardCredit
		// By the cards' order; nil for none shown.
		want []*int64
	}{
		{"a card's own limit less what it owes", []cardCredit{{balance: -1200, limit: new(int64(30000))}}, []*int64{new(int64(28800))}},
		{"and less its instalments to come", []cardCredit{{balance: -1000, unposted: 11000, limit: new(int64(30000))}}, []*int64{new(int64(18000))}},
		{"no limit, nothing to show", []cardCredit{{balance: -1200}}, []*int64{nil}},
		{"cards of a group take from one limit", []cardCredit{
			{balance: -10000, group: &bank, groupLimit: 30000},
			{balance: -5000, unposted: 2000, group: &bank, groupLimit: 30000},
		}, []*int64{new(int64(13000)), new(int64(13000))}},
		{"a card paid too much lends nothing to the others", []cardCredit{
			{balance: 4000, group: &bank, groupLimit: 30000},
			{balance: -5000, group: &bank, groupLimit: 30000},
		}, []*int64{new(int64(25000)), new(int64(25000))}},
		{"nor to its own limit", []cardCredit{{balance: 4000, limit: new(int64(30000))}}, []*int64{new(int64(30000))}},
		{"a cap within the group binds when it is the less", []cardCredit{
			{balance: -3000, unposted: 1000, limit: new(int64(10000)), group: &bank, groupLimit: 30000},
			{balance: 0, limit: new(int64(50000)), group: &bank, groupLimit: 30000},
		}, []*int64{new(int64(6000)), new(int64(26000))}},
		{"over the limit is below zero", []cardCredit{
			{balance: -31200, group: &bank, groupLimit: 30000},
			{balance: 0, group: &bank, groupLimit: 30000},
		}, []*int64{new(int64(-1200)), new(int64(-1200))}},
		{"groups and cards apart do not touch each other", []cardCredit{
			{balance: -1000, group: &bank, groupLimit: 30000},
			{balance: -2000, group: &other, groupLimit: 50000},
			{balance: -3000, limit: new(int64(20000))},
		}, []*int64{new(int64(29000)), new(int64(48000)), new(int64(17000))}},
	} {
		for i := range c.cards {
			c.cards[i].id = ids[i]
		}
		got := availableCredit(c.cards)
		for i, want := range c.want {
			left, ok := got[ids[i]]
			if ok != (want != nil) || (ok && left != *want) {
				t.Errorf("%s: card %d has %d (%v)", c.name, i, left, ok)
			}
		}
	}
}

func TestInstalmentPrincipal(t *testing.T) {
	for _, c := range []struct {
		name        string
		total, each int64
		count, left int
		rate, want  int64
	}{
		{"without a rate, what the periods come to", 10000, 3333, 3, 2, 0, 6666},
		// 12,000 at 6%: 1,033 a month, of which 60 interest in the first.
		{"with one, less the interest", 12000, 1033, 12, 11, 60000, 12000 - (1033 - 60)},
		{"after the second period", 12000, 1033, 12, 10, 60000, 12000 - (1033 - 60) - (1033 - 55)},
		{"none left", 12000, 1033, 12, 0, 60000, 0},
		{"a plan made before its total was kept", 0, 500, 0, 4, 0, 2000},
	} {
		if got := instalmentPrincipal(c.total, c.each, c.count, c.left, c.rate); got != c.want {
			t.Errorf("%s: %d, want %d", c.name, got, c.want)
		}
	}
}
