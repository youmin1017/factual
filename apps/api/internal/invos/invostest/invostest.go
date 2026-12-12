// Package invostest is a fake of 發票存摺's MCP server for tests, built
// with the same SDK and answering in the shape the real one does. Its
// data is made up.
package invostest

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// Server serves invoices to whoever sends its key.
type Server struct {
	srv *httptest.Server
	// PageSize is how many invoices a page holds.
	PageSize int
	// Lists counts list_invoices calls.
	Lists atomic.Int32

	mu      sync.Mutex
	key     string
	current string
	periods map[string][]Invoice
	broken  map[string]bool
}

// Invoice is one made-up invoice.
type Invoice struct {
	Number string
	// Time is "2006-01-02 15:04:05" in Taiwan.
	Time   string
	Amount string
	Prize  int64
	TaxID  string
	Seller string
	Brand  string
	// CarrierType and Barcode say what collected it; none when empty.
	CarrierType string
	Barcode     string
	CarrierName string
	Items       []Item
}

// Item is a line of an invoice.
type Item struct {
	Name     string
	Quantity string
	Total    string
}

// New starts a server that accepts key, saying current is today's period.
func New(t testing.TB, key, current string) *Server {
	s := &Server{PageSize: 150, key: key, current: current, periods: map[string][]Invoice{}, broken: map[string]bool{}}
	server := mcp.NewServer(&mcp.Implementation{Name: "invoice-mcp-fake", Version: "1"}, nil)
	mcp.AddTool(server, &mcp.Tool{Name: "get_current_invoice_period", Description: "today's period"},
		func(context.Context, *mcp.CallToolRequest, struct{}) (*mcp.CallToolResult, any, error) {
			s.mu.Lock()
			defer s.mu.Unlock()
			return text(map[string]any{"period": s.current, "roc_year": 0, "western_date": "", "current_month": 0}), nil, nil
		})
	mcp.AddTool(server, &mcp.Tool{Name: "list_invoices", Description: "one page of a period"},
		func(_ context.Context, _ *mcp.CallToolRequest, in listIn) (*mcp.CallToolResult, any, error) {
			s.Lists.Add(1)
			return s.list(in), nil, nil
		})
	handler := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, &mcp.StreamableHTTPOptions{Stateless: true, JSONResponse: true})
	s.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		ok := r.Header.Get("Authorization") == "Bearer "+s.key
		s.mu.Unlock()
		if !ok {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		handler.ServeHTTP(w, r)
	}))
	t.Cleanup(s.srv.Close)
	return s
}

// URL is the server's MCP endpoint.
func (s *Server) URL() string { return s.srv.URL + "/invoice/mcp" }

// SetKey changes the key it accepts (the old one is then refused).
func (s *Server) SetKey(key string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.key = key
}

// SetPeriod gives a period's invoices.
func (s *Server) SetPeriod(period string, invoices ...Invoice) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.periods[period] = invoices
}

// Break makes a period's pages answer what does not parse.
func (s *Server) Break(period string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.broken[period] = true
}

type listIn struct {
	Period string `json:"period"`
	Page   int    `json:"page,omitempty"`
}

func (s *Server) list(in listIn) *mcp.CallToolResult {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.broken[in.Period] {
		return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: `{"invoices": "soon"}`}}}
	}
	page := max(in.Page, 1)
	all := s.periods[in.Period]
	pages := max((len(all)+s.PageSize-1)/s.PageSize, 1)
	from := min((page-1)*s.PageSize, len(all))
	to := min(from+s.PageSize, len(all))
	invoices := make([]map[string]any, 0, to-from)
	for i, inv := range all[from:to] {
		invoices = append(invoices, wire(inv, in.Period, from+i))
	}
	return text(map[string]any{
		"invoices":       invoices,
		"is_refreshable": false,
		"paging":         map[string]any{"current_page": page, "page_size": s.PageSize, "total_count": len(all), "total_pages": pages},
	})
}

// wire is an invoice as the real server writes it.
func wire(inv Invoice, period string, n int) map[string]any {
	items := make([]map[string]any, 0, len(inv.Items))
	for i, it := range inv.Items {
		items = append(items, map[string]any{"id": i + 1, "name": it.Name, "quantity": it.Quantity, "total_price": it.Total, "unit_price": it.Total})
	}
	out := map[string]any{
		"id":                 1000 + n,
		"currency":           "TWD",
		"invoice_datetime":   inv.Time + " +0800",
		"invoice_number":     inv.Number,
		"is_donated":         false,
		"is_donatable":       true,
		"items":              items,
		"local_price":        inv.Amount,
		"price":              inv.Amount,
		"memo":               "",
		"needs_display_time": true,
		"term":               period,
		"random_code":        "",
		"seller":             map[string]any{"tax_id": inv.TaxID, "category": "unknown", "name": inv.Seller, "parent_name": inv.Brand},
		"sync_status":        "completed",
		"type":               "carrier",
		"winning_amount":     inv.Prize,
		"winning_status":     "unchecked",
	}
	if inv.CarrierType != "" {
		out["carrier"] = map[string]any{"id": 1, "barcode": inv.Barcode, "type": inv.CarrierType, "name": inv.CarrierName}
	}
	return out
}

func text(v any) *mcp.CallToolResult {
	data, err := json.Marshal(v)
	if err != nil {
		panic(fmt.Sprint("invostest: ", err))
	}
	return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: string(data)}}}
}
