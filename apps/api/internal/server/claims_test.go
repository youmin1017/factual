package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"

	"github.com/google/uuid"

	"factual/apps/api/internal/api"
)

// Claiming a placeholder (ADR-016, ADR-105, ADR-132, ADR-138): its creator
// makes a link on the 分帳 page, the friend registers through it as that
// placeholder, and their first budget opens their friend and group
// accounts from the shared expenses so far.

func listFriends(t *testing.T, b *browser) map[uuid.UUID]api.Friend {
	t.Helper()
	rec := b.do(http.MethodGet, "/api/friends", nil)
	wantStatus(t, rec, http.StatusOK)
	var list []api.Friend
	decode(t, rec, &list)
	out := map[uuid.UUID]api.Friend{}
	for _, f := range list {
		out[f.Id] = f
	}
	return out
}

func TestClaimingAPlaceholder(t *testing.T) {
	hs := newHarness(t)
	admin := hs.browser().mustLogin(adminName, adminPassword)
	me, _ := admin.me()
	f := newLedgerFixture(t, admin)

	// 小華 and 阿明 are placeholders, both in a trip; 小華 gets a link in
	// the same batch that adds them.
	hua, ming, trip, link := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	rec := admin.do(http.MethodPost, "/api/splitting/batch", api.SplittingBatch{
		Friends: []api.FriendUpsert{{Id: hua, DisplayName: "小華"}, {Id: ming, DisplayName: "阿明"}},
		Groups:  []api.GroupUpsert{{Id: trip, Name: "花蓮", Members: []uuid.UUID{hua, ming}}},
		Invites: []api.InviteUpsert{{Id: link, FriendId: hua}}, DeleteFriends: []uuid.UUID{}, DeleteGroups: []uuid.UUID{},
		RevokeInvites: []uuid.UUID{}, Requests: []api.FriendRequestInput{}, AcceptRequests: []uuid.UUID{},
		DeclineRequests: []uuid.UUID{}, Shares: []api.ShareUpsert{}, RevokeShares: []uuid.UUID{}, Budgets: []api.PartyBudget{}, EditRules: []api.EditRule{}, Merges: []api.PlaceholderSetting{},
	})
	wantStatus(t, rec, http.StatusOK)
	var saved api.SplittingBatchSaved
	decode(t, rec, &saved)
	if len(saved.Invites) != 1 || saved.Invites[0].Id != link || saved.Invites[0].Token == "" {
		t.Fatalf("saved = %+v", saved)
	}
	token := saved.Invites[0].Token
	friends := listFriends(t, admin)
	if inv := friends[hua].Invite; inv == nil || inv.Id != link || inv.Token == nil || *inv.Token != token {
		t.Fatalf("小華's invite = %+v", inv)
	}
	if friends[ming].Invite != nil {
		t.Fatalf("阿明 has an invite: %+v", friends[ming].Invite)
	}

	// A link is only for a placeholder friend of the caller.
	stranger := uuid.New()
	_, probs := saveSplitting(admin, api.SplittingBatch{Invites: []api.InviteUpsert{{Id: uuid.New(), FriendId: stranger}}})
	if probs[stranger].Code != "not_found" {
		t.Fatalf("stranger = %+v", probs)
	}

	// Dinner with 小華: I paid 2,400, split equally. In the trip 小華 paid
	// 900 for the three of us: 小華 is owed 600 there.
	friend := friends[hua]
	dinner := api.SharedExpenseInput{
		Id: uuid.New(), Kind: api.SharedKindExpense, Date: day(5), Description: "晚餐", Total: 2400,
		SplitMethod: api.Equal, Payers: []api.SharedPayer{{UserId: me.Id, Amount: 2400}},
		Shares:    []api.SharedShareInput{{UserId: me.Id}, {UserId: hua}},
		AccountId: &f.bank.Id, CategoryId: &f.food.Id,
	}
	if code, probs := saveShared(admin, friend, []api.SharedExpenseInput{dinner}); code != http.StatusOK {
		t.Fatalf("dinner = %d %+v", code, probs)
	}
	group := api.Group{Id: trip}
	if code, probs := saveGroup(admin, group, []api.SharedExpenseInput{{
		Id: uuid.New(), Kind: api.SharedKindExpense, Date: day(6), Description: "民宿", Total: 900,
		SplitMethod: api.Equal, Payers: []api.SharedPayer{{UserId: hua, Amount: 900}},
		Shares:     []api.SharedShareInput{{UserId: me.Id}, {UserId: hua}, {UserId: ming}},
		CategoryId: &f.food.Id,
	}}); code != http.StatusOK {
		t.Fatalf("trip = %d %+v", code, probs)
	}

	// Following the link shows whose name it claims and who sent it.
	visitor := hs.browser()
	rec = visitor.do(http.MethodGet, "/api/auth/links/"+token, nil)
	wantStatus(t, rec, http.StatusOK)
	var info api.LinkInfo
	decode(t, rec, &info)
	if info.Purpose != api.LinkInfoPurposeClaim || info.DisplayName != "小華" || info.InvitedBy != me.DisplayName {
		t.Fatalf("link info = %+v", info)
	}

	// Registering through it makes the placeholder a user: same id.
	rec = visitor.do(http.MethodPost, "/api/auth/join", api.JoinRequest{
		Token: token, Username: "hua", DisplayName: "華華", Password: "hua-password",
	})
	wantStatus(t, rec, http.StatusOK)
	var u api.CurrentUser
	decode(t, rec, &u)
	if u.Id != hua || u.Username != "hua" || u.DisplayName != "華華" {
		t.Fatalf("claimed = %+v", u)
	}
	wantError(t, hs.browser().do(http.MethodPost, "/api/auth/join", api.JoinRequest{
		Token: token, Username: "again", DisplayName: "again", Password: "again-password",
	}), http.StatusNotFound, "link_invalid")
	hs.browser().mustLogin("hua", "hua-password")

	// Its creator sees a friend with an account now, and no link.
	friends = listFriends(t, admin)
	if f := friends[hua]; f.Placeholder || f.DisplayName != "華華" || f.Invite != nil {
		t.Fatalf("小華 after claiming = %+v", f)
	}

	// Their first budget must be in the expenses' currency; it takes the
	// expenses so far one by one, for review (ADR-221): the friend account
	// (what they owe me, 1,200) and the group account (what the trip owes
	// them, 600), their shares in the category of my path their starter
	// categories have (none in 待分類) and the 900 they paid from the
	// suspense account, with no opening balance.
	wantError(t, visitor.do(http.MethodPost, "/api/budgets", api.BudgetCreate{Name: "我的", Currency: "USD"}),
		http.StatusConflict, "splitting_currency")
	budget := createBudget(t, visitor, "我的", true)
	balances := map[string]int64{}
	var friendAccount uuid.UUID
	for _, a := range listAccounts(t, visitor, budget) {
		switch {
		case a.FriendId != nil && *a.FriendId == me.Id:
			balances["friend"] = a.Balance
			friendAccount = a.Id
		case a.GroupId != nil && *a.GroupId == trip:
			balances["group"] = a.Balance
		case a.Kind == api.AccountKindSuspense:
			balances["suspense"] = a.Balance
		}
	}
	if balances["friend"] != -1200 || balances["group"] != 600 || balances["suspense"] != -900 {
		t.Fatalf("balances = %+v", balances)
	}
	sum := summary(t, visitor, budget)
	if sum.Pool != 0 || sum.EnvelopeBalance != -1500 || sum.Uncategorized != 0 || sum.Review != 2 {
		t.Fatalf("summary = %+v", sum)
	}
	var written, openingsAtFirst int
	if err := hs.pool.QueryRow(context.Background(), `
		select count(*) filter (where t.needs_review and t.shared_expense_id is not null),
		       count(*) filter (where t.is_opening)
		  from transactions t where t.budget_id = $1`, budget.Id).Scan(&written, &openingsAtFirst); err != nil {
		t.Fatal(err)
	}
	if written != 2 || openingsAtFirst != 0 {
		t.Fatalf("transactions written = %d, opening balances = %d", written, openingsAtFirst)
	}

	// When I change the dinner, it is written into their budget as their own
	// transaction (M15), marked for review, and no longer in their opening
	// balance.
	dinner.Total = 3000
	dinner.Payers[0].Amount = 3000
	if code, probs := saveShared(admin, friend, []api.SharedExpenseInput{dinner}); code != http.StatusOK {
		t.Fatalf("dinner again = %d %+v", code, probs)
	}
	if got := balanceOf(t, visitor, budget, friendAccount); got != -1500 {
		t.Fatalf("friend balance after the change = %d", got)
	}
	var generated bool
	if err := hs.pool.QueryRow(context.Background(), `
		select t.needs_review from transactions t
		 where t.budget_id = $1 and t.shared_expense_id = $2`, budget.Id, dinner.Id).Scan(&generated); err != nil || !generated {
		t.Fatalf("their transaction of the dinner: review=%v err=%v", generated, err)
	}
	var openings int
	if err := hs.pool.QueryRow(context.Background(), `
		select count(*) from transactions t join entries e on e.transaction_id = t.id
		 where e.account_id = $1 and t.is_opening`, friendAccount).Scan(&openings); err != nil || openings != 0 {
		t.Fatalf("opening balances left on the friend account: %d (%v)", openings, err)
	}
	// Deleting it leaves nothing to open with.
	if code, probs := saveShared(admin, friend, nil, dinner.Id); code != http.StatusOK {
		t.Fatalf("delete dinner = %d %+v", code, probs)
	}
	if got := balanceOf(t, visitor, budget, friendAccount); got != 0 {
		t.Fatalf("friend balance after deleting = %d", got)
	}

	// A link can be revoked; a placeholder with a link can still be removed.
	second := uuid.New()
	_, _ = saveSplitting(admin, api.SplittingBatch{Invites: []api.InviteUpsert{{Id: second, FriendId: ming}}})
	if code, probs := saveSplitting(admin, api.SplittingBatch{RevokeInvites: []uuid.UUID{second}}); code != http.StatusOK {
		t.Fatalf("revoke = %d %+v", code, probs)
	}
	if listFriends(t, admin)[ming].Invite != nil {
		t.Fatal("a revoked link is still listed")
	}
	lone, third := uuid.New(), uuid.New()
	if code, probs := saveSplitting(admin, api.SplittingBatch{
		Friends: []api.FriendUpsert{{Id: lone, DisplayName: "路人"}}, Invites: []api.InviteUpsert{{Id: third, FriendId: lone}},
	}); code != http.StatusOK {
		t.Fatalf("lone = %d %+v", code, probs)
	}
	if code, probs := saveSplitting(admin, api.SplittingBatch{DeleteFriends: []uuid.UUID{lone}}); code != http.StatusOK {
		t.Fatalf("delete lone = %d %+v", code, probs)
	}
	// And a friend with an account gets no link.
	_, probs = saveSplitting(admin, api.SplittingBatch{Invites: []api.InviteUpsert{{Id: uuid.New(), FriendId: hua}}})
	if probs[hua].Code != "not_placeholder" {
		t.Fatalf("registered = %+v", probs)
	}
}

