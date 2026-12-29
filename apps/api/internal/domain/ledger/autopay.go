package ledger

// Autopay (ADR-090): a card with an autopay account has its own schedule,
// the transfer from that account on the due day, moved to the next working
// day. Its amount is not stored: an occurrence pays the statement due on
// its date, what that statement still asks when it posts, so payments made
// before lower it and nothing is posted once it is paid.
//
// Cards sharing a limit group, paid from the same account on the same day,
// are one bank's, which takes one sum for all of them: their occurrences
// show and post as one transaction, a part per card (ADR-251). Each card
// keeps a schedule of its own, and who pays with whom is worked out every
// time; the transaction is the first one's occurrence, and the others' are
// then used up (skipped).

import (
	"cmp"
	"context"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"factual/apps/api/internal/api"
	"factual/apps/api/internal/domain/ledger/internal/db"
	"factual/apps/api/internal/shared/reqctx"
)

// monthDayRule is the RRULE of a day of the month: the day itself, or for
// days after the 28th the last of them the month has (as a statement's
// closing and due dates are).
func monthDayRule(dayOfMonth int) string {
	if dayOfMonth <= 28 {
		return fmt.Sprintf("FREQ=MONTHLY;BYMONTHDAY=%d", dayOfMonth)
	}
	days := make([]string, 0, 4)
	for d := 28; d <= dayOfMonth; d++ {
		days = append(days, fmt.Sprint(d))
	}
	return "FREQ=MONTHLY;BYMONTHDAY=" + strings.Join(days, ",") + ";BYSETPOS=-1"
}

// autopayRule is the rule of a card's due dates: its due day, or N days
// after its statement day (the statement day's rule moved, ADR-148).
func autopayRule(statementDay int, due dueRule) string {
	if due.afterStatement {
		return fmt.Sprintf("%s;X-AFTER=%d", monthDayRule(statementDay), due.day)
	}
	return monthDayRule(due.day)
}

// autopaySource says when the autopay runs, as the schedule's text.
func autopaySource(due dueRule) string {
	if due.afterStatement {
		return fmt.Sprintf("結帳日後 %d 天，遇假日延後", due.day)
	}
	return fmt.Sprintf("每月 %d 日，遇假日延後", due.day)
}

// saveAutopay gives the card its autopay schedule, or removes it when the
// card has no autopay account. The schedule runs from today.
func (s *Service) saveAutopay(ctx context.Context, q *db.Queries, budgetID, card uuid.UUID, c api.CardSettings, off func(time.Time) bool) error {
	if c.AutopayAccountId == nil {
		return q.DeleteAutopaySchedule(ctx, uuid.NullUUID{UUID: card, Valid: true})
	}
	id, err := q.GetAutopaySchedule(ctx, uuid.NullUUID{UUID: card, Valid: true})
	if isNoRows(err) {
		id, err = uuid.New(), nil
	}
	if err != nil {
		return err
	}
	today := s.today()
	text := autopayRule(int(c.StatementDay), cardDue(c))
	rr, err := parseRule(text, today)
	if err != nil {
		return err
	}
	next := pgtype.Date{}
	if o, ok := (rule{rr: rr, shift: db.HolidayShiftNextWorkday, off: off}).next(today, nil, nil); ok {
		next = pgDate(o.Nominal)
	}
	by := uuid.NullUUID{}
	if caller := reqctx.Caller(ctx).UserID; caller != uuid.Nil {
		by = uuid.NullUUID{UUID: caller, Valid: true}
	}
	return q.UpsertAutopaySchedule(ctx, db.UpsertAutopayScheduleParams{
		ID: id, BudgetID: budgetID, CardID: uuid.NullUUID{UUID: card, Valid: true},
		Source: autopaySource(cardDue(c)), Rrule: text, StartDate: today,
		NextOccurrence: next, CreatedBy: by,
	})
}

// autopayWindow is how far a statement's due date may be from an
// occurrence of its card's autopay and still be the one it pays.
const autopayWindow = 10 * 24 * time.Hour

// autopayDue is the statement an autopay occurrence pays and what it still
// asks: the latest closed one, when it is due around the occurrence's date
// (an occurrence before the first closing pays nothing).
func (s *Service) autopayDue(ctx context.Context, budgetID, card uuid.UUID, o occurrence) (uuid.UUID, int64, error) {
	closed, _, err := s.cardStatements(ctx, budgetID, card, false)
	if err != nil || len(closed) == 0 {
		return uuid.Nil, 0, err
	}
	latest := closed[0]
	due := latest.DueDate.Time
	if due.Before(o.Nominal.Add(-autopayWindow)) || due.After(o.Date.Add(autopayWindow)) {
		return uuid.Nil, 0, nil
	}
	return latest.Id, latest.Remaining, nil
}

