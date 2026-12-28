package server

// The connector's tools for the caller's Vim configuration (ADR-202): the
// editors' key mappings written as a vimrc (`Preferences.editorKeymap`,
// ADR-070), read through any token and replaced through one that may
// write, as 設定 → 編輯器 reads and saves them (GET and PATCH
// /me/preferences, sending only the mappings, and with them the version
// read, so a change made elsewhere since is never overwritten, ADR-205,
// ADR-206). The
// server only keeps the text; the web app reads it (keymap.ts) and lists on
// that page the lines it cannot read.

import (
	"context"
	"net/http"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"factual/apps/api/internal/api"
)

// vimSyntax says what the web app reads, for the tools' descriptions.
const vimSyntax = `The configuration is a vimrc the web app reads, one command a line; a line starting with " is a comment. ` +
	`Mappings: nnoremap (normal mode), vnoremap or xnoremap (visual), inoremap (insert, e.g. while typing in a cell), noremap (normal and visual); ` +
	`nmap, vmap, imap and map are read the same, since no mapping remaps its right-hand side. <silent>, <buffer>, <nowait> and <unique> are accepted and change nothing. ` +
	`Keys as Vim writes them: j, :, <CR>, <Esc>, <Tab>, <S-Tab>, <BS>, <Space>, <C-d> (Ctrl), <M-j> (Alt), <Up>, <F5>, <Leader>. ` +
	`let mapleader = "," sets <Leader> (one character; "\<Space>" for the space bar). set timeoutlen=500 is how long a partly typed mapping waits, 100 to 5000 ms (1000 when not set). ` +
	`autocmd FileType <panes> <mapping> limits a mapping to some panes, comma separated: sidebar, register (an account's transactions), split (a transaction's split lines), budget, schedules, goals, friends (a friend's or group's expenses), accounts, providers, users, connector (the MCP page), phone (設定's 手機通知 page), notifications (the 手機通知 page: what the phone sent), invoices, carriers (the 發票 page's carriers), payees (the 收付款對象 page), reports (the 報表 page), main (the 分帳 page and other lists). ` +
	`Nothing else is read (no set options but timeoutlen, no functions, no :command). ` +
	`Examples: inoremap jk <Esc> / nnoremap H 0 / nnoremap <Leader>w :w<CR> / autocmd FileType sidebar nnoremap l <CR>.`

type vimConfigOut struct {
	Config string `json:"config"`
	// Sent back to save_vim_config, which refuses when it changed since.
	Version string `json:"version"`
	// Where the user sees it, and the lines the app cannot read.
	Page string `json:"page"`
}

type saveVimConfigIn struct {
	Config string `json:"config" jsonschema:"the whole vimrc, replacing the one saved (keep what the user did not ask to change); empty removes every mapping"`
	// What get_vim_config answered: nothing is saved when it changed since.
	Version string `json:"version" jsonschema:"the version get_vim_config answered with the config this one was written from; when the config was changed since (on the page or elsewhere), nothing is saved: read it again and redo the change"`
}

func addVimTools(srv *mcp.Server, m *mcpCaller, write bool) {
	readOnly := &mcp.ToolAnnotations{ReadOnlyHint: true, IdempotentHint: true, OpenWorldHint: new(false)}
	mcp.AddTool(srv, &mcp.Tool{
		Name: "get_vim_config", Title: "Vim configuration", Annotations: readOnly,
		Description: "The caller's Vim configuration for Factual's editors (the grids of the register, budget, schedules and other pages): " +
			"their key mappings, as written on 設定 → 編輯器. " + vimSyntax,
	}, answer(m.vimConfig))
	if !write {
		return
	}
	destructive := false
	mcp.AddTool(srv, &mcp.Tool{
		Name: "save_vim_config", Title: "Save the Vim configuration",
		Annotations: &mcp.ToolAnnotations{DestructiveHint: &destructive, IdempotentHint: true, OpenWorldHint: new(false)},
		Description: "Replace the caller's Vim configuration with the text given, as saving it on 設定 → 編輯器 does; the editors read it on their next load. " +
			"Read it with get_vim_config first and send its version with the new config; change only what the user asked, keeping their other lines and comments; show the user the lines you change before saving. " +
			"At most 8000 characters. " + vimSyntax,
	}, answer(m.saveVimConfig))
}

func (m *mcpCaller) vimConfig(ctx context.Context, _ noIn) (any, error) {
	var p api.Preferences
	if err := m.get(ctx, "/me/preferences", nil, &p); err != nil {
		return nil, err
	}
	return vimConfigOut{Config: p.EditorKeymap, Version: p.EditorKeymapVersion, Page: "/settings/editor"}, nil
}

func (m *mcpCaller) saveVimConfig(ctx context.Context, in saveVimConfigIn) (any, error) {
	var saved api.Preferences
	body := api.PreferencesUpdate{EditorKeymap: &in.Config, EditorKeymapVersion: &in.Version}
	if err := m.call(ctx, http.MethodPatch, "/me/preferences", nil, body, &saved); err != nil {
		return nil, err
	}
	return vimConfigOut{Config: saved.EditorKeymap, Version: saved.EditorKeymapVersion, Page: "/settings/editor"}, nil
}
