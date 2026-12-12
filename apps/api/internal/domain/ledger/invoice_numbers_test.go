package ledger

import "testing"

func TestNormalizeInvoiceNumber(t *testing.T) {
	cases := []struct {
		in, want string
		ok       bool
	}{
		{"XY12345678", "XY12345678", true},
		{" xy-1234 5678 ", "XY12345678", true},
		{"ＸＹ１２３４５６７８", "XY12345678", true},
		{"", "", true},
		{"   ", "", true},
		{"XY1234567", "XY1234567", false},
		{"X112345678", "X112345678", false},
		{"XY123456789", "XY123456789", false},
		{"發票XY12345678", "發票XY12345678", false},
	}
	for _, c := range cases {
		got, ok := NormalizeInvoiceNumber(c.in)
		if got != c.want || ok != c.ok {
			t.Errorf("NormalizeInvoiceNumber(%q) = %q, %v; want %q, %v", c.in, got, ok, c.want, c.ok)
		}
	}
}