// autopayAccount is where the card's autopay takes the money from.
func (s *Service) autopayAccount(ctx context.Context, budgetID, card uuid.UUID) (uuid.UUID, bool, error) {
	c, err := s.q.GetCardSettings(ctx, db.GetCardSettingsParams{BudgetID: budgetID, AccountID: card})
	if isNoRows(err) {
		return uuid.Nil, false, nil
	}
	if err != nil {
		return uuid.Nil, false, err
	}
	return c.AutopayAccountID.UUID, c.AutopayAccountID.Valid, nil
}

// lockAutopayGroup locks the schedules paid together with this one, itself
// among them (none for any other schedule), and answers them in the order
// of the accounts. Called before anything else is locked.
func lockAutopayGroup(ctx context.Context, q *db.Queries, scheduleID uuid.UUID) ([]db.LockAutopayGroupRow, error) {
	group, err := q.LockAutopayGroup(ctx, scheduleID)
	slices.SortStableFunc(group, func(a, b db.LockAutopayGroupRow) int { return cmp.Compare(a.SortOrder, b.SortOrder) })
	return group, err
}

// groupOccurrence is another card's autopay occurrence posted on the same
// day as one of its group, neither posted nor used up yet.
type groupOccurrence struct {
	schedule db.LockAutopayGroupRow
	rule     rule
	occ      occurrence
	// What it pays and how much, once paidWith worked it out.
	statement uuid.UUID
	amount    int64
}

// sameDay are the occurrences of the group's other schedules posted on the
// day (`group` as lockAutopayGroup answers it).
func (s *Service) sameDay(ctx context.Context, q *db.Queries, group []db.LockAutopayGroupRow, self uuid.UUID, date time.Time) ([]groupOccurrence, error) {
	var out []groupOccurrence
	for _, g := range group {
		if g.ID == self || g.Paused || !g.NextOccurrence.Valid {
			continue
		}
		r, err := s.scheduleRule(ctx, g.Rrule, g.StartDate, g.HolidayShift, date.Add(-shiftPad), date.Add(shiftPad))
		if err != nil {
			return nil, err
		}
		skipped, err := skipSet(ctx, q, g.ID)
		if err != nil {
			return nil, err
		}
		posted, err := s.postedSince(ctx, q, g.BudgetID, date.Add(-shiftPad))
		if err != nil {
			return nil, err
		}
		for _, o := range r.between(date, date) {
			// One before its next occurrence is used up (ADR-208).
			if !o.Nominal.Before(day(g.NextOccurrence.Time)) && !posted[g.ID][o.Nominal] && !skipped[o.Nominal] {
				out = append(out, groupOccurrence{schedule: g, rule: r, occ: o})
				break
			}
		}
	}
	return out, nil
}

// paidWith are those of sameDay whose statements still ask for something:
// the parts a payment has besides its own card's.
func (s *Service) paidWith(ctx context.Context, q *db.Queries, group []db.LockAutopayGroupRow, self uuid.UUID, date time.Time) ([]groupOccurrence, error) {
	others, err := s.sameDay(ctx, q, group, self, date)
	if err != nil {
		return nil, err
	}
	asking := others[:0]
	for _, g := range others {
		if g.statement, g.amount, err = s.autopayDue(ctx, g.schedule.BudgetID, g.schedule.CardID.UUID, g.occ); err != nil {
			return nil, err
		}
		if g.amount > 0 {
			asking = append(asking, g)
		}
	}
	return asking, nil
}

// useUp marks another card's occurrence as posted with its group's.
func (s *Service) useUp(ctx context.Context, q *db.Queries, g groupOccurrence) error {
	if err := q.AddSkip(ctx, db.AddSkipParams{ScheduleID: g.schedule.ID, OccurrenceDate: g.occ.Nominal}); err != nil {
		return err
	}
	return s.refreshNext(ctx, q, db.LockScheduleRow{ID: g.schedule.ID, BudgetID: g.schedule.BudgetID}, g.rule, day(g.schedule.NextOccurrence.Time))
}

// useUpPaid marks the occurrences of the group's other cards that a payment
// recorded as this one's occurrence paid too, in part or in full: an edited
// 預定 row, or one the connector recorded.
func (s *Service) useUpPaid(ctx context.Context, q *db.Queries, group []db.LockAutopayGroupRow, sc db.LockScheduleRow, occ time.Time, entries []api.EntryInput) error {
	if len(group) < 2 {
		return nil
	}
	r, err := s.scheduleRule(ctx, sc.Rrule, sc.StartDate, sc.HolidayShift, occ, occ)
	if err != nil {
		return err
	}
	others, err := s.sameDay(ctx, q, group, sc.ID, r.move(occ))
	if err != nil {
		return err
	}
	for _, g := range others {
		for _, e := range entries {
			if e.AccountId == g.schedule.CardID.UUID && e.Amount > 0 {
				if err := s.useUp(ctx, q, g); err != nil {
					return err
				}
				break
			}
		}
	}
	return nil
}

