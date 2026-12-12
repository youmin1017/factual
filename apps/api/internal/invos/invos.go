// Package invos reads a user's e-invoices from the 發票存摺 app's MCP server
// (ADR-210): https://mdata-mcp.invos.com.tw/invoice/mcp, streamable HTTP,
// a key of the user's own as the bearer token, read-only tools
// get_current_invoice_period and list_invoices(period, page).
//
// What the server answers is written for models, not a versioned API, so
// this package is the only reader of it and reads it strictly: an answer
// that does not parse is an error, never guessed at. Another source of
// invoices would replace this package only.
//
// The key is the user's: it is sent in the Authorization header and never
// logged or put into an error.
package invos

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// DefaultURL is 發票存摺's MCP server.
const DefaultURL = "https://mdata-mcp.invos.com.tw/invoice/mcp"

// ErrUnauthorized is a key the server refused (deleted, expired or
// disabled in the app).
var ErrUnauthorized = errors.New("invos: the key was refused")

// Taipei is Taiwan's time, in which an invoice's day is counted (no
// daylight saving since 1979, so a fixed zone needs no tz database).
var Taipei = time.FixedZone("Asia/Taipei", 8*60*60)

// Invoice is one e-invoice.
type Invoice struct {
	// Number is its number, two capital letters and eight digits.
	Number string
	// Period is the two-month period it belongs to, as 11512.
	Period string
	// IssuedAt is when it was issued.
	IssuedAt time.Time
	// Amount is what it was for, in whole TWD.
	Amount int64
	// Currency is what it was issued in (Amount is always TWD).
	Currency string
	// Prize is what it won in the receipt lottery, in TWD.
	Prize   int64
	Seller  Seller
	Carrier *Carrier
	Items   []Item
}

// Day is the invoice's day in Taiwan.
func (i Invoice) Day() time.Time {
	t := i.IssuedAt.In(Taipei)
	return time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.UTC)
}

// Seller is who issued an invoice.
type Seller struct {
	TaxID string
	Name  string
	// Brand is the name the shop is known by (parent_name), when given.
	Brand string
}

// Carrier is what collected an invoice: its type and code are who it is,
// its name (set in the app) is only shown.
type Carrier struct {
	Type    string
	Barcode string
	Name    string
}

// Hash is the SHA-256 of the carrier's code, which is what is kept of it.
func (c Carrier) Hash() []byte {
	h := sha256.Sum256([]byte(c.Barcode))
	return h[:]
}

// Item is one line of an invoice.
type Item struct {
	Name     string  `json:"name"`
	Quantity float64 `json:"quantity"`
	Amount   float64 `json:"amount"`
}

// Client calls the MCP server.
type Client struct {
	url  string
	http *http.Client
}

// New is a client of the server at url (DefaultURL when empty).
func New(url string) *Client {
	if url == "" {
		url = DefaultURL
	}
	return &Client{url: url, http: &http.Client{Timeout: 30 * time.Second}}
}

// Session is a connection made with one key.
type Session struct {
	cs      *mcp.ClientSession
	refused *atomic.Bool
}

// Open connects with the key; ErrUnauthorized when it is refused.
func (c *Client) Open(ctx context.Context, key string) (*Session, error) {
	if c == nil {
		return nil, errors.New("invos: no client")
	}
	refused := new(atomic.Bool)
	hc := *c.http
	base := hc.Transport
	if base == nil {
		base = http.DefaultTransport
	}
	hc.Transport = bearer{key: key, base: base, refused: refused}
	transport := &mcp.StreamableClientTransport{
		Endpoint:             c.url,
		HTTPClient:           &hc,
		MaxRetries:           -1,
		DisableStandaloneSSE: true,
	}
	client := mcp.NewClient(&mcp.Implementation{Name: "factual", Version: "1"}, nil)
	cs, err := client.Connect(ctx, transport, nil)
	if err != nil {
		return nil, fail(refused, "connect", err)
	}
	return &Session{cs: cs, refused: refused}, nil
}

// Close ends the session.
func (s *Session) Close() error { return s.cs.Close() }

