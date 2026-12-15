package server

import (
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"

	"factual/apps/api/internal/api"
)

// Integration tests of the payees batch: renaming, merging and deleting (ADR-069) and of
// the user's preferences (ADR-070).

func payees(t *testing.T, b *browser, budget api.Budget) map[string]api.Payee {
	t.Helper()
	rec := b.do(http.MethodGet, budgetPath(budget, "/payees"), nil)
	wantStatus(t, rec, http.StatusOK)
	var list []api.Payee
	decode(t, rec, &list)
	out := map[string]api.Payee{}
	for _, p := range list {
		out[p.Name] = p
	}
	return out
}

// savePayees posts the payees page's batch (:w).
func savePayees(b *browser, budget api.Budget, changes []api.PayeeChange, deletes ...uuid.UUID) *httptest.ResponseRecorder {
	if changes == nil {
		changes = []api.PayeeChange{}
	}
	if deletes == nil {
		deletes = []uuid.UUID{}
	}
	return b.do(http.MethodPost, budgetPath(budget, "/payees/batch"), api.PayeeBatch{Changes: changes, Deletes: deletes})
}

func TestRenameMergeAndDeletePayees(t *testing.T) {
	hs := newHarness(t)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	f := newLedgerFixture(t, admin)

	spend := func(payee string, amount int64) api.TransactionInput {
		return api.TransactionInput{Id: uuid.New(), Date: day(2), Payee: payee, Entries: []api.EntryInput{entry(f.card.Id, &f.food.Id, -amount)}}
	}
	wantStatus(t, save(admin, f.budget, []api.TransactionInput{
		spend("全聯", 100), spend("全聯福利中心", 200), spend("PX Mart", 300), spend("7-11", 50),
	}), http.StatusOK)

	ps := payees(t, admin, f.budget)
	if ps["全聯"].TransactionCount != 1 || ps["全聯"].LastCategoryId == nil || *ps["全聯"].LastCategoryId != f.food.Id {
		t.Fatalf("payee = %+v", ps["全聯"])
	}

	// The page's buffer is saved in one batch (ADR-069): every problem is
	// reported and nothing is saved.
	str := func(s string) *string { return &s }
	rec := savePayees(admin, f.budget, []api.PayeeChange{
		{Id: ps["全聯福利中心"].Id, Name: str("全聯")},
		{Id: ps["7-11"].Id, Name: str("  ")},
	}, ps["PX Mart"].Id)
	wantStatus(t, rec, http.StatusUnprocessableEntity)
	var bad api.BatchErrors
	decode(t, rec, &bad)
	if got := problemCodes(bad); got != "invalid_payee_name payee_exists payee_in_use" {
		t.Fatalf("problems = %s", got)
	}
	if after := payees(t, admin, f.budget); after["全聯福利中心"].Id != ps["全聯福利中心"].Id {
		t.Fatalf("a refused batch changed payees: %+v", after)
	}

	// Merges, a rename onto a name merged away and a swap, in one batch.
	rec = savePayees(admin, f.budget, []api.PayeeChange{
		{Id: ps["全聯"].Id, MergeInto: ptr(ps["全聯福利中心"].Id)},
		{Id: ps["PX Mart"].Id, MergeInto: ptr(ps["全聯福利中心"].Id)},
		{Id: ps["全聯福利中心"].Id, Name: str("全聯")},
		{Id: ps["7-11"].Id, Name: str(" 7-ELEVEN ")},
	})
	wantStatus(t, rec, http.StatusOK)
	var saved api.PayeeBatchSaved
	decode(t, rec, &saved)
	if saved.Merged != 2 || saved.Renamed != 2 {
		t.Fatalf("saved = %+v", saved)
	}
	after := payees(t, admin, f.budget)
	if len(after) != 2 || after["全聯"].TransactionCount != 3 || after["全聯"].Id != ps["全聯福利中心"].Id {
		t.Fatalf("payees after merge = %+v", after)
	}
	for _, tx := range register(t, admin, f.budget, f.card) {
		if tx.PayeeName != nil && *tx.PayeeName != "全聯" && *tx.PayeeName != "7-ELEVEN" {
			t.Fatalf("transaction kept payee %q", *tx.PayeeName)
		}
	}
	rec = savePayees(admin, f.budget, []api.PayeeChange{
		{Id: after["全聯"].Id, Name: str("7-ELEVEN")},
		{Id: after["7-ELEVEN"].Id, Name: str("全聯")},
	})
	wantStatus(t, rec, http.StatusOK)
	if swapped := payees(t, admin, f.budget); swapped["全聯"].Id != after["7-ELEVEN"].Id {
		t.Fatalf("payees after a swap = %+v", swapped)
	}

	// What a payee is, as the user says; auto leaves it to the guess (ADR-228).
	business, auto := api.PayeeChangeKindBusiness, api.PayeeChangeKindAuto
	wantStatus(t, savePayees(admin, f.budget, []api.PayeeChange{{Id: after["全聯"].Id, Kind: &business}}), http.StatusOK)
	if p := payees(t, admin, f.budget)["7-ELEVEN"]; p.Kind == nil || *p.Kind != api.PayeeKindBusiness {
		t.Fatalf("after saying a business = %+v", p)
	}
	wantStatus(t, savePayees(admin, f.budget, []api.PayeeChange{{Id: after["全聯"].Id, Kind: &auto}}), http.StatusOK)
	if p := payees(t, admin, f.budget)["7-ELEVEN"]; p.Kind != nil {
		t.Fatalf("after leaving it to the guess = %+v", p)
	}

	// Only an unused payee can be deleted.
	var lone api.TransactionInput
	for _, tx := range register(t, admin, f.budget, f.card) {
		if tx.PayeeName != nil && *tx.PayeeName == "全聯" {
			lone.Id = tx.Id
		}
	}
	wantStatus(t, save(admin, f.budget, nil, lone.Id), http.StatusOK)
	wantStatus(t, savePayees(admin, f.budget, nil, after["7-ELEVEN"].Id), http.StatusOK)
	rec = savePayees(admin, f.budget, nil, after["7-ELEVEN"].Id)
	decode(t, rec, &bad)
	if got := problemCodes(bad); got != "not_found" {
		t.Fatalf("deleting again: %s", got)
	}

	// Viewers can read payees but not change them.
	hs.addUser("ming", "ming-password")
	ming := hs.browser().mustLogin("ming", "ming-password")
	if _, err := hs.pool.Exec(t.Context(), `
		insert into budget_members (budget_id, user_id, role)
		select $1, id, 'viewer' from users where username = 'ming'`, f.budget.Id); err != nil {
		t.Fatal(err)
	}
	payees(t, ming, f.budget)
	wantError(t, savePayees(ming, f.budget, []api.PayeeChange{{Id: after["全聯"].Id, Name: str("x")}}), http.StatusForbidden, "forbidden")
}

