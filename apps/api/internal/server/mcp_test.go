package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/modelcontextprotocol/go-sdk/mcp"

	"factual/apps/api/internal/api"
)

// Integration tests of personal access tokens and the Claude connector at
// /api/mcp (ADR-184), driven by the MCP SDK's own client.

func saveTokens(b *browser, batch api.AccessTokenBatch) *httptest.ResponseRecorder {
	if batch.Upserts == nil {
		batch.Upserts = []api.AccessTokenInput{}
	}
	if batch.Deletes == nil {
		batch.Deletes = []uuid.UUID{}
	}
	return b.do(http.MethodPost, "/api/me/tokens/batch", batch)
}

// newToken makes a token for the browser's user and returns it.
func newToken(t *testing.T, b *browser, name string, write bool) (uuid.UUID, string) {
	t.Helper()
	id := uuid.New()
	rec := saveTokens(b, api.AccessTokenBatch{Upserts: []api.AccessTokenInput{{Id: id, Name: name, Write: write}}})
	wantStatus(t, rec, http.StatusOK)
	var saved api.AccessTokensSaved
	decode(t, rec, &saved)
	if len(saved.Created) != 1 || saved.Created[0].Id != id || !strings.HasPrefix(saved.Created[0].Token, "fct_") {
		t.Fatalf("created = %+v", saved.Created)
	}
	return id, saved.Created[0].Token
}

// newTestServer serves the harness on a real port for MCP clients.
func newTestServer(t *testing.T, hs *harness) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(hs.h)
	t.Cleanup(srv.Close)
	return srv
}

type bearer struct {
	token string
	next  http.RoundTripper
}

func (b bearer) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set("Authorization", "Bearer "+b.token)
	return b.next.RoundTrip(r)
}

// connect opens an MCP session to the harness with token.
func connect(t *testing.T, srv *httptest.Server, token string) (*mcp.ClientSession, error) {
	t.Helper()
	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil)
	return client.Connect(context.Background(), &mcp.StreamableClientTransport{
		Endpoint:   srv.URL + "/api/mcp",
		HTTPClient: &http.Client{Transport: bearer{token: token, next: http.DefaultTransport}},
		MaxRetries: -1,
	}, nil)
}

// call runs a tool and decodes its JSON text; it fails the test on a tool error.
func call(t *testing.T, s *mcp.ClientSession, name string, args map[string]any, into any) {
	t.Helper()
	text, isErr := callText(t, s, name, args)
	if isErr {
		t.Fatalf("%s: tool error %q", name, text)
	}
	if err := json.Unmarshal([]byte(text), into); err != nil {
		t.Fatalf("%s: %v in %s", name, err, text)
	}
}

func callText(t *testing.T, s *mcp.ClientSession, name string, args map[string]any) (string, bool) {
	t.Helper()
	res, err := s.CallTool(context.Background(), &mcp.CallToolParams{Name: name, Arguments: args})
	if err != nil {
		t.Fatalf("%s: %v", name, err)
	}
	if len(res.Content) != 1 {
		t.Fatalf("%s: %d contents", name, len(res.Content))
	}
	return res.Content[0].(*mcp.TextContent).Text, res.IsError
}

