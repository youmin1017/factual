package server

// The connector's remaining tools (ADR-233): budgets made and renamed,
// notifications read, the 發票存摺 connection's state and fetching a period
// now (:sync; the key itself is set only on the 發票 page: a secret never
// passes through Claude), the caller's other preferences, and days off.

import (
	"context"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"factual/apps/api/internal/api"
)

type createBudgetIn struct {
	Name              string `json:"name" jsonschema:"the budget's name"`
	Currency          string `json:"currency,omitempty" jsonschema:"its currency, three letters (TWD when left out)"`
	StarterCategories *bool  `json:"starterCategories,omitempty" jsonschema:"start with a common set of categories (true when left out)"`
}

type renameBudgetIn struct {
	BudgetID string `json:"budgetId,omitempty" jsonschema:"the budget's id from list_budgets; the caller's default budget when left out"`
	Name     string `json:"name" jsonschema:"its new name"`
}

type notificationsIn struct {
	UnreadOnly bool `json:"unreadOnly,omitempty" jsonschema:"only those not read yet"`
}

type syncIn struct {
	Period string `json:"period,omitempty" jsonschema:"the two-month period as list_invoices names it (11512 for 2026 Nov–Dec, ROC year then the period's second month); the current one when left out"`
}

type preferencesIn struct {
	AmountGrouping *int32 `json:"amountGrouping,omitempty" jsonschema:"how amounts group their digits: 3 (1,000,000) or 4 (100,0000, by 萬)"`
	EditorMode     string `json:"editorMode,omitempty" jsonschema:"how the grids are edited: vim, standard (pointer, touch and ordinary keys) or auto"`
}

type holidaysIn struct {
	From int32 `json:"from,omitempty" jsonschema:"the first year; this year when left out"`
	To   int32 `json:"to,omitempty" jsonschema:"the last year; from when left out"`
}

func addMiscTools(srv *mcp.Server, m *mcpCaller, tool func(name, title, description string) *mcp.Tool, write bool) {
	mcp.AddTool(srv, tool("list_notifications", "Notifications",
		"Factual's own notifications to the caller, newest first (the latest 50; what the phone sent is list_phone_notifications): shared expenses others recorded or changed, friend requests, group invites and answers, invoices fetched; and how many are unread."),
		answer(m.notifications))
	mcp.AddTool(srv, tool("get_invoice_source", "E-invoice connection",
		"Whether the caller's 發票存摺 is connected for fetching e-invoices: its state (ok, none, invalid, expired), the key's last four characters and the day it expires, when invoices were last fetched and why the last fetch failed, if it did. The key is set on the 發票 page."),
		answer(m.invoiceSource))
	mcp.AddTool(srv, tool("get_preferences", "Preferences",
		"The caller's preferences: how amounts group their digits (3 or 4, by 萬) and how the grids are edited (vim, standard or auto). The Vim mappings are read with get_vim_config."),
		answer(m.preferences))
	mcp.AddTool(srv, tool("list_holidays", "Days off",
		"Days off from the government calendar the admin imported, between two years: the years imported, and the days that differ from \"Saturdays and Sundays are off\" (holidays, make-up workdays) with their notes. Schedules set to move off days off follow it."),
		answer(m.holidays))
	if !write {
		return
	}
	writes := func(name, title, description string, destructive bool) *mcp.Tool {
		return &mcp.Tool{Name: name, Title: title, Description: description, Annotations: &mcp.ToolAnnotations{
			DestructiveHint: &destructive, OpenWorldHint: new(false),
		}}
	}
	mcp.AddTool(srv, writes("create_budget", "Create a budget",
		"Create a budget owned by the caller, in a currency, with a common set of categories to start from or none. Returns it.", false),
		answer(m.createBudget))
	mcp.AddTool(srv, writes("rename_budget", "Rename a budget",
		"Rename a budget (its owner only).", false),
		answer(m.renameBudget))
	mcp.AddTool(srv, writes("mark_notifications_read", "Mark notifications read",
		"Mark all the caller's notifications read.", false),
		answer(m.markRead))
	mcp.AddTool(srv, &mcp.Tool{
		Name: "sync_invoices", Title: "Fetch e-invoices now",
		Description: "Fetch a period's e-invoices from 發票存摺 now (:sync), as the 發票 page does when a period is due; then list_invoices shows them. Needs the caller's 發票存摺 connected (get_invoice_source).",
		Annotations: &mcp.ToolAnnotations{DestructiveHint: new(false), IdempotentHint: true, OpenWorldHint: new(true)},
	}, answer(m.syncInvoices))
	mcp.AddTool(srv, writes("save_preferences", "Change preferences",
		"Change how amounts group their digits (3, or 4 by 萬) or how the grids are edited (vim, standard or auto). What is left out stays.", false),
		answer(m.savePreferences))
}

