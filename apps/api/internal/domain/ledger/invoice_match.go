package ledger

import (
	"cmp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
)

// Matching invoices to transactions (ADR-211), pure: what the page shows
// for each of a period's invoices in one budget.

// matchWindow is how many days apart an invoice and its transaction may be
// (a card purchase is often recorded on the day it posts).
const matchWindow = 3

// suggestAt is the score a pair needs to be suggested: the same day, or a
// day apart with the payee's name, or anything with the learned payee.
const suggestAt = 2

// Invoice statuses.
const (
	invoiceRecorded   = "recorded"
	invoiceElsewhere  = "elsewhere"
	invoiceDismissed  = "dismissed"
	invoiceSuggested  = "suggested"
	invoiceUnrecorded = "unrecorded"
)

type matchInvoice struct {
	id        uuid.UUID
	number    string
	day       time.Time
	issuedAt  time.Time
	amount    int64
	taxID     string
	name      string
	brand     string
	carrier   uuid.NullUUID
	items     []string
	dismissed bool
}

// matchTx is a transaction as matching sees it.
type matchTx struct {
	id      uuid.UUID
	day     time.Time
	payeeID uuid.NullUUID
	payee   string
	account uuid.UUID
	note    string
	paid    int64
}

type scoredTx struct {
	matchTx
	score int
}

// matchInput is everything matching reads.
type matchInput struct {
	invoices []matchInvoice
	// recorded are the budget's transactions with a number, by number.
	recorded map[string]matchTx
	// elsewhere is the caller's other budget that has a number.
	elsewhere map[string]string
	// purchases are the budget's purchases without a number around the period.
	purchases []matchTx
	// sellerPayee is the payee learned for a seller's tax ID.
	sellerPayee map[string]uuid.UUID
	// payees are the budget's payees' names, and the other way round.
	payees    map[uuid.UUID]string
	payeeByID map[string]uuid.UUID
	// lastAccount and lastCategory are what each payee last used.
	lastAccount  map[uuid.UUID]uuid.UUID
	lastCategory map[uuid.UUID]uuid.UUID
	// carrierAccount is the account a carrier pays from.
	carrierAccount map[uuid.UUID]uuid.UUID
}

type matchGuess struct {
	payee    string
	account  uuid.NullUUID
	category uuid.NullUUID
	note     string
}

type matchResult struct {
	status      string
	transaction *matchTx
	elsewhere   string
	suggestion  uuid.NullUUID
	candidates  []scoredTx
	guess       matchGuess
}

// matchInvoices works out each invoice's status, candidates and guess, in
// the order given.
func matchInvoices(in matchInput) []matchResult {
	out := make([]matchResult, len(in.invoices))
	type pair struct {
		inv, tx int
		score   int
		days    int
	}
	var pairs []pair
	for i, inv := range in.invoices {
		r := &out[i]
		switch {
		case in.recorded[inv.number].id != uuid.Nil:
			tx := in.recorded[inv.number]
			r.status, r.transaction = invoiceRecorded, &tx
			continue
		case in.elsewhere[inv.number] != "":
			r.status, r.elsewhere = invoiceElsewhere, in.elsewhere[inv.number]
			continue
		case inv.dismissed:
			r.status = invoiceDismissed
		default:
			r.status = invoiceUnrecorded
		}
		for j, tx := range in.purchases {
			days := daysApart(inv.day, tx.day)
			if tx.paid != inv.amount || days > matchWindow {
				continue
			}
			score := scoreMatch(in, inv, tx, days)
			r.candidates = append(r.candidates, scoredTx{matchTx: tx, score: score})
			if !inv.dismissed {
				pairs = append(pairs, pair{inv: i, tx: j, score: score, days: days})
			}
		}
		slices.SortStableFunc(r.candidates, func(a, b scoredTx) int {
			return cmp.Or(b.score-a.score, daysApart(inv.day, a.day)-daysApart(inv.day, b.day), a.day.Compare(b.day))
		})
	}
	// One to one, best first: score, then fewest days, then the earliest.
	slices.SortStableFunc(pairs, func(a, b pair) int {
		ia, ib := in.invoices[a.inv], in.invoices[b.inv]
		return cmp.Or(b.score-a.score, a.days-b.days, ia.issuedAt.Compare(ib.issuedAt),
			in.purchases[a.tx].day.Compare(in.purchases[b.tx].day), strings.Compare(ia.number, ib.number),
			strings.Compare(in.purchases[a.tx].id.String(), in.purchases[b.tx].id.String()))
	})
	invoiceTaken := map[int]bool{}
	txTaken := map[int]bool{}
	for _, p := range pairs {
		if invoiceTaken[p.inv] || txTaken[p.tx] {
			continue
		}
		invoiceTaken[p.inv], txTaken[p.tx] = true, true
		if p.score >= suggestAt {
			r := &out[p.inv]
			r.status = invoiceSuggested
			r.suggestion = uuid.NullUUID{UUID: in.purchases[p.tx].id, Valid: true}
		}
	}
	for i, inv := range in.invoices {
		if s := out[i].status; s == invoiceUnrecorded || s == invoiceDismissed {
			out[i].guess = guessTransaction(in, inv)
		}
	}
	return out
}

