package ledger

// Credit card statements (M8, ADR-088, ADR-089): a card's statement and due
// days give its periods; the background job closes each period the day
// after its statement day, billing the card's entries up to it; what a
// statement asks for is computed from what was billed, unless the owner
// aligned it with the bank's bill; payments count by date.

import (
	"context"
	"log/slog"
	"net/http"
	"regexp"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"factual/apps/api/internal/api"
	"factual/apps/api/internal/domain/ledger/internal/db"
	"factual/apps/api/internal/shared/apperr"
)

// ---------- the cycle

func daysIn(year int, month time.Month) int {
	return time.Date(year, month+1, 0, 0, 0, 0, 0, time.UTC).Day()
}

// closingDay is the statement day of a month, or the month's last day when
// it has no such day. month may run past December or before January.
func closingDay(year int, month time.Month, statementDay int) time.Time {
	first := time.Date(year, month, 1, 0, 0, 0, 0, time.UTC)
	d := min(statementDay, daysIn(first.Year(), first.Month()))
	return time.Date(first.Year(), first.Month(), d, 0, 0, 0, 0, time.UTC)
}

// closingOnOrAfter is the first closing day on or after d.
func closingOnOrAfter(d time.Time, statementDay int) time.Time {
	c := closingDay(d.Year(), d.Month(), statementDay)
	if !c.Before(d) {
		return c
	}
	return closingDay(d.Year(), d.Month()+1, statementDay)
}

// dueRule is how a card's due date follows its statement day (ADR-148):
// a day of the month, or a number of days after the statement day
// (結帳日 + N 天), as each bank sets it.
type dueRule struct {
	day            int
	afterStatement bool
}

func cardDue(c api.CardSettings) dueRule {
	return dueRule{day: int(c.DueDay), afterStatement: c.DueAfterStatement}
}

// dueFor is the due date of the period closing on periodEnd: N days after
// it, or the due day of the same month when it is later than the
// statement day, else of the next month; moved to the next working day.
func dueFor(periodEnd time.Time, statementDay int, rule dueRule, off func(time.Time) bool) time.Time {
	var due time.Time
	if rule.afterStatement {
		due = periodEnd.AddDate(0, 0, rule.day)
	} else {
		month := periodEnd.Month()
		if rule.day <= statementDay {
			month++
		}
		due = closingDay(periodEnd.Year(), month, rule.day)
	}
	for i := 0; i < 31 && off(due); i++ {
		due = due.AddDate(0, 0, 1)
	}
	return due
}

// dueWindow is how far after a closing its due date may fall, moved off
// days off included, for loading the calendar.
const dueWindow = 70 * 24 * time.Hour

// ensureOpenStatement gives the card an open statement for its settings:
// the one there is gets its last day and due date again (its first day
// stays), or a new one runs from the day after the last closing (or the
// previous statement day) to the next statement day from today.
func (s *Service) ensureOpenStatement(ctx context.Context, q *db.Queries, budgetID, card uuid.UUID, statementDay int, due dueRule, off func(time.Time) bool) error {
	today := s.today()
	open, err := q.GetOpenStatement(ctx, db.GetOpenStatementParams{BudgetID: budgetID, AccountID: card})
	if err == nil {
		end := closingOnOrAfter(later(today, open.PeriodStart), statementDay)
		return q.UpdateOpenStatement(ctx, db.UpdateOpenStatementParams{
			BudgetID: budgetID, ID: open.ID, PeriodEnd: end, DueDate: dueFor(end, statementDay, due, off),
		})
	}
	if !isNoRows(err) {
		return err
	}
	var start, end time.Time
	last, err := q.LastClosingDay(ctx, card)
	switch {
	case err == nil:
		start = last.AddDate(0, 0, 1)
		end = closingOnOrAfter(later(today, start), statementDay)
	case isNoRows(err):
		end = closingOnOrAfter(today, statementDay)
		start = closingDay(end.Year(), end.Month()-1, statementDay).AddDate(0, 0, 1)
		// A card set up after a closing whose bill is not due yet (ADR-169):
		// that bill is closed now, billing what the card had by then, so the
		// first due date (and its autopay) pays it rather than skipping.
		if err := s.closeMissedBill(ctx, q, budgetID, card, start.AddDate(0, 0, -1), statementDay, due, off); err != nil {
			return err
		}
	default:
		return err
	}
	return q.CreateStatement(ctx, db.CreateStatementParams{
		BudgetID: budgetID, AccountID: card, PeriodStart: start, PeriodEnd: end,
		DueDate: dueFor(end, statementDay, due, off),
	})
}

