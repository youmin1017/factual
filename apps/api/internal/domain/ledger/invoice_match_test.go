package ledger

import (
	"testing"
	"time"

	"github.com/google/uuid"

	"factual/apps/api/internal/invos"
)

func nov(d int) time.Time { return time.Date(2026, 11, d, 0, 0, 0, 0, time.UTC) }

func TestMatchInvoices(t *testing.T) {
	bakery, mart, learned := uuid.New(), uuid.New(), uuid.New()
	card, bank, easycard := uuid.New(), uuid.New(), uuid.New()
	food, groceries := uuid.New(), uuid.New()
	ticket := uuid.New()

	inv := func(number string, d int, amount int64, taxID, name, brand string) matchInvoice {
		return matchInvoice{id: uuid.New(), number: number, day: nov(d), issuedAt: nov(d).Add(12 * time.Hour),
			amount: amount, taxID: taxID, name: name, brand: brand}
	}
	tx := func(d int, paid int64, payee string, payeeID uuid.UUID) matchTx {
		return matchTx{id: uuid.New(), day: nov(d), paid: paid, left: paid, payee: payee, payeeID: uuid.NullUUID{UUID: payeeID, Valid: payeeID != uuid.Nil}, account: card}
	}

	recorded := inv("AA00000001", 3, 120, "11111111", "某麵包店", "")
	elsewhere := inv("AA00000002", 3, 50, "", "", "")
	sameDay := inv("AA00000003", 5, 80, "22222222", "大大超市股份有限公司信義分公司", "大大超市")
	learnedSeller := inv("AA00000004", 7, 300, "33333333", "某某企業有限公司", "")
	farApart := inv("AA00000005", 10, 45, "", "小吃店", "")
	twoForOne := inv("AA00000006", 12, 60, "", "飲料店", "")
	twoForOneLater := inv("AA00000007", 12, 60, "", "飲料店", "")
	twoForOneLater.issuedAt = twoForOneLater.issuedAt.Add(time.Hour)
	dismissed := inv("AA00000008", 14, 99, "", "", "")
	dismissed.dismissed = true
	onCard := inv("AA00000009", 20, 35, "44444444", "捷運公司", "")
	onCard.carrier = uuid.NullUUID{UUID: ticket, Valid: true}
	onCard.items = []invos.Item{{Name: "單程票", Quantity: 1}, {Name: " ", Quantity: 1}, {Name: "加值", Quantity: 2}}
	newSeller := inv("AA00000010", 21, 500, "55555555", "全新商行股份有限公司", "")

	txSameDay := tx(5, 80, "大大超市", mart)
	txLearned := tx(9, 300, "隨便寫的", learned)
	txFar := tx(13, 45, "", uuid.Nil)
	txDrink := tx(12, 60, "", uuid.Nil)
	txDismissed := tx(14, 99, "", uuid.Nil)
	txWrongAmount := tx(5, 81, "大大超市", mart)

	in := matchInput{
		invoices:  []matchInvoice{recorded, elsewhere, sameDay, learnedSeller, farApart, twoForOne, twoForOneLater, dismissed, onCard, newSeller},
		recorded:  map[string]matchTx{"AA00000001": tx(3, 120, "某麵包店", bakery)},
		elsewhere: map[string]string{"AA00000002": "公司帳"},
		purchases: []matchTx{txSameDay, txLearned, txFar, txDrink, txDismissed, txWrongAmount},
		sellerPayees: map[string][]uuid.UUID{
			"33333333": {learned},
			"44444444": {learned},
		},
		payees:         map[uuid.UUID]string{bakery: "某麵包店", mart: "大大超市", learned: "捷運"},
		payeeByID:      map[string]uuid.UUID{"某麵包店": bakery, "大大超市": mart, "捷運": learned},
		lastAccount:    map[uuid.UUID]uuid.UUID{learned: bank, mart: card},
		lastCategory:   map[uuid.UUID]uuid.UUID{learned: food, mart: groceries},
		carrierAccount: map[uuid.UUID]uuid.UUID{ticket: easycard},
	}
	out := matchInvoices(in)
	status := func(i int) string { return out[i].status }

	if status(0) != invoiceRecorded || out[0].transaction == nil || out[0].transaction.payee != "某麵包店" {
		t.Errorf("recorded: %+v", out[0])
	}
	if status(1) != invoiceElsewhere || out[1].elsewhere != "公司帳" {
		t.Errorf("elsewhere: %+v", out[1])
	}
	// Same day (4) and the brand in the payee (2).
	if status(2) != invoiceSuggested || out[2].suggestion.UUID != txSameDay.id || out[2].candidates[0].score != 6 {
		t.Errorf("same day: %+v", out[2])
	}
	if len(out[2].candidates) != 1 {
		t.Errorf("a purchase of another amount is no candidate: %+v", out[2].candidates)
	}
	// Two days apart (2) with the learned payee (4).
	if status(3) != invoiceSuggested || out[3].suggestion.UUID != txLearned.id || out[3].candidates[0].score != 6 {
		t.Errorf("learned seller: %+v", out[3])
	}
	// Three days apart and nothing else: a candidate, not a suggestion.
	if status(4) != invoiceUnrecorded || out[4].suggestion.Valid || len(out[4].candidates) != 1 || out[4].candidates[0].score != 1 {
		t.Errorf("far apart: %+v", out[4])
	}
	// One purchase, two invoices of its amount: the earlier gets it.
	if status(5) != invoiceSuggested || out[5].suggestion.UUID != txDrink.id {
		t.Errorf("two for one, first: %+v", out[5])
	}
	if status(6) != invoiceUnrecorded || len(out[6].candidates) != 1 {
		t.Errorf("two for one, second: %+v", out[6])
	}
	// Dismissed takes nothing, though the purchase fits.
	if status(7) != invoiceDismissed || out[7].suggestion.Valid {
		t.Errorf("dismissed: %+v", out[7])
	}
	// The carrier's account wins over the payee's; the learned payee's category.
	g := out[8].guess
	if status(8) != invoiceUnrecorded || g.payee != "捷運" || g.account.UUID != easycard || g.category.UUID != food || g.note != "單程票、加值 ×2" {
		t.Errorf("on a card: %+v", out[8])
	}
	// Nothing learned: the company's short name, nothing else.
	g = out[9].guess
	if g.payee != "全新商行" || g.account.Valid || g.category.Valid {
		t.Errorf("a new seller: %+v", g)
	}
}