// giveBack brings back the other cards' occurrences skipped with one, or
// used up with one whose transaction was deleted before its day (ADR-208).
func (s *Service) giveBack(ctx context.Context, q *db.Queries, group []db.LockAutopayGroupRow, self uuid.UUID, date time.Time) error {
	for _, g := range group {
		if g.ID == self {
			continue
		}
		r, err := s.scheduleRule(ctx, g.Rrule, g.StartDate, g.HolidayShift, date.Add(-shiftPad), date.Add(shiftPad))
		if err != nil {
			return err
		}
		for _, o := range r.between(date, date) {
			n, err := q.RemoveSkip(ctx, db.RemoveSkipParams{ScheduleID: g.ID, OccurrenceDate: o.Nominal})
			if err != nil {
				return err
			}
			if n == 0 {
				continue
			}
			floor := o.Nominal
			if g.NextOccurrence.Valid && day(g.NextOccurrence.Time).Before(floor) {
				floor = day(g.NextOccurrence.Time)
			}
			if err := s.refreshNext(ctx, q, db.LockScheduleRow{ID: g.ID, BudgetID: g.BudgetID}, r, floor); err != nil {
				return err
			}
		}
	}
	return nil
}

// mergeAutopays puts the occurrences of cards paid together in one, as they
// post (ADR-251): the first card's, with every part in its entries. `cards`
// are the budget's card settings.
func mergeAutopays(list []api.Occurrence, cards map[uuid.UUID]*api.CardSettings) []api.Occurrence {
	type payment struct {
		group, from uuid.UUID
		date        time.Time
	}
	at := map[payment]int{}
	out := make([]api.Occurrence, 0, len(list))
	for _, o := range list {
		c := cards[*o.TransferAccountId]
		if c == nil || c.LimitGroupId == nil {
			out = append(out, o)
			continue
		}
		key := payment{*c.LimitGroupId, o.AccountId, o.Date.Time}
		i, ok := at[key]
		if !ok {
			at[key] = len(out)
			out = append(out, o)
			continue
		}
		first := &out[i]
		if first.Entries == nil {
			entries := autopayEntries(first.AccountId, *first.TransferAccountId, -first.Amount)
			first.Entries = &entries
		}
		entries := append(*first.Entries, autopayEntries(o.AccountId, *o.TransferAccountId, -o.Amount)...)
		first.Entries = &entries
		first.Amount += o.Amount
	}
	return out
}

func autopayEntries(from, card uuid.UUID, amount int64) []api.OccurrenceEntry {
	return []api.OccurrenceEntry{{AccountId: from, Amount: -amount}, {AccountId: card, Amount: amount}}
}

// postAutopay posts one autopay occurrence for what its statement still
// asks, linked to it, with those of the group's other cards on the same day
// (ADR-251); nothing to pay records the occurrence as skipped. It returns
// the transaction (uuid.Nil when nothing was posted).
func (s *Service) postAutopay(ctx context.Context, q *db.Queries, group []db.LockAutopayGroupRow, sc db.LockScheduleRow, o occurrence, by uuid.NullUUID) (uuid.UUID, error) {
	card := sc.CardID.UUID
	from, ok, err := s.autopayAccount(ctx, sc.BudgetID, card)
	if err != nil {
		return uuid.Nil, err
	}
	statement, amount, err := s.autopayDue(ctx, sc.BudgetID, card, o)
	if err != nil {
		return uuid.Nil, err
	}
	if !ok || amount == 0 {
		return uuid.Nil, q.AddSkip(ctx, db.AddSkipParams{ScheduleID: sc.ID, OccurrenceDate: o.Nominal})
	}
	type part struct {
		card, statement uuid.UUID
		amount          int64
	}
	parts := []part{{card, statement, amount}}
	with, err := s.paidWith(ctx, q, group, sc.ID, o.Date)
	if err != nil {
		return uuid.Nil, err
	}
	for _, g := range with {
		parts = append(parts, part{g.schedule.CardID.UUID, g.statement, g.amount})
	}
	place := func(p part) int {
		return slices.IndexFunc(group, func(g db.LockAutopayGroupRow) bool { return g.CardID.UUID == p.card })
	}
	slices.SortStableFunc(parts, func(a, b part) int { return cmp.Compare(place(a), place(b)) })
	entries := make([]db.ScheduleEntriesOfRow, 0, 2*len(parts))
	for _, p := range parts {
		entries = append(entries,
			db.ScheduleEntriesOfRow{AccountID: from, Amount: -p.amount},
			db.ScheduleEntriesOfRow{AccountID: p.card, Amount: p.amount})
	}
	id, err := insertOccurrenceID(ctx, q, sc.BudgetID, sc.ID, sc.PayeeID, sc.Note, false, by, o, entries)
	if err != nil || id == uuid.Nil {
		return id, err
	}
	for _, p := range parts {
		err := q.RestoreEntryStatement(ctx, db.RestoreEntryStatementParams{
			TransactionID: id, AccountID: p.card, PaysStatementID: uuid.NullUUID{UUID: p.statement, Valid: true},
		})
		if err != nil {
			return uuid.Nil, err
		}
	}
	for _, g := range with {
		if err := s.useUp(ctx, q, g); err != nil {
			return uuid.Nil, err
		}
	}
	return id, nil
}