// closeMissedBill closes the statement ending at `end` (the last closing
// before a card's settings were first saved) when its due date has not
// passed and the card has entries up to it not billed yet (ADR-169).
func (s *Service) closeMissedBill(ctx context.Context, q *db.Queries, budgetID, card uuid.UUID, end time.Time, statementDay int, due dueRule, off func(time.Time) bool) error {
	dueDate := dueFor(end, statementDay, due, off)
	if dueDate.Before(s.today()) {
		return nil
	}
	pending, err := q.HasUnbilledUpTo(ctx, db.HasUnbilledUpToParams{BudgetID: budgetID, AccountID: card, PeriodEnd: end})
	if err != nil || !pending {
		return err
	}
	id, err := q.CreateClosedStatement(ctx, db.CreateClosedStatementParams{
		BudgetID: budgetID, AccountID: card,
		PeriodStart: closingDay(end.Year(), end.Month()-1, statementDay).AddDate(0, 0, 1),
		PeriodEnd:   end, DueDate: dueDate,
	})
	if err != nil {
		return err
	}
	_, err = q.BillEntries(ctx, db.BillEntriesParams{
		StatementID: uuid.NullUUID{UUID: id, Valid: true}, BudgetID: budgetID, AccountID: card, PeriodEnd: end,
	})
	return err
}

// closingBefore is the last closing day before d: the latest statement a
// bill can already have been issued for on d.
func closingBefore(d time.Time, statementDay int) time.Time {
	c := closingDay(d.Year(), d.Month(), statementDay)
	if c.Before(d) {
		return c
	}
	return closingDay(d.Year(), d.Month()-1, statementDay)
}

// openingBill records what a new card's latest bill asks (本期帳單,
// ADR-137): an opening transaction dated on the bill's closing day, billed
// in a statement closed already, so the card's open statement starts the
// day after it and the rest of its balance waits for the next closing.
// Call it before the card's settings are saved (saveCard opens the next
// statement after the last closed one).
func openingBill(ctx context.Context, q *db.Queries, budgetID, card uuid.UUID, c api.CardSettings, opening time.Time, amount int64, caller uuid.NullUUID, off func(time.Time) bool) error {
	sd := int(c.StatementDay)
	end := closingBefore(opening, sd)
	start := closingDay(end.Year(), end.Month()-1, sd).AddDate(0, 0, 1)
	// Not a kept balance: the card's opening balance keeps it, this included.
	if err := createOpening(ctx, q, budgetID, card, true, amount, end, caller, pgtype.Int8{}); err != nil {
		return err
	}
	id, err := q.CreateClosedStatement(ctx, db.CreateClosedStatementParams{
		BudgetID: budgetID, AccountID: card, PeriodStart: start, PeriodEnd: end,
		DueDate: dueFor(end, sd, cardDue(c), off),
	})
	if err != nil {
		return err
	}
	_, err = q.BillEntries(ctx, db.BillEntriesParams{
		StatementID: uuid.NullUUID{UUID: id, Valid: true}, BudgetID: budgetID, AccountID: card, PeriodEnd: end,
	})
	return err
}

func later(a, b time.Time) time.Time {
	if a.After(b) {
		return a
	}
	return b
}

// CloseStatements closes every open statement whose statement day has
// passed: it bills the card's entries up to that day and opens the next
// one; a card that missed several closings catches up one at a time.
func (s *Service) CloseStatements(ctx context.Context) (int, error) {
	today := s.today()
	closed := 0
	for {
		due, err := s.q.ListClosableStatements(ctx, today)
		if err != nil || len(due) == 0 {
			return closed, err
		}
		off, err := s.daysOff(ctx, due[0].PeriodEnd, today.Add(dueWindow))
		if err != nil {
			return closed, err
		}
		for _, st := range due {
			sd, dd := int(st.StatementDay), dueRule{day: int(st.DueDay), afterStatement: st.DueAfterStatement}
			err := s.inTx(ctx, func(q *db.Queries) error {
				if _, err := q.BillEntries(ctx, db.BillEntriesParams{
					StatementID: uuid.NullUUID{UUID: st.ID, Valid: true}, BudgetID: st.BudgetID,
					AccountID: st.AccountID, PeriodEnd: st.PeriodEnd,
				}); err != nil {
					return err
				}
				if err := q.CloseStatement(ctx, st.ID); err != nil {
					return err
				}
				start := st.PeriodEnd.AddDate(0, 0, 1)
				end := closingOnOrAfter(start, sd)
				return q.CreateStatement(ctx, db.CreateStatementParams{
					BudgetID: st.BudgetID, AccountID: st.AccountID, PeriodStart: start, PeriodEnd: end,
					DueDate: dueFor(end, sd, dd, off),
				})
			})
			if err != nil {
				return closed, err
			}
			closed++
		}
	}
}

