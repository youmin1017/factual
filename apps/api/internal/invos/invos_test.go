package invos_test

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"factual/apps/api/internal/invos"
	"factual/apps/api/internal/invos/invostest"
)

const key = "inv_test_0000000000000000"

func TestList(t *testing.T) {
	fake := invostest.New(t, key, "11512")
	fake.PageSize = 2
	fake.SetPeriod("11512",
		invostest.Invoice{Number: "AB00000001", Time: "2026-12-11 20:50:51", Amount: "29", TaxID: "12345678", Seller: "某某商行股份有限公司南京分公司", Brand: "某某超市",
			CarrierType: "EK0002", Barcode: "card-1", CarrierName: "Sport", Items: []invostest.Item{{Name: "栗子", Quantity: "1.0000", Total: "29.0000"}}},
		invostest.Invoice{Number: "AB00000002", Time: "2026-12-01 00:10:00", Amount: "120.0000", TaxID: "87654321", Seller: "小吃店", CarrierType: "3J0002", Barcode: "/ABC1234", Prize: 200,
			Items: []invostest.Item{{Name: "便當", Quantity: "2", Total: "120"}}},
		invostest.Invoice{Number: "AB00000003", Time: "2026-11-30 23:59:00", Amount: "45", TaxID: "87654321", Seller: "小吃店"},
	)
	ctx := context.Background()
	s, err := invos.New(fake.URL()).Open(ctx, key)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	if err := s.Check(ctx); err != nil {
		t.Fatal(err)
	}
	got, err := s.List(ctx, "11512")
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 3 || fake.Lists.Load() != 2 {
		t.Fatalf("got %d invoices in %d calls, want 3 in 2", len(got), fake.Lists.Load())
	}
	first := got[0]
	if first.Number != "AB00000001" || first.Period != "11512" || first.Amount != 29 || first.Currency != "TWD" ||
		first.Seller != (invos.Seller{TaxID: "12345678", Name: "某某商行股份有限公司南京分公司", Brand: "某某超市"}) {
		t.Errorf("first = %+v", first)
	}
	if first.Carrier == nil || *first.Carrier != (invos.Carrier{Type: "EK0002", Barcode: "card-1", Name: "Sport"}) {
		t.Errorf("carrier = %+v", first.Carrier)
	}
	if len(first.Items) != 1 || first.Items[0] != (invos.Item{Name: "栗子", Quantity: 1, Amount: 29}) {
		t.Errorf("items = %+v", first.Items)
	}
	if want := time.Date(2026, 12, 11, 12, 50, 51, 0, time.UTC); !first.IssuedAt.Equal(want) {
		t.Errorf("issued at %v, want %v", first.IssuedAt, want)
	}
	if got[1].Amount != 120 || got[1].Prize != 200 || got[1].Items[0].Quantity != 2 {
		t.Errorf("second = %+v", got[1])
	}
	// Ten past midnight in Taipei is still the 1st, not the 30th in UTC.
	if d := got[1].Day(); d != time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC) {
		t.Errorf("day = %v", d)
	}
	if got[2].Carrier != nil {
		t.Errorf("an invoice without a carrier has %+v", got[2].Carrier)
	}

	empty, err := s.List(ctx, "11510")
	if err != nil || len(empty) != 0 {
		t.Errorf("an empty period: %v, %v", empty, err)
	}
	if _, err := s.List(ctx, "11511"); err == nil {
		t.Error("an odd month is a period")
	}
}

func TestRefusedKey(t *testing.T) {
	fake := invostest.New(t, key, "11512")
	ctx := context.Background()
	if _, err := invos.New(fake.URL()).Open(ctx, "inv_wrong"); !errors.Is(err, invos.ErrUnauthorized) {
		t.Fatalf("a wrong key: %v", err)
	}
	s, err := invos.New(fake.URL()).Open(ctx, key)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	fake.SetKey("inv_new")
	if _, err := s.List(ctx, "11512"); !errors.Is(err, invos.ErrUnauthorized) {
		t.Fatalf("a key deleted in the app: %v", err)
	}
}

func TestStrict(t *testing.T) {
	fake := invostest.New(t, key, "11512")
	fake.Break("11512")
	bad := []invostest.Invoice{
		{Number: "ab00000001", Time: "2026-12-11 20:50:51", Amount: "29"},
		{Number: "AB00000001", Time: "2026/12/11 20:50", Amount: "29"},
		{Number: "AB00000001", Time: "2026-12-11 20:50:51", Amount: "free"},
	}
	ctx := context.Background()
	s, err := invos.New(fake.URL()).Open(ctx, key)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	if _, err := s.List(ctx, "11512"); err == nil {
		t.Error("an answer without invoices was read")
	}
	for i, inv := range bad {
		period := fmt.Sprintf("1%02d02", i)
		fake.SetPeriod(period, inv)
		if _, err := s.List(ctx, period); err == nil {
			t.Errorf("%+v was read", inv)
		}
	}
	if _, err := invos.New("http://127.0.0.1:1/mcp").Open(ctx, key); err == nil || errors.Is(err, invos.ErrUnauthorized) {
		t.Errorf("an unreachable server: %v", err)
	}
}

func TestPeriods(t *testing.T) {
	taipei := func(y int, m time.Month, d, h int) time.Time { return time.Date(y, m, d, h, 0, 0, 0, invos.Taipei) }
	for _, c := range []struct {
		at   time.Time
		want string
	}{
		{taipei(2026, 12, 12, 9), "11512"},
		{taipei(2026, 11, 1, 0), "11512"},
		{taipei(2027, 1, 1, 0), "11602"},
		{taipei(2026, 2, 28, 23), "11502"},
		{taipei(2026, 3, 1, 0), "11504"},
		{time.Date(2026, 12, 31, 16, 30, 0, 0, time.UTC), "11602"}, // already 2027 in Taipei
	} {
		if got := invos.PeriodOf(c.at); got != c.want {
			t.Errorf("PeriodOf(%v) = %s, want %s", c.at, got, c.want)
		}
	}
	if got := invos.Shift("11602", -1); got != "11512" {
		t.Errorf("before 11602: %s", got)
	}
	if got := invos.Shift("11512", 1); got != "11602" {
		t.Errorf("after 11512: %s", got)
	}
	if got := invos.Shift("11504", -6); got != "11404" {
		t.Errorf("six before 11504: %s", got)
	}
	from, to, ok := invos.Span("11502")
	if !ok || from != time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC) || to != time.Date(2026, 2, 28, 0, 0, 0, 0, time.UTC) {
		t.Errorf("Span(11502) = %v %v %v", from, to, ok)
	}
	// 11512 ends on 12/31; three days later, in Taipei, it is settled.
	for _, c := range []struct {
		at   time.Time
		want bool
	}{
		{taipei(2026, 12, 20, 12), false},
		{taipei(2027, 1, 3, 23), false},
		{taipei(2027, 1, 4, 0), true},
		{time.Date(2027, 1, 3, 16, 0, 0, 0, time.UTC), true}, // 01/04 00:00 in Taipei
		{taipei(2027, 6, 1, 0), true},
	} {
		if got := invos.Settled("11512", c.at); got != c.want {
			t.Errorf("Settled(11512, %v) = %v", c.at, got)
		}
	}
	if invos.Settled("11513", taipei(2030, 1, 1, 0)) {
		t.Error("no period is settled")
	}
	for _, p := range []string{"11501", "1150", "abcde", "11514"} {
		if invos.ValidPeriod(p) {
			t.Errorf("%s is a period", p)
		}
	}
}
