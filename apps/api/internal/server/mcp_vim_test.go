package server

import (
	"net/http"
	"slices"
	"strings"
	"testing"

	"factual/apps/api/internal/api"
)

// The connector reads the caller's Vim configuration through any token and
// replaces it through one that may write, keeping the other preferences
// (ADR-202).
func TestMCPVimConfig(t *testing.T) {
	hs := newHarness(t)
	srv := newTestServer(t, hs)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	wantStatus(t, admin.do(http.MethodPut, "/api/me/preferences", api.Preferences{
		AmountGrouping: api.N4, EditorKeymap: "inoremap jk <Esc>\n", EditorMode: api.Standard,
	}), http.StatusOK)

	_, readToken := newToken(t, admin, "唯讀", false)
	rs, err := connect(t, srv, readToken)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rs.Close() }()
	if names := toolNames(t, rs); !slices.Contains(names, "get_vim_config") || slices.Contains(names, "save_vim_config") {
		t.Fatalf("a read-only token lists %v", names)
	}
	var got vimConfigOut
	call(t, rs, "get_vim_config", map[string]any{}, &got)
	if got.Config != "inoremap jk <Esc>\n" || got.Page != "/settings/editor" {
		t.Fatalf("read = %+v", got)
	}

	_, token := newToken(t, admin, "Claude Code", true)
	s, err := connect(t, srv, token)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	if names := toolNames(t, s); !slices.Contains(names, "save_vim_config") {
		t.Fatalf("a writing token lists %v", names)
	}
	vimrc := "inoremap jk <Esc>\nnnoremap H 0\nautocmd FileType sidebar nnoremap l <CR>\n"
	call(t, s, "save_vim_config", map[string]any{"config": vimrc}, &got)
	if got.Config != vimrc {
		t.Fatalf("saved = %+v", got)
	}
	var p api.Preferences
	decode(t, admin.do(http.MethodGet, "/api/me/preferences", nil), &p)
	if p.EditorKeymap != vimrc || p.AmountGrouping != api.N4 || p.EditorMode != api.Standard {
		t.Fatalf("preferences = %+v", p)
	}

	// Too long is refused, and nothing changes.
	if text, isErr := callText(t, s, "save_vim_config", map[string]any{"config": strings.Repeat("x", 8001)}); !isErr || !strings.Contains(text, "8000") {
		t.Fatalf("too long = %q, %v", text, isErr)
	}
	decode(t, admin.do(http.MethodGet, "/api/me/preferences", nil), &p)
	if p.EditorKeymap != vimrc {
		t.Fatalf("after a refusal = %q", p.EditorKeymap)
	}
}