// ---------- card settings

var lastFour = regexp.MustCompile(`^[0-9]{4}$`)

func cardResponse(c db.GetCardSettingsRow) *api.CardSettings {
	out := &api.CardSettings{
		StatementDay: int32(c.StatementDay), DueDay: int32(c.DueDay), DueAfterStatement: c.DueAfterStatement,
		AutopayAccountId: idPtr(c.AutopayAccountID),
	}
	if c.CreditLimit.Valid {
		limit := c.CreditLimit.Int64
		out.CreditLimit = &limit
	}
	if c.LastFour.Valid {
		out.LastFour = &c.LastFour.String
	}
	if c.LimitGroupID.Valid {
		out.LimitGroupId, out.LimitGroupName, out.GroupLimit = &c.LimitGroupID.UUID, &c.LimitGroupName.String, &c.GroupLimit.Int64
	}
	return out
}

// cardSettings are the budget's cards' settings, by account.
func (s *Service) cardSettings(ctx context.Context, budgetID uuid.UUID) (map[uuid.UUID]*api.CardSettings, error) {
	rows, err := s.q.ListCardSettings(ctx, budgetID)
	if err != nil {
		return nil, err
	}
	out := make(map[uuid.UUID]*api.CardSettings, len(rows))
	for _, r := range rows {
		out[r.AccountID] = cardResponse(db.GetCardSettingsRow(r))
	}
	return out, nil
}

// checkCard validates a card's settings: the days, the limit, the number's
// last digits, and an autopay account that is another budget account of the
// budget.
func (s *Service) checkCard(ctx context.Context, budgetID, card uuid.UUID, c api.CardSettings) error {
	if c.StatementDay < 1 || c.StatementDay > 31 {
		return apperr.BadRequest("invalid_card", "the statement day is 1 to 31")
	}
	if c.DueAfterStatement && (c.DueDay < 1 || c.DueDay > maxAfter) {
		return apperr.BadRequest("invalid_card", "the due date is 1 to 60 days after the statement day")
	}
	if !c.DueAfterStatement && (c.DueDay < 1 || c.DueDay > 31) {
		return apperr.BadRequest("invalid_card", "the due day is 1 to 31")
	}
	if c.CreditLimit != nil && *c.CreditLimit < 0 {
		return apperr.BadRequest("invalid_card", "the credit limit cannot be negative")
	}
	if c.LastFour != nil && !lastFour.MatchString(*c.LastFour) {
		return apperr.BadRequest("invalid_card", "the card number's last four digits are four digits")
	}
	if c.AutopayAccountId == nil {
		return nil
	}
	if *c.AutopayAccountId == card {
		return apperr.BadRequest("invalid_autopay", "a card cannot pay itself")
	}
	a, err := s.q.GetAccount(ctx, db.GetAccountParams{BudgetID: budgetID, ID: *c.AutopayAccountId})
	if isNoRows(err) {
		return apperr.BadRequest("invalid_autopay", "the autopay account is not in this budget")
	}
	if err != nil {
		return err
	}
	if !a.OnBudget || (a.Kind != db.AccountKindCash && a.Kind != db.AccountKindBank) {
		return apperr.BadRequest("invalid_autopay", "a card is paid from a cash or bank account on the budget")
	}
	return nil
}