func TestMatchGuessesByBrand(t *testing.T) {
	mart, card, groceries := uuid.New(), uuid.New(), uuid.New()
	in := matchInput{
		invoices:     []matchInvoice{{id: uuid.New(), number: "AA00000001", day: nov(1), amount: 10, brand: "大大超市", name: "大大股份有限公司"}},
		payees:       map[uuid.UUID]string{mart: "大大超市"},
		payeeByID:    map[string]uuid.UUID{"大大超市": mart},
		lastAccount:  map[uuid.UUID]uuid.UUID{mart: card},
		lastCategory: map[uuid.UUID]uuid.UUID{mart: groceries},
	}
	g := matchInvoices(in)[0].guess
	if g.payee != "大大超市" || g.account.UUID != card || g.category.UUID != groceries {
		t.Errorf("guess = %+v", g)
	}
}

func TestSellerShortName(t *testing.T) {
	for in, want := range map[string]string{
		"三角商事股份有限公司南京分公司": "三角商事",
		"小林有限公司":          "小林",
		"路邊攤":             "路邊攤",
		"股份有限公司":          "股份有限公司",
	} {
		if got := sellerShortName(in); got != want {
			t.Errorf("sellerShortName(%q) = %q, want %q", in, got, want)
		}
	}
	if !namesMeet("全聯", "全聯福利中心") || !namesMeet("Seven Eleven", "seveneleven") || namesMeet("", "全聯") {
		t.Error("namesMeet")
	}
	long := make([]invos.Item, 60)
	for i := range long {
		long[i] = invos.Item{Name: "商品", Quantity: 1}
	}
	if n := len([]rune(itemsNote([][]invos.Item{long}))); n != noteItems {
		t.Errorf("a long note is %d runes", n)
	}
	// Invoices are separated by ；(ADR-218).
	two := [][]invos.Item{{{Name: "排骨飯", Quantity: 1}, {Name: "紅茶", Quantity: 0.5}}, {{Name: "外送服務費", Quantity: 1}}, {}}
	if got := itemsNote(two); got != "排骨飯、紅茶 ×0.5；外送服務費" {
		t.Errorf("itemsNote = %q", got)
	}
}