// Registering through a join or claim link with a sign-in identity instead
// of a password (ADR-132): the link is the approval ADR-047 asks for.
func TestJoinWithAnIdentity(t *testing.T) {
	hs := newHarness(t)
	idp := newFakeIdP(t, "factual")
	admin := hs.browser().mustLogin(adminName, adminPassword)
	wantStatus(t, saveProviders(admin, []api.OidcProviderUpsert{providerUpsert("corp", idp.srv.URL, "top-secret")}), http.StatusOK)
	newLedgerFixture(t, admin) // splitting needs a budget

	joinID := uuid.New()
	rec := saveUsers(admin, api.UsersBatch{Links: []api.NewLink{{Id: joinID, Purpose: api.LinkPurposeJoin}}})
	wantStatus(t, rec, http.StatusOK)
	var saved api.UsersBatchSaved
	decode(t, rec, &saved)
	token := saved.Created[0].Token
	start := func(token, username, display string) string {
		return "/api/auth/oidc/corp/join?token=" + url.QueryEscape(token) +
			"&username=" + url.QueryEscape(username) + "&displayName=" + url.QueryEscape(display)
	}
	signIn := func(b *browser, start, sub string) *httptest.ResponseRecorder {
		t.Helper()
		rec := b.do(http.MethodGet, start, nil)
		wantStatus(t, rec, http.StatusFound)
		code, state := idp.authorize(rec.Header().Get("Location"), sub, sub+"@corp.test")
		return b.do(http.MethodGet, "/api/auth/oidc/callback?code="+url.QueryEscape(code)+"&state="+url.QueryEscape(state), nil)
	}

	// The names are checked before leaving for the provider.
	page := "/join/" + token
	wantRedirect(t, hs.browser().do(http.MethodGet, start(token, "a b", "華"), nil), page+"?error=invalid_username")
	wantRedirect(t, hs.browser().do(http.MethodGet, start(token, adminName, "華"), nil), page+"?error=username_taken")
	wantRedirect(t, hs.browser().do(http.MethodGet, start("nope", "hua", "華"), nil), "/join/nope?error=link_invalid")

	// Signing in registers, links the identity and logs in; no password.
	hua := hs.browser()
	wantRedirect(t, signIn(hua, start(token, "hua", "華"), "sub-hua"), "/")
	u, status := hua.me()
	if status != http.StatusOK || u.Username != "hua" || u.DisplayName != "華" {
		t.Fatalf("/me = %d %+v", status, u)
	}
	if got := userNamed(t, listUsers(t, admin), "hua"); got.HasPassword || got.Identities != 1 {
		t.Fatalf("hua = %+v", got)
	}
	// The identity logs in from now on; the link is used.
	wantRedirect(t, signIn(hs.browser(), "/api/auth/oidc/corp/login", "sub-hua"), "/")
	wantRedirect(t, hs.browser().do(http.MethodGet, start(token, "other", "其他"), nil), page+"?error=link_invalid")

	// A claim link works the same way, as the placeholder; an identity
	// already linked to someone is refused and leaves the link open.
	ming, link := uuid.New(), uuid.New()
	_, probs := saveSplitting(admin, api.SplittingBatch{
		Friends: []api.FriendUpsert{{Id: ming, DisplayName: "小明"}}, Invites: []api.InviteUpsert{{Id: link, FriendId: ming}},
	})
	if probs != nil {
		t.Fatalf("splitting = %+v", probs)
	}
	claim := *listFriends(t, admin)[ming].Invite.Token
	wantRedirect(t, signIn(hs.browser(), start(claim, "ming", "小明"), "sub-hua"), "/join/"+claim+"?error=oidc_identity_taken")
	visitor := hs.browser()
	wantRedirect(t, signIn(visitor, start(claim, "ming", "阿明"), "sub-ming"), "/")
	if u, _ := visitor.me(); u.Id != ming || u.DisplayName != "阿明" {
		t.Fatalf("claimed = %+v", u)
	}
}