// saveCard writes a card's settings and gives it an open statement. The
// group it is in is saved before it (saveLimitGroups).
func (s *Service) saveCard(ctx context.Context, q *db.Queries, budgetID, card uuid.UUID, c api.CardSettings, off func(time.Time) bool) error {
	limit := pgtype.Int8{}
	if c.CreditLimit != nil {
		limit = pgtype.Int8{Int64: *c.CreditLimit, Valid: true}
	}
	digits := pgtype.Text{}
	if c.LastFour != nil {
		digits = pgtype.Text{String: *c.LastFour, Valid: true}
	}
	err := q.UpsertCardSettings(ctx, db.UpsertCardSettingsParams{
		AccountID: card, BudgetID: budgetID, StatementDay: int16(c.StatementDay), DueDay: int16(c.DueDay),
		DueAfterStatement: c.DueAfterStatement, CreditLimit: limit, AutopayAccountID: nullID(c.AutopayAccountId),
		LastFour: digits, LimitGroupID: nullID(c.LimitGroupId),
	})
	if err != nil {
		return err
	}
	if err := s.ensureOpenStatement(ctx, q, budgetID, card, int(c.StatementDay), cardDue(c), off); err != nil {
		return err
	}
	return s.saveAutopay(ctx, q, budgetID, card, c, off)
}

// cardDaysOff is the calendar for the due dates of statements closing from today.
func (s *Service) cardDaysOff(ctx context.Context) (func(time.Time) bool, error) {
	today := s.today()
	return s.daysOff(ctx, today, today.Add(2*dueWindow))
}

func notACard() error {
	return apperr.BadRequest("not_a_card", "only a credit card has statement settings")
}

// ---------- available credit

// cardCredit is a card as what it can still be charged is worked out from.
type cardCredit struct {
	id      uuid.UUID
	balance int64
	// unposted is the principal of its instalments not posted yet.
	unposted int64
	// limit is the card's own: all it has outside a group, a cap in one.
	limit *int64
	// group shares groupLimit between its cards; nil for none.
	group      *uuid.UUID
	groupLimit int64
}

// used is what a card takes of its limit: what is owed on it, billed or
// not, and its instalments still to come. A card paid too much owes
// nothing; the rest is not lent to the group's other cards.
func (c cardCredit) used() int64 { return max(-c.balance, 0) + c.unposted }

// availableCredit is what each card can still be charged (可用額度,
// ADR-248), below zero when over the limit: what its group's limit leaves
// after all the group's cards, or what its own leaves, whichever is less.
// A card without either has none.
func availableCredit(cards []cardCredit) map[uuid.UUID]int64 {
	taken := map[uuid.UUID]int64{}
	for _, c := range cards {
		if c.group != nil {
			taken[*c.group] += c.used()
		}
	}
	out := make(map[uuid.UUID]int64, len(cards))
	for _, c := range cards {
		if c.limit != nil {
			out[c.id] = *c.limit - c.used()
		}
		if c.group == nil {
			continue
		}
		left := c.groupLimit - taken[*c.group]
		if own, capped := out[c.id]; !capped || left < own {
			out[c.id] = left
		}
	}
	return out
}

// instalmentPrincipal is the principal the last `left` of a purchase's
// instalments repay, each paying `each`. With a rate every payment first
// covers the month's interest on what was still owed, as a loan's does, so
// the purchase is walked through the periods before them. Amounts are
// positive; rate is in ten-thousandths of a percent.
func instalmentPrincipal(total, each int64, count, left int, rate int64) int64 {
	if rate <= 0 || count < left {
		return each * int64(left)
	}
	owed := total
	for range count - left {
		owed -= each - monthInterest(owed, rate)
	}
	return max(owed, 0)
}

// maxInstalments bounds the periods looked for (a plan has up to 120).
const maxInstalments = 120

// unpostedInstalments is the principal each card's instalment plans have
// not posted yet (ADR-171, ADR-248): the bank counts all of a purchase
// against the limit when it is made, the ledger a period at a time.
func (s *Service) unpostedInstalments(ctx context.Context, budgetID uuid.UUID) (map[uuid.UUID]int64, error) {
	out := map[uuid.UUID]int64{}
	plans, err := s.q.ListInstallmentPlans(ctx, budgetID)
	if err != nil || len(plans) == 0 {
		return out, err
	}
	first := plans[0].NextOccurrence.Time
	for _, p := range plans {
		if p.NextOccurrence.Time.Before(first) {
			first = p.NextOccurrence.Time
		}
	}
	posted, err := s.postedSince(ctx, s.q, budgetID, first)
	if err != nil {
		return nil, err
	}
	skips, err := s.q.ListScheduleSkips(ctx, budgetID)
	if err != nil {
		return nil, err
	}
	skipped := map[uuid.UUID]map[time.Time]bool{}
	for _, k := range skips {
		if skipped[k.ScheduleID] == nil {
			skipped[k.ScheduleID] = map[time.Time]bool{}
		}
		skipped[k.ScheduleID][day(k.OccurrenceDate)] = true
	}
	for _, p := range plans {
		rr, err := parseRule(p.Rrule, p.StartDate)
		if err != nil {
			return nil, err
		}
		from := day(p.NextOccurrence.Time)
		left := 0
		for _, d := range rr.Between(from, from.AddDate(0, maxInstalments, 0), true) {
			if d = day(d); !posted[p.ID][d] && !skipped[p.ID][d] {
				left++
			}
		}
		out[p.AccountID] += instalmentPrincipal(max(-p.InstallmentTotal.Int64, 0), max(-p.Amount, 0),
			int(p.InstallmentCount.Int16), left, int64(p.InstallmentRate.Int32))
	}
	return out, nil
}

