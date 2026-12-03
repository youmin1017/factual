package server

import (
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"

	"factual/apps/api/internal/api"
)

// Read-only share links of a group's or a friend's splitting (ADR-134).
func TestShareLinks(t *testing.T) {
	hs := newHarness(t)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	me, _ := admin.me()
	f := newLedgerFixture(t, admin)

	// A friend and a trip with them, each shared in the batch that makes them.
	ming, trip, tripLink, mingLink := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	rec := admin.do(http.MethodPost, "/api/splitting/batch", api.SplittingBatch{
		Friends:       []api.FriendUpsert{{Id: ming, DisplayName: "小明"}},
		Groups:        []api.GroupUpsert{{Id: trip, Name: "花蓮", Members: []uuid.UUID{ming}}},
		Shares:        []api.ShareUpsert{{Id: tripLink, PartyId: trip}, {Id: mingLink, PartyId: ming}},
		DeleteFriends: []uuid.UUID{}, DeleteGroups: []uuid.UUID{}, Invites: []api.InviteUpsert{}, RevokeInvites: []uuid.UUID{},
		Requests: []api.FriendRequestInput{}, AcceptRequests: []uuid.UUID{}, DeclineRequests: []uuid.UUID{},
		RevokeShares: []uuid.UUID{}, Budgets: []api.PartyBudget{}, EditRules: []api.EditRule{}, Merges: []api.PlaceholderSetting{},
	})
	wantStatus(t, rec, http.StatusOK)
	var saved api.SplittingBatchSaved
	decode(t, rec, &saved)
	tokens := map[uuid.UUID]string{}
	for _, l := range saved.Shares {
		tokens[l.Id] = l.Token
	}
	if len(tokens) != 2 || tokens[tripLink] == "" || tokens[mingLink] == "" {
		t.Fatalf("saved = %+v", saved)
	}
	friend := listFriends(t, admin)[ming]
	if friend.Share == nil || friend.Share.Token == nil || *friend.Share.Token != tokens[mingLink] {
		t.Fatalf("friend's share = %+v", friend.Share)
	}
	group := api.Group{Id: trip}

	// The trip: 小明 paid 900 for both; I paid 2,400 for dinner with 小明.
	if code, probs := saveGroup(admin, group, []api.SharedExpenseInput{{
		Id: uuid.New(), Kind: api.SharedKindExpense, Date: day(6), Description: "民宿", Note: "我的私人備註", Total: 900,
		SplitMethod: api.Equal, Payers: []api.SharedPayer{{UserId: ming, Amount: 900}},
		Shares:     []api.SharedShareInput{{UserId: me.Id}, {UserId: ming}},
		CategoryId: &f.food.Id,
	}}); code != http.StatusOK {
		t.Fatalf("trip = %d %+v", code, probs)
	}
	if code, probs := saveShared(admin, friend, []api.SharedExpenseInput{{
		Id: uuid.New(), Kind: api.SharedKindExpense, Date: day(5), Description: "晚餐", Total: 2400,
		SplitMethod: api.Equal, Payers: []api.SharedPayer{{UserId: me.Id, Amount: 2400}},
		Shares:    []api.SharedShareInput{{UserId: me.Id}, {UserId: ming}},
		AccountId: &f.bank.Id, CategoryId: &f.food.Id,
	}}); code != http.StatusOK {
		t.Fatalf("dinner = %d %+v", code, probs)
	}

	// Anyone with the link sees the expenses and the balances, names
	// included, and nothing of the budget (no notes, accounts, categories).
	visitor := hs.browser()
	read := func(token string) (api.SharedSplitting, string) {
		t.Helper()
		rec := visitor.do(http.MethodGet, "/api/shares/"+token, nil)
		wantStatus(t, rec, http.StatusOK)
		var out api.SharedSplitting
		decode(t, rec, &out)
		return out, rec.Body.String()
	}
	g, body := read(tokens[tripLink])
	if g.Kind != api.SharedSplittingKindGroup || g.Name != "花蓮" || g.Currency != "TWD" || len(g.Expenses) != 1 || len(g.Members) != 2 {
		t.Fatalf("group share = %+v", g)
	}
	balances := map[string]int64{}
	for _, m := range g.Members {
		balances[m.DisplayName] = m.Balance
	}
	if balances["小明"] != 450 || balances[me.DisplayName] != -450 {
		t.Fatalf("group balances = %+v", balances)
	}
	for _, leak := range []string{"我的私人備註", f.food.Id.String(), f.bank.Id.String(), f.budget.Id.String()} {
		if strings.Contains(body, leak) {
			t.Fatalf("the share shows %q: %s", leak, body)
		}
	}
	fr, _ := read(tokens[mingLink])
	if fr.Kind != api.SharedSplittingKindFriend || fr.Name != me.DisplayName+" 和 小明" || len(fr.Expenses) != 1 ||
		fr.Members[0].UserId != me.Id || fr.Members[0].Balance != 1200 || fr.Members[1].Balance != -1200 {
		t.Fatalf("friend share = %+v", fr)
	}

	// A new link replaces the open one; a revoked one shows nothing.
	again := uuid.New()
	if code, probs := saveSplitting(admin, api.SplittingBatch{Shares: []api.ShareUpsert{{Id: again, PartyId: trip}}}); code != http.StatusOK {
		t.Fatalf("again = %d %+v", code, probs)
	}
	wantError(t, visitor.do(http.MethodGet, "/api/shares/"+tokens[tripLink], nil), http.StatusNotFound, "link_invalid")
	if code, probs := saveSplitting(admin, api.SplittingBatch{RevokeShares: []uuid.UUID{mingLink}}); code != http.StatusOK {
		t.Fatalf("revoke = %d %+v", code, probs)
	}
	wantError(t, visitor.do(http.MethodGet, "/api/shares/"+tokens[mingLink], nil), http.StatusNotFound, "link_invalid")
	wantError(t, visitor.do(http.MethodGet, "/api/shares/nope", nil), http.StatusNotFound, "link_invalid")
	if listFriends(t, admin)[ming].Share != nil {
		t.Fatal("a revoked link is still listed")
	}

	// Only one's own friends and groups.
	stranger := uuid.New()
	_, probs := saveSplitting(admin, api.SplittingBatch{Shares: []api.ShareUpsert{{Id: uuid.New(), PartyId: stranger}}})
	if probs[stranger].Code != "not_found" {
		t.Fatalf("stranger = %+v", probs)
	}
}
