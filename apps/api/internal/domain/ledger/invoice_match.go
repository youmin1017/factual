package ledger

import (
	"cmp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"factual/apps/api/internal/invos"
)

// Matching invoices to transactions (ADR-211), pure: what the page shows
// for each of a period's invoices in one budget.

// matchWindow is how many days apart an invoice and its transaction may be
// (a card purchase is often recorded on the day it posts).
const matchWindow = 3

// suggestAt is the score a pair needs to be suggested: the same day, or a
// day apart with the payee's name, or anything with the learned payee.
const suggestAt = 2

// othersMax is how many purchases of another amount an invoice lists to
// pick from by hand (ADR-232).
const othersMax = 8

// comboSpan is how close in time invoices suggested together on one
// payment were issued (ADR-217: a delivery app's food and fee).
const comboSpan = 60 * time.Minute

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
	items     []invos.Item
	dismissed bool
}

// matchTx is a transaction as matching sees it.
type matchTx struct {
	id      uuid.UUID
	day     time.Time
	payeeID uuid.NullUUID
	payee   string
	account uuid.UUID
	// category is the one that spent most, uuid.Nil for none (shown only).
	category uuid.UUID
	note     string
	paid     int64
	// numbers are the invoices it carries (ADR-217).
	numbers []string
	// left is what its invoices do not explain of what it paid.
	left int64
	// unconfirmed: it pays from the suspense account, a shared expense the
	// owner paid that someone else recorded (ADR-223).
	unconfirmed bool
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
	// purchases are the budget's purchases around the period with something
	// left to explain (left > 0).
	purchases []matchTx
	// nearby are all of the budget's purchases around the period, whatever
	// their invoices explain of them: those an invoice lists by hand when
	// its amount is not what they paid (ADR-232).
	nearby []matchTx
	// sellerPayees are the payees learned for a seller's tax ID, the latest
	// first (ADR-215).
	sellerPayees map[string][]uuid.UUID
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
	// together are the other invoices suggested on the same transaction.
	together   []string
	candidates []scoredTx
	// others are purchases within the window that are not candidates (a
	// coupon, a fee billed apart), never suggested (ADR-232).
	others []scoredTx
	// brand is what the budget calls the seller, brands what it was recorded as.
	brand  string
	brands []string
	guess  matchGuess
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
			if tx.left != inv.amount || days > matchWindow {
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
	matchCombos(in, out, invoiceTaken, txTaken)
	for i, inv := range in.invoices {
		r := &out[i]
		if r.status != invoiceRecorded && r.status != invoiceElsewhere {
			r.others = otherPurchases(in, inv, r.candidates)
		}
		r.guess = guessTransaction(in, inv)
		r.brand = r.guess.payee
		if r.transaction != nil && r.transaction.payee != "" {
			r.brand = r.transaction.payee
		}
		for _, id := range in.sellerPayees[inv.taxID] {
			if name := in.payees[id]; name != "" && inv.taxID != "" {
				r.brands = append(r.brands, name)
			}
		}
	}
	return out
}

// matchCombos suggests invoices left without a suggestion together on a
// purchase: two or three issued within comboSpan whose amounts add up to
// what is left of it (ADR-217), best score first.
func matchCombos(in matchInput, out []matchResult, invoiceTaken, txTaken map[int]bool) {
	var free []int
	for i := range in.invoices {
		if out[i].status == invoiceUnrecorded && !invoiceTaken[i] {
			free = append(free, i)
		}
	}
	if len(free) < 2 {
		return
	}
	slices.SortStableFunc(free, func(a, b int) int {
		return cmp.Or(in.invoices[a].issuedAt.Compare(in.invoices[b].issuedAt), strings.Compare(in.invoices[a].number, in.invoices[b].number))
	})
	type combo struct {
		tx      int
		members []int
		score   int
	}
	var combos []combo
	// groups lists the sets of two or three free invoices within comboSpan.
	var groups [][]int
	for a := range free {
		for b := a + 1; b < len(free) && in.invoices[free[b]].issuedAt.Sub(in.invoices[free[a]].issuedAt) <= comboSpan; b++ {
			groups = append(groups, []int{free[a], free[b]})
			for c := b + 1; c < len(free) && in.invoices[free[c]].issuedAt.Sub(in.invoices[free[a]].issuedAt) <= comboSpan; c++ {
				groups = append(groups, []int{free[a], free[b], free[c]})
			}
		}
	}
	for j, tx := range in.purchases {
		if txTaken[j] {
			continue
		}
		for _, g := range groups {
			var sum int64
			score, ok := 0, true
			for _, i := range g {
				inv := in.invoices[i]
				days := daysApart(inv.day, tx.day)
				if days > matchWindow {
					ok = false
					break
				}
				sum += inv.amount
				score += scoreMatch(in, inv, tx, days)
			}
			if ok && sum == tx.left && score >= suggestAt*len(g) {
				combos = append(combos, combo{tx: j, members: g, score: score / len(g)})
			}
		}
	}
	slices.SortStableFunc(combos, func(a, b combo) int {
		return cmp.Or(b.score-a.score, len(a.members)-len(b.members),
			in.purchases[a.tx].day.Compare(in.purchases[b.tx].day),
			strings.Compare(in.invoices[a.members[0]].number, in.invoices[b.members[0]].number))
	})
	for _, c := range combos {
		if txTaken[c.tx] || slices.ContainsFunc(c.members, func(i int) bool { return invoiceTaken[i] }) {
			continue
		}
		txTaken[c.tx] = true
		tx := in.purchases[c.tx]
		for _, i := range c.members {
			invoiceTaken[i] = true
			r := &out[i]
			r.status = invoiceSuggested
			r.suggestion = uuid.NullUUID{UUID: tx.id, Valid: true}
			for _, k := range c.members {
				if k != i {
					r.together = append(r.together, in.invoices[k].number)
				}
			}
			if !slices.ContainsFunc(r.candidates, func(s scoredTx) bool { return s.id == tx.id }) {
				r.candidates = append([]scoredTx{{matchTx: tx, score: c.score}}, r.candidates...)
			}
		}
	}
}

// otherPurchases are the purchases within the window an invoice may still
// be on though their amount is not its own (ADR-232): a coupon took off
// what the seller billed, or another invoice of the same payment already
// explains it. Best fitting by name first, then nearest in amount, then
// in days; at most othersMax.
func otherPurchases(in matchInput, inv matchInvoice, candidates []scoredTx) []scoredTx {
	var out []scoredTx
	for _, tx := range in.nearby {
		days := daysApart(inv.day, tx.day)
		if days > matchWindow || slices.ContainsFunc(candidates, func(c scoredTx) bool { return c.id == tx.id }) {
			continue
		}
		out = append(out, scoredTx{matchTx: tx, score: scoreMatch(in, inv, tx, days)})
	}
	off := func(t scoredTx) int64 {
		d := t.left - inv.amount
		if d < 0 {
			return -d
		}
		return d
	}
	slices.SortStableFunc(out, func(a, b scoredTx) int {
		return cmp.Or(b.score-a.score, cmp.Compare(off(a), off(b)),
			daysApart(inv.day, a.day)-daysApart(inv.day, b.day), a.day.Compare(b.day),
			strings.Compare(a.id.String(), b.id.String()))
	})
	if len(out) > othersMax {
		out = out[:othersMax]
	}
	return out
}

// scoreMatch is how well a purchase days apart fits an invoice.
func scoreMatch(in matchInput, inv matchInvoice, tx matchTx, days int) int {
	score := matchWindow + 1 - days
	if inv.taxID != "" && tx.payeeID.Valid && slices.Contains(in.sellerPayees[inv.taxID], tx.payeeID.UUID) {
		score += 4
	}
	if namesMeet(tx.payee, inv.brand) || namesMeet(tx.payee, sellerShortName(inv.name)) {
		score += 2
	}
	// Paid from the account its carrier pays from (ADR-216).
	if inv.carrier.Valid && in.carrierAccount[inv.carrier.UUID] == tx.account && tx.account != uuid.Nil {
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

// guessTransaction is what a new transaction for the invoice would be: its
// payee is the one the seller was last recorded as, else its brand, else
// its short name (ADR-215).
func guessTransaction(in matchInput, inv matchInvoice) matchGuess {
	var g matchGuess
	payeeID := uuid.NullUUID{}
	if learned := in.sellerPayees[inv.taxID]; len(learned) > 0 && inv.taxID != "" {
		g.payee, payeeID = in.payees[learned[0]], uuid.NullUUID{UUID: learned[0], Valid: true}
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
	g.note = itemsNote([][]invos.Item{inv.items})
	return g
}

// noteItems is how long a note made of items gets.
const noteItems = 100

// itemsNote lists invoices' items as a note (ADR-218): names, ×quantity
// when not one, an invoice's items separated by 、 and invoices by ；.
func itemsNote(invoices [][]invos.Item) string {
	var parts []string
	for _, items := range invoices {
		var names []string
		for _, it := range items {
			name := strings.TrimSpace(it.Name)
			if name == "" {
				continue
			}
			if it.Quantity != 1 && it.Quantity > 0 {
				name += " ×" + strconv.FormatFloat(it.Quantity, 'f', -1, 64)
			}
			names = append(names, name)
		}
		if len(names) > 0 {
			parts = append(parts, strings.Join(names, "、"))
		}
	}
	note := strings.Join(parts, "；")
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