// availableCredits is what the budget's open cards can still be charged.
func (s *Service) availableCredits(ctx context.Context, budgetID uuid.UUID, accounts []db.ListAccountsRow, settings map[uuid.UUID]*api.CardSettings) (map[uuid.UUID]int64, error) {
	var cards []cardCredit
	for _, a := range accounts {
		c := settings[a.ID]
		if c == nil || a.Closed || (c.CreditLimit == nil && c.LimitGroupId == nil) {
			continue
		}
		card := cardCredit{id: a.ID, balance: a.Balance, limit: c.CreditLimit, group: c.LimitGroupId}
		if c.GroupLimit != nil {
			card.groupLimit = *c.GroupLimit
		}
		cards = append(cards, card)
	}
	if len(cards) == 0 {
		return nil, nil
	}
	unposted, err := s.unpostedInstalments(ctx, budgetID)
	if err != nil {
		return nil, err
	}
	for i := range cards {
		cards[i].unposted = unposted[cards[i].id]
	}
	return availableCredit(cards), nil
}

// ---------- statements

func (h *Handlers) ListStatements(ctx context.Context, req api.ListStatementsRequestObject) (api.ListStatementsResponseObject, error) {
	acct, err := h.s.q.GetAccount(ctx, db.GetAccountParams{BudgetID: req.BudgetId, ID: req.AccountId})
	if isNoRows(err) || (err == nil && acct.Kind != db.AccountKindCreditCard) {
		return nil, notFound("credit card")
	}
	if err != nil {
		return nil, err
	}
	out := api.CardStatements{Statements: []api.Statement{}}
	settings, err := h.s.q.GetCardSettings(ctx, db.GetCardSettingsParams{BudgetID: req.BudgetId, AccountID: req.AccountId})
	switch {
	case err == nil:
		out.Card = cardResponse(settings)
	case !isNoRows(err):
		return nil, err
	}

	closed, open, err := h.s.cardStatements(ctx, req.BudgetId, req.AccountId, true)
	if err != nil {
		return nil, err
	}
	out.Open = open
	out.Statements = append(out.Statements, closed...)
	return api.ListStatements200JSONResponse(out), nil
}

// cardStatements are the card's closed statements, newest first, with what
// each asks and the latest one's payments since; and its open statement
// when `withOpen`.
func (s *Service) cardStatements(ctx context.Context, budgetID, card uuid.UUID, withOpen bool) ([]api.Statement, *api.OpenStatement, error) {
	rows, err := s.q.ListStatements(ctx, db.ListStatementsParams{BudgetID: budgetID, AccountID: card})
	if err != nil {
		return nil, nil, err
	}
	var open *api.OpenStatement
	// Oldest first: each closed statement owes what was billed up to it.
	var billed, previous int64
	closed := make([]api.Statement, 0, len(rows))
	for i := len(rows) - 1; i >= 0; i-- {
		r := rows[i]
		if !r.ClosedAt.Valid {
			if !withOpen {
				continue
			}
			unbilled, err := s.q.UnbilledEntries(ctx, db.UnbilledEntriesParams{BudgetID: budgetID, AccountID: card})
			if err != nil {
				return nil, nil, err
			}
			open = &api.OpenStatement{
				Id: r.ID, PeriodStart: apiDate(r.PeriodStart), PeriodEnd: apiDate(r.PeriodEnd), DueDate: apiDate(r.DueDate),
				Charges: -unbilled.Charges, Payments: unbilled.Payments,
			}
			continue
		}
		billed += r.Payments + r.Charges
		computed := max(-billed, 0)
		due := computed
		if r.AmountDue.Valid {
			due = r.AmountDue.Int64
		}
		closed = append(closed, api.Statement{
			Id: r.ID, PeriodStart: apiDate(r.PeriodStart), PeriodEnd: apiDate(r.PeriodEnd), DueDate: apiDate(r.DueDate),
			PreviousDue: previous, Charges: -r.Charges, Payments: r.Payments,
			AmountDue: due, ComputedDue: computed, Adjusted: r.AmountDue.Valid,
			State: api.Settled,
		})
		previous = due
	}
	if n := len(closed); n > 0 {
		latest := &closed[n-1]
		paid, err := s.q.PaymentsAfter(ctx, db.PaymentsAfterParams{
			BudgetID: budgetID, AccountID: card, After: latest.PeriodEnd.Time,
		})
		if err != nil {
			return nil, nil, err
		}
		latest.Paid = paid
		latest.Remaining = max(latest.AmountDue-paid, 0)
		latest.State = statementState(*latest, s.today())
	}
	newest := make([]api.Statement, 0, len(closed))
	for i := len(closed) - 1; i >= 0; i-- {
		newest = append(newest, closed[i])
	}
	return newest, open, nil
}

