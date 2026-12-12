package ledger

import (
	"testing"
	"time"

	"github.com/google/uuid"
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
		return matchTx{id: uuid.New(), day: nov(d), paid: paid, payee: payee, payeeID: uuid.NullUUID{UUID: payeeID, Valid: payeeID != uuid.Nil}, account: card}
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
	onCard.items = []string{"單程票", " ", "加值"}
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
		sellerPayee: map[string]uuid.UUID{
			"33333333": learned,
			"44444444": learned,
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
	if status(8) != invoiceUnrecorded || g.payee != "捷運" || g.account.UUID != easycard || g.category.UUID != food || g.note != "單程票、加值" {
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
	long := make([]string, 30)
	for i := range long {
		long[i] = "商品"
	}
	if n := len([]rune(itemsNote(long))); n != noteItems {
		t.Errorf("a long note is %d runes", n)
	}
}
