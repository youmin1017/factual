package server

import (
	"net/http"
	"os"
	"regexp"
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
	wantStatus(t, admin.do(http.MethodPatch, "/api/me/preferences", map[string]any{
		"amountGrouping": 4, "editorKeymap": "inoremap jk <Esc>\n", "editorMode": "standard",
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
	if got.Config != "inoremap jk <Esc>\n" || len(got.Version) != 16 || got.Page != "/settings/editor" {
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
	read := got.Version
	call(t, s, "save_vim_config", map[string]any{"config": vimrc, "version": read}, &got)
	if got.Config != vimrc || got.Version == read || got.Version == "" {
		t.Fatalf("saved = %+v", got)
	}
	var p api.Preferences
	decode(t, admin.do(http.MethodGet, "/api/me/preferences", nil), &p)
	if p.EditorKeymap != vimrc || p.AmountGrouping != api.PreferencesAmountGroupingN4 || p.EditorMode != api.PreferencesEditorModeStandard {
		t.Fatalf("preferences = %+v", p)
	}

	// Changed since it was read (on the page): nothing is saved (ADR-205).
	if text, isErr := callText(t, s, "save_vim_config", map[string]any{"config": "", "version": read}); !isErr || !strings.Contains(text, "keymap_changed") {
		t.Fatalf("stale = %q, %v", text, isErr)
	}
	// Too long is refused, and nothing changes.
	if text, isErr := callText(t, s, "save_vim_config", map[string]any{"config": strings.Repeat("x", 8001), "version": got.Version}); !isErr || !strings.Contains(text, "8000") {
		t.Fatalf("too long = %q, %v", text, isErr)
	}
	decode(t, admin.do(http.MethodGet, "/api/me/preferences", nil), &p)
	if p.EditorKeymap != vimrc {
		t.Fatalf("after a refusal = %q", p.EditorKeymap)
	}
}

// The tools' description lists every pane the web app reads after
// `autocmd FileType` (`panes` in keymap.ts), so a new pane is not left out
// of what Claude is told it may write.
func TestVimSyntaxPanes(t *testing.T) {
	src, err := os.ReadFile("../../../web/src/lib/keymap.ts")
	if err != nil {
		t.Fatal(err)
	}
	list := regexp.MustCompile(`(?s)export const panes = \[(.*?)\] as const`).FindSubmatch(src)
	if list == nil {
		t.Fatal("no panes in keymap.ts")
	}
	names := regexp.MustCompile(`'([a-z]+)'`).FindAllSubmatch(list[1], -1)
	if len(names) == 0 {
		t.Fatal("no pane names in keymap.ts")
	}
	listed := vimSyntax[strings.Index(vimSyntax, "autocmd FileType"):strings.Index(vimSyntax, "Nothing else is read")]
	for _, n := range names {
		if !regexp.MustCompile(`\b` + string(n[1]) + `\b`).MatchString(listed) {
			t.Errorf("vimSyntax does not list the pane %q", n[1])
		}
	}
}