// statementState says where the latest statement is (ADR-089).
func statementState(st api.Statement, today time.Time) api.StatementState {
	switch {
	case st.Remaining == 0:
		return api.Paid
	case today.After(st.DueDate.Time):
		return api.Overdue
	case st.Paid > 0:
		return api.Partial
	default:
		return api.Due
	}
}

func (h *Handlers) SetStatementDue(ctx context.Context, req api.SetStatementDueRequestObject) (api.SetStatementDueResponseObject, error) {
	amount := pgtype.Int8{}
	if a := req.Body.Amount; a != nil {
		if *a < 0 {
			return nil, apperr.BadRequest("invalid_amount", "the amount due cannot be negative")
		}
		amount = pgtype.Int8{Int64: *a, Valid: true}
	}
	n, err := h.s.q.SetStatementDue(ctx, db.SetStatementDueParams{BudgetID: req.BudgetId, ID: req.StatementId, AmountDue: amount})
	if err != nil {
		return nil, err
	}
	if n == 0 {
		return nil, apperr.New(http.StatusNotFound, "not_found", "no closed statement with this id")
	}
	return api.SetStatementDue204Response{}, nil
}

// SetBilling moves a card's entries out of its latest closed statement (to
// be billed at the next closing) or back into it (`:defer`, ADR-088).
func (h *Handlers) SetBilling(ctx context.Context, req api.SetBillingRequestObject) (api.SetBillingResponseObject, error) {
	acct, err := h.s.q.GetAccount(ctx, db.GetAccountParams{BudgetID: req.BudgetId, ID: req.AccountId})
	if isNoRows(err) || (err == nil && acct.Kind != db.AccountKindCreditCard) {
		return nil, notFound("credit card")
	}
	if err != nil {
		return nil, err
	}
	latest, err := h.s.q.LatestClosedStatement(ctx, db.LatestClosedStatementParams{BudgetID: req.BudgetId, AccountID: req.AccountId})
	if isNoRows(err) {
		return nil, apperr.BadRequest("no_statement", "the card has no closed statement yet")
	}
	if err != nil {
		return nil, err
	}
	statement := uuid.NullUUID{UUID: latest.ID, Valid: true}
	var n int64
	if req.Body.Billed {
		n, err = h.s.q.BillChosen(ctx, db.BillChosenParams{
			StatementID: statement, BudgetID: req.BudgetId, AccountID: req.AccountId,
			PeriodEnd: latest.PeriodEnd, Ids: req.Body.TransactionIds,
		})
	} else {
		n, err = h.s.q.UnbillChosen(ctx, db.UnbillChosenParams{
			BudgetID: req.BudgetId, AccountID: req.AccountId, StatementID: statement, Ids: req.Body.TransactionIds,
		})
	}
	if err != nil {
		return nil, err
	}
	return api.SetBilling200JSONResponse{Changed: int32(n), StatementId: latest.ID}, nil
}

// logClosed reports closings, for the scheduler.
func logClosed(ctx context.Context, n int, err error) {
	if err != nil {
		if ctx.Err() == nil {
			slog.Error("close card statements", "err", err)
		}
		return
	}
	if n > 0 {
		slog.Info("closed card statements", "count", n)
	}
}