func TestAccessTokens(t *testing.T) {
	hs := newHarness(t)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	hs.addUser("ming", "ming-password")
	ming := hs.browser().mustLogin("ming", "ming-password")

	id, token := newToken(t, admin, "  Claude Code ", false)
	var list []api.AccessToken
	decode(t, admin.do(http.MethodGet, "/api/me/tokens", nil), &list)
	if len(list) != 1 || list[0].Name != "Claude Code" || list[0].LastUsedAt != nil {
		t.Fatalf("tokens = %+v", list)
	}
	// Only the hash is kept.
	var stored int
	if err := hs.pool.QueryRow(context.Background(),
		`select count(*) from access_tokens where token_hash = sha256(convert_to($1, 'UTF8'))`, token).Scan(&stored); err != nil || stored != 1 {
		t.Fatalf("stored hash: %d %v", stored, err)
	}

	// Problems per token: a blank name, someone else's token, a token twice.
	blank := uuid.New()
	wantProblem(t, saveTokens(admin, api.AccessTokenBatch{Upserts: []api.AccessTokenInput{{Id: blank, Name: " "}}}),
		blank, "name", "name_required")
	wantProblem(t, saveTokens(ming, api.AccessTokenBatch{Upserts: []api.AccessTokenInput{{Id: id, Name: "mine now"}}}),
		id, "", "not_found")
	wantProblem(t, saveTokens(ming, api.AccessTokenBatch{Deletes: []uuid.UUID{id}}), id, "", "not_found")

	// Renaming keeps the token.
	wantStatus(t, saveTokens(admin, api.AccessTokenBatch{Upserts: []api.AccessTokenInput{{Id: id, Name: "手機"}}}), http.StatusOK)
	decode(t, admin.do(http.MethodGet, "/api/me/tokens", nil), &list)
	if list[0].Name != "手機" {
		t.Fatalf("renamed = %+v", list)
	}
	var mine []api.AccessToken
	decode(t, ming.do(http.MethodGet, "/api/me/tokens", nil), &mine)
	if len(mine) != 0 {
		t.Fatalf("ming sees %+v", mine)
	}

	// A token is no session: the REST API does not take it.
	req := httptest.NewRequest(http.MethodGet, "/api/budgets", nil)
	req.Header.Set("Authorization", "Bearer "+token)
	rec := httptest.NewRecorder()
	hs.h.ServeHTTP(rec, req)
	wantError(t, rec, http.StatusUnauthorized, "unauthorized")
}