func (m *mcpCaller) createBudget(ctx context.Context, in createBudgetIn) (any, error) {
	currency := strings.ToUpper(strings.TrimSpace(in.Currency))
	if currency == "" {
		currency = "TWD"
	}
	body := api.BudgetCreate{Name: strings.TrimSpace(in.Name), Currency: currency, StarterCategories: in.StarterCategories == nil || *in.StarterCategories}
	var out api.Budget
	if err := m.call(ctx, http.MethodPost, "/budgets", nil, body, &out); err != nil {
		return nil, err
	}
	return out, nil
}

func (m *mcpCaller) renameBudget(ctx context.Context, in renameBudgetIn) (any, error) {
	b, err := m.budget(ctx, in.BudgetID)
	if err != nil {
		return nil, err
	}
	var out api.Budget
	if err := m.call(ctx, http.MethodPut, "/budgets/"+b.Id.String(), nil, api.BudgetUpdate{Name: strings.TrimSpace(in.Name)}, &out); err != nil {
		return nil, err
	}
	return out, nil
}

func (m *mcpCaller) notifications(ctx context.Context, in notificationsIn) (any, error) {
	var out api.Notifications
	if err := m.get(ctx, "/notifications", nil, &out); err != nil {
		return nil, err
	}
	if in.UnreadOnly {
		items := []api.Notification{}
		for _, n := range out.Items {
			if !n.Read {
				items = append(items, n)
			}
		}
		out.Items = items
	}
	return out, nil
}

func (m *mcpCaller) markRead(ctx context.Context, _ noIn) (any, error) {
	if err := m.call(ctx, http.MethodPost, "/notifications/read", nil, nil, nil); err != nil {
		return nil, err
	}
	return map[string]any{"read": true}, nil
}

func (m *mcpCaller) invoiceSource(ctx context.Context, _ noIn) (any, error) {
	var out api.InvoiceSource
	if err := m.get(ctx, "/invoice-source", nil, &out); err != nil {
		return nil, err
	}
	return out, nil
}

func (m *mcpCaller) syncInvoices(ctx context.Context, in syncIn) (any, error) {
	query := url.Values{}
	if p := strings.TrimSpace(in.Period); p != "" {
		query.Set("period", p)
	}
	var out api.InvoiceSource
	if err := m.call(ctx, http.MethodPost, "/invoice-source/sync", query, nil, &out); err != nil {
		return nil, err
	}
	return out, nil
}

func (m *mcpCaller) preferences(ctx context.Context, _ noIn) (any, error) {
	var p api.Preferences
	if err := m.get(ctx, "/me/preferences", nil, &p); err != nil {
		return nil, err
	}
	return map[string]any{"amountGrouping": p.AmountGrouping, "editorMode": p.EditorMode}, nil
}

func (m *mcpCaller) savePreferences(ctx context.Context, in preferencesIn) (any, error) {
	body := api.PreferencesUpdate{}
	if in.AmountGrouping != nil {
		if *in.AmountGrouping != 3 && *in.AmountGrouping != 4 {
			return nil, toolError{"amountGrouping is 3 or 4"}
		}
		g := api.PreferencesUpdateAmountGrouping(*in.AmountGrouping)
		body.AmountGrouping = &g
	}
	if mode := strings.TrimSpace(in.EditorMode); mode != "" {
		switch e := api.PreferencesUpdateEditorMode(mode); e {
		case api.PreferencesUpdateEditorModeVim, api.PreferencesUpdateEditorModeStandard, api.PreferencesUpdateEditorModeAuto:
			body.EditorMode = &e
		default:
			return nil, toolError{"editorMode is vim, standard or auto"}
		}
	}
	if body.AmountGrouping == nil && body.EditorMode == nil {
		return nil, toolError{"say what to change"}
	}
	var p api.Preferences
	if err := m.call(ctx, http.MethodPatch, "/me/preferences", nil, body, &p); err != nil {
		return nil, err
	}
	return map[string]any{"amountGrouping": p.AmountGrouping, "editorMode": p.EditorMode}, nil
}

func (m *mcpCaller) holidays(ctx context.Context, in holidaysIn) (any, error) {
	from, to := in.From, in.To
	if from == 0 {
		from = int32(time.Now().Year())
	}
	if to == 0 {
		to = from
	}
	if to < from || to-from > 10 {
		return nil, toolError{"from is not after to, at most ten years apart"}
	}
	var out api.HolidayCalendar
	query := url.Values{"from": {strconv.Itoa(int(from))}, "to": {strconv.Itoa(int(to))}}
	if err := m.get(ctx, "/holidays", query, &out); err != nil {
		return nil, err
	}
	return out, nil
}