// Check asks for the current period, which needs a working key.
func (s *Session) Check(ctx context.Context) error {
	text, err := s.call(ctx, "get_current_invoice_period", map[string]any{})
	if err != nil {
		return err
	}
	var out struct {
		Period string `json:"period"`
	}
	if err := json.Unmarshal(text, &out); err != nil {
		return fmt.Errorf("invos: read the current period: %w", err)
	}
	if !periodPattern.MatchString(out.Period) {
		return fmt.Errorf("invos: the current period %q is not a period", out.Period)
	}
	return nil
}

// maxPages stops a server that keeps saying there is more.
const maxPages = 50

// List reads every page of a period's invoices, so what it returns is the
// whole period.
func (s *Session) List(ctx context.Context, period string) ([]Invoice, error) {
	if !periodPattern.MatchString(period) {
		return nil, fmt.Errorf("invos: %q is not a period", period)
	}
	var all []Invoice
	for page := 1; ; page++ {
		text, err := s.call(ctx, "list_invoices", map[string]any{"period": period, "page": page})
		if err != nil {
			return nil, err
		}
		invoices, pages, err := parsePage(text)
		if err != nil {
			return nil, fmt.Errorf("invos: period %s page %d: %w", period, page, err)
		}
		all = append(all, invoices...)
		if page >= pages {
			break
		}
		if page >= maxPages {
			return nil, fmt.Errorf("invos: period %s has more than %d pages", period, maxPages)
		}
	}
	return all, nil
}

// call runs a tool and gives its answer's JSON.
func (s *Session) call(ctx context.Context, name string, args map[string]any) ([]byte, error) {
	res, err := s.cs.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: args})
	if err != nil {
		return nil, fail(s.refused, name, err)
	}
	var text strings.Builder
	for _, c := range res.Content {
		if t, ok := c.(*mcp.TextContent); ok {
			text.WriteString(t.Text)
		}
	}
	if res.IsError {
		return nil, fmt.Errorf("invos: %s: %s", name, clip(text.String()))
	}
	if res.StructuredContent != nil {
		data, err := json.Marshal(res.StructuredContent)
		if err != nil {
			return nil, fmt.Errorf("invos: %s: %w", name, err)
		}
		return data, nil
	}
	if text.Len() == 0 {
		return nil, fmt.Errorf("invos: %s answered nothing", name)
	}
	return []byte(text.String()), nil
}

// fail is err, or ErrUnauthorized when the server refused the key.
func fail(refused *atomic.Bool, what string, err error) error {
	if refused.Load() {
		return ErrUnauthorized
	}
	return fmt.Errorf("invos: %s: %w", what, err)
}

func clip(s string) string {
	if r := []rune(s); len(r) > 200 {
		return string(r[:200]) + "…"
	}
	return s
}

// bearer sends the key and notes a refusal.
type bearer struct {
	key     string
	base    http.RoundTripper
	refused *atomic.Bool
}

func (b bearer) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set("Authorization", "Bearer "+b.key)
	resp, err := b.base.RoundTrip(r)
	if err == nil && (resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden) {
		b.refused.Store(true)
	}
	return resp, err
}

var (
	numberPattern = regexp.MustCompile(`^[A-Z]{2}[0-9]{8}$`)
	periodPattern = regexp.MustCompile(`^[0-9]{3}(02|04|06|08|10|12)$`)
)

// The answer of list_invoices, as much of it as is read.
type wirePage struct {
	Invoices *[]wireInvoice `json:"invoices"`
	Paging   *struct {
		TotalPages *int `json:"total_pages"`
	} `json:"paging"`
}

type wireInvoice struct {
	Number   string       `json:"invoice_number"`
	Term     string       `json:"term"`
	DateTime string       `json:"invoice_datetime"`
	Currency string       `json:"currency"`
	Local    json.Number  `json:"local_price"`
	Winning  *json.Number `json:"winning_amount"`
	Seller   *struct {
		TaxID  string `json:"tax_id"`
		Name   string `json:"name"`
		Parent string `json:"parent_name"`
	} `json:"seller"`
	Carrier *struct {
		Type    string `json:"type"`
		Barcode string `json:"barcode"`
		Name    string `json:"name"`
	} `json:"carrier"`
	Items []struct {
		Name     string      `json:"name"`
		Quantity json.Number `json:"quantity"`
		Total    json.Number `json:"total_price"`
	} `json:"items"`
}