func TestMCPConnector(t *testing.T) {
	hs := newHarness(t)
	srv := httptest.NewServer(hs.h)
	defer srv.Close()
	admin := hs.browser().mustLogin(adminName, adminPassword)
	f := newLedgerFixture(t, admin)
	lunch := uuid.New()
	wantStatus(t, save(admin, f.budget, []api.TransactionInput{
		{Id: lunch, Date: day(18), Payee: "鼎泰豐", Note: "午餐", Entries: []api.EntryInput{entry(f.bank.Id, &f.food.Id, -1200)}},
		{Id: uuid.New(), Date: day(19), Payee: "中油", Entries: []api.EntryInput{entry(f.card.Id, &f.principal.Id, -800)}},
	}), http.StatusOK)
	wantStatus(t, admin.do(http.MethodPost, budgetPath(f.budget, "/budget/batch"), api.BudgetBatch{
		Categories: []api.CategoryInput{}, DeleteCategories: []uuid.UUID{}, Bases: []api.BaseChange{},
		Allocations: []api.AllocationChange{{CategoryId: f.food.Id, Month: "2026-11", Amount: 5000}},
	}), http.StatusOK)

	// Without a token, or with a wrong one, nothing answers.
	for _, token := range []string{"", "fct_nope", "not-even-a-token"} {
		req, _ := http.NewRequest(http.MethodPost, srv.URL+"/api/mcp", strings.NewReader(`{}`))
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = res.Body.Close()
		if res.StatusCode != http.StatusUnauthorized || res.Header.Get("WWW-Authenticate") == "" {
			t.Fatalf("token %q: %d", token, res.StatusCode)
		}
	}

	tokenID, token := newToken(t, admin, "Claude Code", false)
	s, err := connect(t, srv, token)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()

	tools, err := s.ListTools(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}
	var toolNames []string
	for _, tool := range tools.Tools {
		toolNames = append(toolNames, tool.Name)
		if tool.Annotations == nil || !tool.Annotations.ReadOnlyHint {
			t.Errorf("%s is not marked read-only", tool.Name)
		}
	}
	for _, want := range []string{"list_budgets", "get_month", "get_register", "list_accounts", "get_splitting"} {
		if !slices.Contains(toolNames, want) {
			t.Errorf("no tool %s in %v", want, toolNames)
		}
	}

	var budgets []api.Budget
	call(t, s, "list_budgets", nil, &budgets)
	if len(budgets) != 1 || budgets[0].Id != f.budget.Id {
		t.Fatalf("budgets = %+v", budgets)
	}

	// The month: the pool, and each envelope with its name and 可動用.
	var month struct {
		Pool      int64         `json:"pool"`
		Envelopes []envelopeOut `json:"envelopes"`
	}
	call(t, s, "get_month", map[string]any{"month": "2026-11"}, &month)
	food := slices.IndexFunc(month.Envelopes, func(e envelopeOut) bool { return e.Path == "飲食" })
	if food < 0 {
		t.Fatalf("no 飲食 in %+v", month.Envelopes)
	}
	if e := month.Envelopes[food]; e.Allocated != 5000 || e.Activity != -1200 || e.Balance != 3800 || e.Available != 3800 {
		t.Fatalf("飲食 = %+v", e)
	}
	if month.Pool != 50000-5000 {
		t.Fatalf("pool = %d", month.Pool)
	}
	if text, isErr := callText(t, s, "get_month", map[string]any{"month": "11/2026"}); !isErr || !strings.Contains(text, "YYYY-MM") {
		t.Fatalf("a bad month: %q", text)
	}

	// The register by category, with names for ids.
	var reg struct {
		Matching     int              `json:"matching"`
		Transactions []transactionOut `json:"transactions"`
	}
	call(t, s, "get_register", map[string]any{"category": "飲食"}, &reg)
	if reg.Matching != 1 || reg.Transactions[0].ID != lunch || reg.Transactions[0].Payee != "鼎泰豐" ||
		reg.Transactions[0].Entries[0].Account != "台新" || reg.Transactions[0].Entries[0].Amount != -1200 {
		t.Fatalf("register by category = %+v", reg)
	}
	reg.Transactions = nil
	call(t, s, "get_register", map[string]any{"account": "玉山卡"}, &reg)
	if reg.Matching != 1 || reg.Transactions[0].Payee != "中油" || reg.Transactions[0].Note != "" {
		t.Fatalf("card register = %+v", reg)
	}
	reg.Transactions = nil
	call(t, s, "get_register", map[string]any{"from": "2026-11-18", "limit": 1}, &reg)
	if reg.Matching != 2 || len(reg.Transactions) != 1 || reg.Transactions[0].Payee != "中油" {
		t.Fatalf("register from a date = %+v", reg)
	}
	if text, isErr := callText(t, s, "get_register", map[string]any{"account": "郵局"}); !isErr || !strings.Contains(text, "list_accounts") {
		t.Fatalf("an unknown account: %q", text)
	}

	var splitting struct {
		Friends []api.Friend `json:"friends"`
		Groups  []api.Group  `json:"groups"`
	}
	call(t, s, "get_splitting", nil, &splitting)

	// Another user's token reads only their own budgets: x-budget is checked.
	hs.addUser("ming", "ming-password")
	ming := hs.browser().mustLogin("ming", "ming-password")
	_, mingToken := newToken(t, ming, "ming", false)
	ms, err := connect(t, srv, mingToken)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = ms.Close() }()
	if text, isErr := callText(t, ms, "list_accounts", map[string]any{"budgetId": f.budget.Id.String()}); !isErr {
		t.Fatalf("ming read the admin's accounts: %s", text)
	}

	// The token was used; once revoked it no longer connects.
	var list []api.AccessToken
	decode(t, admin.do(http.MethodGet, "/api/me/tokens", nil), &list)
	if list[0].LastUsedAt == nil {
		t.Fatal("last used not recorded")
	}
	wantStatus(t, saveTokens(admin, api.AccessTokenBatch{Deletes: []uuid.UUID{tokenID}}), http.StatusOK)
	if _, err := connect(t, srv, token); err == nil {
		t.Fatal("a revoked token connected")
	}

	// A disabled user's tokens stop working with their sessions.
	if _, err := hs.pool.Exec(context.Background(), `update users set disabled_at = now() where username = 'ming'`); err != nil {
		t.Fatal(err)
	}
	if _, err := connect(t, srv, mingToken); err == nil {
		t.Fatal("a disabled user's token connected")
	}
}
