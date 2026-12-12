package ledger

import (
	"context"
	"errors"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"

	"factual/apps/api/internal/api"
	"factual/apps/api/internal/domain/ledger/internal/db"
	"factual/apps/api/internal/shared/apperr"
)

// A transaction's e-invoice number (ADR-209): two capital letters and eight
// digits, at most once per budget.

var invoicePattern = regexp.MustCompile(`^[A-Z]{2}[0-9]{8}$`)

// NormalizeInvoiceNumber tidies a typed invoice number: spaces and hyphens
// go and letters become capitals (full-width ones too). "" stays "" (no
// number); ok is false when what is left is not a number.
func NormalizeInvoiceNumber(text string) (string, bool) {
	var b strings.Builder
	for _, r := range text {
		switch {
		case unicode.IsSpace(r) || r == '-' || r == '－' || r == '‐' || r == '—':
			continue
		case r >= 'Ａ' && r <= 'Ｚ', r >= 'ａ' && r <= 'ｚ', r >= '０' && r <= '９':
			r -= 'Ａ' - 'A'
		}
		b.WriteRune(unicode.ToUpper(r))
	}
	number := b.String()
	if number == "" {
		return "", true
	}
	return number, invoicePattern.MatchString(number)
}

// normalizeInvoiceNumbers tidies a transaction's numbers, each once; ok
// is false when one is not a number.
func normalizeInvoiceNumbers(texts []string) ([]string, bool) {
	out := make([]string, 0, len(texts))
	for _, t := range texts {
		n, ok := NormalizeInvoiceNumber(t)
		if !ok {
			return nil, false
		}
		if n != "" && !slices.Contains(out, n) {
			out = append(out, n)
		}
	}
	return out, true
}

// learnSellers remembers, for each transaction saved with a payee, the
// payee as the seller of the caller's invoices it carries (ADR-215).
func learnSellers(ctx context.Context, q *db.Queries, budgetID, user uuid.UUID, payeeOf map[uuid.UUID]uuid.UUID) error {
	if len(payeeOf) == 0 {
		return nil
	}
	ids := make([]uuid.UUID, 0, len(payeeOf))
	for id := range payeeOf {
		ids = append(ids, id)
	}
	carried, err := q.ListNumbersOf(ctx, db.ListNumbersOfParams{BudgetID: budgetID, Ids: ids})
	if err != nil || len(carried) == 0 {
		return err
	}
	txOf := make(map[string]uuid.UUID, len(carried))
	numbers := make([]string, 0, len(carried))
	for _, c := range carried {
		txOf[c.Number] = c.TransactionID
		numbers = append(numbers, c.Number)
	}
	mine, err := q.ListMyInvoicesByNumber(ctx, db.ListMyInvoicesByNumberParams{UserID: user, Numbers: numbers})
	if err != nil {
		return err
	}
	for _, m := range mine {
		if m.SellerTaxID == "" {
			continue
		}
		err := q.RememberSellerPayee(ctx, db.RememberSellerPayeeParams{
			BudgetID: budgetID, SellerTaxID: m.SellerTaxID, PayeeID: payeeOf[txOf[m.Number]], SellerName: m.SellerName,
		})
		if err != nil {
			return err
		}
	}
	return nil
}

// checkInvoiceNumbers refuses a number the batch gives twice, or one another
// transaction of the budget keeps (one the batch deletes or gives another
// number lets it go).
func (s *Service) checkInvoiceNumbers(ctx context.Context, budgetID uuid.UUID, upserts []api.TransactionInput,
	deletes []uuid.UUID, invoiceOf map[uuid.UUID][]string, p *problems,
) error {
	wanted := map[string]uuid.UUID{}
	var numbers []string
	for _, u := range upserts {
		if p.has(u.Id) {
			continue
		}
		for _, number := range invoiceOf[u.Id] {
			if _, twice := wanted[number]; twice {
				p.add(u.Id, "invoice", "invoice_taken", "another transaction has this invoice number")
				break
			}
			wanted[number] = u.Id
			numbers = append(numbers, number)
		}
	}
	if len(numbers) == 0 {
		return nil
	}
	holders, err := s.q.ListInvoiceHolders(ctx, db.ListInvoiceHoldersParams{BudgetID: budgetID, Numbers: numbers})
	if err != nil {
		return err
	}
	gone := make(map[uuid.UUID]bool, len(deletes))
	for _, id := range deletes {
		gone[id] = true
	}
	for _, h := range holders {
		want := wanted[h.InvoiceNumber]
		if h.ID == want || gone[h.ID] {
			continue
		}
		if _, changes := invoiceOf[h.ID]; changes {
			continue
		}
		p.add(want, "invoice", "invoice_taken", "another transaction has this invoice number")
	}
	return nil
}

func isInvoiceTaken(err error) bool {
	var pe *pgconn.PgError
	return errors.As(err, &pe) && pe.Code == "23505" && pe.ConstraintName == "transaction_invoices_pkey"
}

func invoiceTakenError() error {
	return apperr.New(http.StatusConflict, "invoice_taken", "another transaction has this invoice number")
}