// scoreMatch is how well a purchase days apart fits an invoice.
func scoreMatch(in matchInput, inv matchInvoice, tx matchTx, days int) int {
	score := matchWindow + 1 - days
	if learned, ok := in.sellerPayee[inv.taxID]; ok && inv.taxID != "" && tx.payeeID.Valid && tx.payeeID.UUID == learned {
		score += 4
	}
	if namesMeet(tx.payee, inv.brand) || namesMeet(tx.payee, sellerShortName(inv.name)) {
		score += 2
	}
	return score
}

// namesMeet reports whether one name contains the other, ignoring case
// and spaces; empty names meet nothing.
func namesMeet(a, b string) bool {
	norm := func(s string) string { return strings.ToLower(strings.Join(strings.Fields(s), "")) }
	a, b = norm(a), norm(b)
	if a == "" || b == "" {
		return false
	}
	return strings.Contains(a, b) || strings.Contains(b, a)
}

// sellerShortName is a company's name before 股份有限公司 or 有限公司, which
// is what people call it.
func sellerShortName(name string) string {
	name = strings.TrimSpace(name)
	for _, suffix := range []string{"股份有限公司", "有限公司"} {
		if i := strings.Index(name, suffix); i == 0 {
			return name
		} else if i > 0 {
			return strings.TrimSpace(name[:i])
		}
	}
	return name
}

// guessTransaction is what a new transaction for the invoice would be.
func guessTransaction(in matchInput, inv matchInvoice) matchGuess {
	var g matchGuess
	payeeID := uuid.NullUUID{}
	if id, ok := in.sellerPayee[inv.taxID]; ok && inv.taxID != "" {
		g.payee, payeeID = in.payees[id], uuid.NullUUID{UUID: id, Valid: true}
	}
	if g.payee == "" {
		g.payee = strings.TrimSpace(inv.brand)
		if g.payee == "" {
			g.payee = sellerShortName(inv.name)
		}
		if id, ok := in.payeeByID[g.payee]; ok {
			payeeID = uuid.NullUUID{UUID: id, Valid: true}
		}
	}
	if inv.carrier.Valid {
		if a, ok := in.carrierAccount[inv.carrier.UUID]; ok {
			g.account = uuid.NullUUID{UUID: a, Valid: true}
		}
	}
	if payeeID.Valid {
		if a, ok := in.lastAccount[payeeID.UUID]; ok && !g.account.Valid {
			g.account = uuid.NullUUID{UUID: a, Valid: true}
		}
		if c, ok := in.lastCategory[payeeID.UUID]; ok {
			g.category = uuid.NullUUID{UUID: c, Valid: true}
		}
	}
	g.note = itemsNote(inv.items)
	return g
}

// noteItems is how long a note made of items gets.
const noteItems = 60

// itemsNote lists an invoice's items as a note.
func itemsNote(items []string) string {
	var names []string
	for _, it := range items {
		if it = strings.TrimSpace(it); it != "" {
			names = append(names, it)
		}
	}
	note := strings.Join(names, "、")
	if utf8.RuneCountInString(note) > noteItems {
		note = string([]rune(note)[:noteItems-1]) + "…"
	}
	return note
}

// daysApart is how many days lie between two dates.
func daysApart(a, b time.Time) int {
	d := int(a.Sub(b).Hours() / 24)
	if d < 0 {
		d = -d
	}
	return d
}