// problemCodes are a batch's problem codes, sorted, separated by spaces.
func problemCodes(e api.BatchErrors) string {
	codes := make([]string, 0, len(e.Errors))
	for _, p := range e.Errors {
		codes = append(codes, p.Code)
	}
	slices.Sort(codes)
	return strings.Join(codes, " ")
}

func TestPreferences(t *testing.T) {
	hs := newHarness(t)
	admin := hs.browser().mustLogin(adminName, adminPassword)

	rec := admin.do(http.MethodGet, "/api/me/preferences", nil)
	wantStatus(t, rec, http.StatusOK)
	var p api.Preferences
	decode(t, rec, &p)
	if p.EditorKeymap != "" || p.AmountGrouping != api.PreferencesAmountGroupingN3 || p.EditorMode != api.PreferencesEditorModeAuto {
		t.Fatalf("default preferences = %+v", p)
	}

	rec = admin.do(http.MethodPatch, "/api/me/preferences", map[string]any{"amountGrouping": 4, "editorKeymap": "inoremap jk <Esc>\r\nnnoremap H 0\n", "editorMode": "standard"})
	wantStatus(t, rec, http.StatusOK)
	rec = admin.do(http.MethodGet, "/api/me/preferences", nil)
	decode(t, rec, &p)
	if p.EditorKeymap != "inoremap jk <Esc>\nnnoremap H 0\n" || p.AmountGrouping != api.PreferencesAmountGroupingN4 || p.EditorMode != api.PreferencesEditorModeStandard {
		t.Fatalf("preferences = %+v", p)
	}
	// Only the fields sent change (ADR-205).
	decode(t, admin.do(http.MethodPatch, "/api/me/preferences", map[string]any{"editorMode": "vim"}), &p)
	if p.EditorKeymap != "inoremap jk <Esc>\nnnoremap H 0\n" || p.AmountGrouping != api.PreferencesAmountGroupingN4 || p.EditorMode != api.PreferencesEditorModeVim {
		t.Fatalf("after changing the mode = %+v", p)
	}
	// With the version it was written from, the mappings are saved only
	// while they still have it (ADR-206): worked out by the server in Go
	// when read and in SQL when saving, the two agreeing.
	if len(p.EditorKeymapVersion) != 16 {
		t.Fatalf("version = %q", p.EditorKeymapVersion)
	}
	read := p.EditorKeymapVersion
	wantError(t, admin.do(http.MethodPatch, "/api/me/preferences", map[string]any{"editorKeymap": "nnoremap L $", "editorKeymapVersion": "0000000000000000"}),
		http.StatusConflict, "keymap_changed")
	decode(t, admin.do(http.MethodPatch, "/api/me/preferences", map[string]any{"editorKeymap": "nnoremap L $", "editorKeymapVersion": read}), &p)
	if p.EditorKeymap != "nnoremap L $" || p.EditorKeymapVersion == read {
		t.Fatalf("after a matching save = %+v", p)
	}
	// The version read before that save is stale now.
	wantError(t, admin.do(http.MethodPatch, "/api/me/preferences", map[string]any{"editorKeymap": "", "editorKeymapVersion": read}),
		http.StatusConflict, "keymap_changed")
	// 8000 characters, not bytes: Chinese comments take three bytes each.
	long := "\" " + strings.Repeat("註", 7998)
	wantStatus(t, admin.do(http.MethodPatch, "/api/me/preferences", map[string]any{"editorKeymap": long}), http.StatusOK)
	wantStatus(t, admin.do(http.MethodPatch, "/api/me/preferences", map[string]any{"editorKeymap": long + "x"}),
		http.StatusBadRequest)
	// Digits group by 3 or by 4 only.
	wantStatus(t, admin.do(http.MethodPatch, "/api/me/preferences", map[string]any{"amountGrouping": 5}),
		http.StatusBadRequest)
	// The mode is one of the three.
	wantStatus(t, admin.do(http.MethodPatch, "/api/me/preferences", map[string]any{"editorMode": "emacs"}),
		http.StatusBadRequest)

	// Each user has their own.
	hs.addUser("ming", "ming-password")
	ming := hs.browser().mustLogin("ming", "ming-password")
	decode(t, ming.do(http.MethodGet, "/api/me/preferences", nil), &p)
	if p.EditorKeymap != "" {
		t.Fatalf("other user's keymap = %q", p.EditorKeymap)
	}
	wantStatus(t, hs.browser().do(http.MethodGet, "/api/me/preferences", nil), http.StatusUnauthorized)
}