// parsePage reads one page: its invoices and how many pages there are.
func parsePage(data []byte) ([]Invoice, int, error) {
	dec := json.NewDecoder(strings.NewReader(string(data)))
	dec.UseNumber()
	var page wirePage
	if err := dec.Decode(&page); err != nil {
		return nil, 0, err
	}
	if page.Invoices == nil {
		return nil, 0, errors.New("no invoices in the answer")
	}
	if page.Paging == nil || page.Paging.TotalPages == nil {
		return nil, 0, errors.New("no paging in the answer")
	}
	out := make([]Invoice, 0, len(*page.Invoices))
	for i, w := range *page.Invoices {
		inv, err := w.invoice()
		if err != nil {
			return nil, 0, fmt.Errorf("invoice %d: %w", i+1, err)
		}
		out = append(out, inv)
	}
	return out, *page.Paging.TotalPages, nil
}

func (w wireInvoice) invoice() (Invoice, error) {
	inv := Invoice{Number: w.Number, Period: w.Term, Currency: w.Currency}
	if !numberPattern.MatchString(w.Number) {
		return inv, fmt.Errorf("number %q", w.Number)
	}
	if !periodPattern.MatchString(w.Term) {
		return inv, fmt.Errorf("%s: period %q", w.Number, w.Term)
	}
	at, err := time.Parse("2006-01-02 15:04:05 -0700", w.DateTime)
	if err != nil {
		return inv, fmt.Errorf("%s: time %q", w.Number, w.DateTime)
	}
	inv.IssuedAt = at
	if inv.Amount, err = wholeTWD(w.Local.String()); err != nil {
		return inv, fmt.Errorf("%s: amount %q", w.Number, w.Local)
	}
	if inv.Currency == "" {
		inv.Currency = "TWD"
	}
	if w.Winning != nil {
		if inv.Prize, err = wholeTWD(w.Winning.String()); err != nil {
			return inv, fmt.Errorf("%s: prize %q", w.Number, w.Winning.String())
		}
	}
	if w.Seller == nil {
		return inv, fmt.Errorf("%s: no seller", w.Number)
	}
	inv.Seller = Seller{TaxID: strings.TrimSpace(w.Seller.TaxID), Name: strings.TrimSpace(w.Seller.Name), Brand: strings.TrimSpace(w.Seller.Parent)}
	if c := w.Carrier; c != nil && c.Type != "" && c.Barcode != "" {
		inv.Carrier = &Carrier{Type: c.Type, Barcode: c.Barcode, Name: strings.TrimSpace(c.Name)}
	}
	inv.Items = make([]Item, 0, len(w.Items))
	for _, it := range w.Items {
		q, err := decimal(string(it.Quantity))
		if err != nil {
			return inv, fmt.Errorf("%s: quantity %q", w.Number, it.Quantity)
		}
		t, err := decimal(string(it.Total))
		if err != nil {
			return inv, fmt.Errorf("%s: item amount %q", w.Number, it.Total)
		}
		inv.Items = append(inv.Items, Item{Name: strings.TrimSpace(it.Name), Quantity: q, Amount: t})
	}
	return inv, nil
}

// wholeTWD reads an amount ("29", "29.0000") in whole 元, rounding the
// rare fraction a converted amount has.
func wholeTWD(s string) (int64, error) {
	f, err := decimal(s)
	if err != nil {
		return 0, err
	}
	return int64(math.Round(f)), nil
}

func decimal(s string) (float64, error) {
	s = strings.TrimSpace(s)
	if s == "" {
		return 0, errors.New("empty")
	}
	f, err := strconv.ParseFloat(s, 64)
	if err != nil || math.IsNaN(f) || math.IsInf(f, 0) || math.Abs(f) > 1e12 {
		return 0, errors.New("not a number")
	}
	return f, nil
}