// ADR-215..217: several brands per company, what is left of a purchase,
// invoices together, the carrier's account.
func TestMatchFollowups(t *testing.T) {
	fruit, juice, other := uuid.New(), uuid.New(), uuid.New()
	card, easycard := uuid.New(), uuid.New()
	ticket := uuid.New()
	at := func(d, h, m int) time.Time { return time.Date(2026, 11, d, h, m, 0, 0, time.UTC) }
	inv := func(number string, issued time.Time, amount int64, taxID, name string) matchInvoice {
		return matchInvoice{id: uuid.New(), number: number, day: issued.Truncate(24 * time.Hour), issuedAt: issued, amount: amount, taxID: taxID, name: name}
	}
	tx := func(d int, paid, left int64, payee string, payeeID uuid.UUID, account uuid.UUID, numbers ...string) matchTx {
		return matchTx{id: uuid.New(), day: nov(d), paid: paid, left: left, payee: payee, account: account, numbers: numbers,
			payeeID: uuid.NullUUID{UUID: payeeID, Valid: payeeID != uuid.Nil}}
	}

	shop := inv("BB00000001", at(2, 10, 0), 65, "12345678", "澐怡商行")
	food := inv("BB00000002", at(4, 19, 0), 300, "", "某某餐廳")
	fee := inv("BB00000003", at(4, 19, 20), 39, "", "優食台灣股份有限公司")
	late := inv("BB00000004", at(4, 21, 0), 10, "", "某店")
	extra := inv("BB00000005", at(6, 12, 0), 30, "", "外送平台")
	bus := inv("BB00000006", at(8, 8, 0), 15, "", "客運")
	bus.carrier = uuid.NullUUID{UUID: ticket, Valid: true}

	txShop := tx(2, 65, 65, "果果迪", juice, card)
	txDelivery := tx(4, 339, 339, "Uber Eats", other, card)
	txHalf := tx(6, 130, 30, "外送", other, card, "BB00000099") // 100 of it already explained
	txBusCard := tx(9, 15, 15, "", uuid.Nil, card)
	txBusEasy := tx(9, 15, 15, "", uuid.Nil, easycard)

	in := matchInput{
		invoices:       []matchInvoice{shop, food, fee, late, extra, bus},
		purchases:      []matchTx{txShop, txDelivery, txHalf, txBusCard, txBusEasy},
		sellerPayees:   map[string][]uuid.UUID{"12345678": {fruit, juice}},
		payees:         map[uuid.UUID]string{fruit: "果果迪", juice: "果汁吧", other: "Uber Eats"},
		payeeByID:      map[string]uuid.UUID{"果果迪": fruit, "果汁吧": juice, "Uber Eats": other},
		carrierAccount: map[uuid.UUID]uuid.UUID{ticket: easycard},
	}
	out := matchInvoices(in)

	// Any brand learned for the company counts; the latest is the guess.
	if out[0].suggestion.UUID != txShop.id || out[0].candidates[0].score != 8 {
		t.Errorf("a company's second brand: %+v", out[0])
	}
	if out[0].brand != "果果迪" || len(out[0].brands) != 2 || out[0].brands[1] != "果汁吧" {
		t.Errorf("brands: %q %v", out[0].brand, out[0].brands)
	}
	// Nothing learned: the short name.
	if out[2].brand != "優食台灣" {
		t.Errorf("brand of a new seller: %q", out[2].brand)
	}
	// Food and fee, twenty minutes apart, add up to the delivery.
	if out[1].status != invoiceSuggested || out[1].suggestion.UUID != txDelivery.id || len(out[1].together) != 1 || out[1].together[0] != "BB00000003" {
		t.Errorf("food: %+v", out[1])
	}
	if out[2].status != invoiceSuggested || out[2].suggestion.UUID != txDelivery.id || out[2].together[0] != "BB00000002" {
		t.Errorf("fee: %+v", out[2])
	}
	// Issued two hours later, it is not part of the order.
	if out[3].status != invoiceUnrecorded || len(out[3].together) != 0 {
		t.Errorf("late: %+v", out[3])
	}
	// What is left of a purchase that carries an invoice already.
	if out[4].status != invoiceSuggested || out[4].suggestion.UUID != txHalf.id {
		t.Errorf("added to a transaction: %+v", out[4])
	}
	// Paid from the account the carrier pays from: +2.
	if out[5].suggestion.UUID != txBusEasy.id || out[5].candidates[0].score != 5 || out[5].candidates[1].score != 3 {
		t.Errorf("the carrier's account: %+v", out[5])
	}
}

func TestPeriodDue(t *testing.T) {
	now := time.Date(2027, 1, 2, 12, 0, 0, 0, invos.Taipei) // 11602 is current
	ago := func(h int) *time.Time { t := now.Add(-time.Duration(h) * time.Hour); return &t }
	settled := time.Date(2026, 11, 5, 0, 0, 0, 0, invos.Taipei)
	for _, c := range []struct {
		period  string
		fetched *time.Time
		want    bool
	}{
		{"11602", nil, true},
		{"11602", ago(1), false},
		{"11602", ago(13), true},
		{"11512", ago(13), true},   // ended two days ago: not settled
		{"11510", &settled, false}, // fetched after it settled
		{"11510", nil, true},       // never fetched
		{"11604", nil, false},      // not begun
	} {
		if got := periodDue(c.period, c.fetched, now); got != c.want {
			t.Errorf("periodDue(%s, %v) = %v", c.period, c.fetched, got)
		}
	}
}

func TestNormalizeInvoiceNumbers(t *testing.T) {
	got, ok := normalizeInvoiceNumbers([]string{"xy-12345678", "XY12345678", "", "ab 00000001"})
	if !ok || len(got) != 2 || got[0] != "XY12345678" || got[1] != "AB00000001" {
		t.Errorf("normalizeInvoiceNumbers = %v %v", got, ok)
	}
	if _, ok := normalizeInvoiceNumbers([]string{"XY1234"}); ok {
		t.Error("a short number")
	}
}

// A delivery paid less than its invoices say (a coupon), and its fee's
// invoice after the food's is on it (ADR-232): neither is a candidate, both
// list it among the others, the one with the payee's name first.
func TestMatchOtherAmounts(t *testing.T) {
	uber, card := uuid.New(), uuid.New()
	inv := func(number string, d int, amount int64, name, brand string) matchInvoice {
		return matchInvoice{id: uuid.New(), number: number, day: nov(d), issuedAt: nov(d).Add(12 * time.Hour),
			amount: amount, name: name, brand: brand}
	}
	food := inv("BB00000001", 5, 300, "某餐廳有限公司", "")
	fee := inv("BB00000002", 5, 30, "台灣優步國際股份有限公司", "Uber Eats")
	recorded := inv("BB00000003", 5, 90, "", "")

	// The order: 300 + 30 less a coupon of 50; the food's invoice is on it.
	order := matchTx{id: uuid.New(), day: nov(5), paid: 280, left: -20, payee: "Uber Eats",
		payeeID: uuid.NullUUID{UUID: uber, Valid: true}, account: card, numbers: []string{"BB00000009"}}
	near := matchTx{id: uuid.New(), day: nov(4), paid: 290, left: 290, account: card}
	exact := matchTx{id: uuid.New(), day: nov(6), paid: 30, left: 30, account: card}
	far := matchTx{id: uuid.New(), day: nov(12), paid: 300, left: 300, account: card}

	out := matchInvoices(matchInput{
		invoices:  []matchInvoice{food, fee, recorded},
		recorded:  map[string]matchTx{"BB00000003": near},
		purchases: []matchTx{near, exact, far},
		nearby:    []matchTx{order, near, exact, far},
		payees:    map[uuid.UUID]string{uber: "Uber Eats"},
		payeeByID: map[string]uuid.UUID{"Uber Eats": uber},
	})
	ids := func(xs []scoredTx) []uuid.UUID {
		var out []uuid.UUID
		for _, x := range xs {
			out = append(out, x.id)
		}
		return out
	}
	// The food: nothing paid 300 within three days. The order, the same
	// day, first; then, a day apart each, the nearer amount.
	if got := ids(out[0].others); len(got) != 3 || got[0] != order.id || got[1] != near.id || got[2] != exact.id {
		t.Errorf("food's others: %v (near %v, order %v, exact %v)", got, near.id, order.id, exact.id)
	}
	if len(out[0].candidates) != 0 || out[0].suggestion.Valid {
		t.Errorf("another amount is never suggested: %+v", out[0])
	}
	// The fee: the 30 is a candidate, so not among the others; the order,
	// by Uber Eats, comes before the nearer amount.
	if got := ids(out[1].others); len(got) != 2 || got[0] != order.id || got[1] != near.id {
		t.Errorf("fee's others: %v", got)
	}
	if len(out[1].candidates) != 1 || out[1].candidates[0].id != exact.id {
		t.Errorf("fee's candidates: %+v", out[1].candidates)
	}
	if out[2].others != nil {
		t.Errorf("a recorded invoice lists no others: %+v", out[2].others)
	}
}
