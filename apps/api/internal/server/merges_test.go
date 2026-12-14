package server

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"

	"factual/apps/api/internal/api"
)

// A placeholder is set to the person it really is (M16, ADR-153): its
// direct expenses move once its creator and the person are friends, its
// place in each group once the person is a member, and every ledger stays
// balanced.

func onBudgetHolds(t *testing.T, b *browser, budget api.Budget) {
	t.Helper()
	s := summary(t, b, budget)
	if s.OnBudgetBalance != s.Pool+s.EnvelopeBalance {
		t.Fatalf("on budget %d != pool %d + envelopes %d", s.OnBudgetBalance, s.Pool, s.EnvelopeBalance)
	}
}

func TestSettingAPlaceholderToARegisteredUser(t *testing.T) {
	hs := newHarness(t)
	hs.addUser("ming", "ming-password")
	admin := hs.browser().mustLogin(adminName, adminPassword)
	ming := hs.browser().mustLogin("ming", "ming-password")
	me, _ := admin.me()
	mingUser, _ := ming.me()
	f := newLedgerFixture(t, admin)
	mings := createBudget(t, ming, "明的帳", true)

	// 小明 is a placeholder of the admin's, in 花蓮 too.
	xm, trip := uuid.New(), uuid.New()
	if code, probs := saveSplitting(admin, api.SplittingBatch{
		Friends: []api.FriendUpsert{{Id: xm, DisplayName: "小明"}},
		Groups:  []api.GroupUpsert{{Id: trip, Name: "花蓮", Members: []uuid.UUID{xm}}},
	}); code != http.StatusOK {
		t.Fatalf("friends = %d %+v", code, probs)
	}
	placeholder := listFriends(t, admin)[xm]
	hotpot := api.SharedExpenseInput{
		Id: uuid.New(), Kind: api.SharedKindExpense, Date: day(5), Description: "火鍋", Total: 1200,
		SplitMethod: api.Equal, Payers: []api.SharedPayer{{UserId: me.Id, Amount: 1200}},
		Shares:    []api.SharedShareInput{{UserId: me.Id}, {UserId: xm}},
		AccountId: &f.bank.Id, CategoryId: &f.food.Id,
	}
	if code, probs := saveShared(admin, placeholder, []api.SharedExpenseInput{hotpot}); code != http.StatusOK {
		t.Fatalf("hotpot = %d %+v", code, probs)
	}
	inn := api.SharedExpenseInput{
		Id: uuid.New(), Kind: api.SharedKindExpense, Date: day(6), Description: "民宿", Total: 900,
		SplitMethod: api.Equal, Payers: []api.SharedPayer{{UserId: me.Id, Amount: 900}},
		Shares:    []api.SharedShareInput{{UserId: me.Id}, {UserId: xm}},
		AccountId: &f.bank.Id, CategoryId: &f.food.Id,
	}
	if code, probs := saveGroup(admin, api.Group{Id: trip}, []api.SharedExpenseInput{inn}); code != http.StatusOK {
		t.Fatalf("inn = %d %+v", code, probs)
	}
	friendAccount := *listFriends(t, admin)[xm].AccountId

	// Unknown usernames, the caller's own and a claim link while set are refused.
	link := uuid.New()
	code, probs := saveSplitting(admin, api.SplittingBatch{Merges: []api.PlaceholderSetting{{FriendId: xm, Username: ptr("nobody")}}})
	if code != http.StatusUnprocessableEntity || probs[xm].Code != "user_not_found" {
		t.Fatalf("unknown = %d %+v", code, probs)
	}
	code, probs = saveSplitting(admin, api.SplittingBatch{
		Merges:  []api.PlaceholderSetting{{FriendId: xm, Username: ptr("@ming")}},
		Invites: []api.InviteUpsert{{Id: link, FriendId: xm}},
	})
	if code != http.StatusUnprocessableEntity || probs[xm].Code != "merge_pending" {
		t.Fatalf("with a link = %d %+v", code, probs)
	}

	// Set to @ming: they are not friends yet, so a request goes out and
	// nothing moves.
	if code, probs := saveSplitting(admin, api.SplittingBatch{Merges: []api.PlaceholderSetting{{FriendId: xm, Username: ptr("@ming")}}}); code != http.StatusOK {
		t.Fatalf("set = %d %+v", code, probs)
	}
	got := listFriends(t, admin)[xm]
	if got.Becomes == nil || got.Becomes.UserId != mingUser.Id || !got.Becomes.WaitingFriend ||
		len(got.Becomes.WaitingGroups) != 1 || got.Becomes.WaitingGroups[0] != "花蓮" || got.Balance != 600 {
		t.Fatalf("set placeholder = %+v %+v", got, got.Becomes)
	}
	requests := friendRequests(t, ming)
	if len(requests) != 1 || !requests[0].Incoming || requests[0].Replaces == nil ||
		requests[0].Replaces.Name != "小明" || requests[0].Replaces.Expenses != 1 || requests[0].Replaces.Net != -600 {
		t.Fatalf("ming's requests = %+v", requests)
	}

	// Ming accepts: the direct expense is theirs, the admin's friend
	// account is the one for ming, and ming's opens owing 600.
	if code, probs := saveSplitting(ming, api.SplittingBatch{AcceptRequests: []uuid.UUID{me.Id}}); code != http.StatusOK {
		t.Fatalf("accept = %d %+v", code, probs)
	}
	friends := listFriends(t, admin)
	if friends[mingUser.Id].AccountId == nil || *friends[mingUser.Id].AccountId != friendAccount || friends[mingUser.Id].Balance != 600 ||
		friends[mingUser.Id].ExpenseCount != 1 {
		t.Fatalf("admin's ming = %+v", friends[mingUser.Id])
	}
	if p, ok := friends[xm]; !ok || p.Becomes == nil || p.Becomes.WaitingFriend || p.ExpenseCount != 0 {
		t.Fatalf("placeholder waiting for the group = %+v", p)
	}
	if got := listFriends(t, ming)[me.Id]; got.Balance != -600 {
		t.Fatalf("ming's admin = %+v", got)
	}
	invites := groupInvites(t, ming)
	if len(invites) != 1 || invites[0].GroupId != trip || invites[0].Replaces == nil || invites[0].Replaces.Net != -450 {
		t.Fatalf("ming's invites = %+v", invites)
	}

	// Ming accepts 花蓮: they take 小明's place, and the placeholder is gone.
	if code, probs := saveSplitting(ming, api.SplittingBatch{AcceptRequests: []uuid.UUID{trip}}); code != http.StatusOK {
		t.Fatalf("accept group = %d %+v", code, probs)
	}
	if _, ok := listFriends(t, admin)[xm]; ok {
		t.Fatal("the placeholder is still listed")
	}
	balances := memberBalances(groupNamed(t, admin, trip))
	if len(balances) != 2 || balances[mingUser.Id] != -450 || balances[me.Id] != 450 {
		t.Fatalf("花蓮 = %+v", balances)
	}
	if g := groupNamed(t, ming, trip); g.Balance != -450 {
		t.Fatalf("ming's 花蓮 = %+v", g)
	}
	onBudgetHolds(t, admin, f.budget)
	onBudgetHolds(t, ming, mings)
	if got := balanceOf(t, admin, f.budget, friendAccount); got != 600 {
		t.Fatalf("admin's friend account = %d", got)
	}
	// What moved reached ming's budget one by one, for review, with no
	// opening balance (ADR-221): the direct expense and the trip's.
	var written, openings int
	if err := hs.pool.QueryRow(context.Background(), `
		select count(*) filter (where t.needs_review and t.shared_expense_id is not null),
		       count(*) filter (where t.is_opening and exists (
		           select 1 from entries e join accounts a on a.id = e.account_id
		            where e.transaction_id = t.id and (a.friend_user_id is not null or a.group_id is not null)))
		  from transactions t where t.budget_id = $1`, mings.Id).Scan(&written, &openings); err != nil {
		t.Fatal(err)
	}
	if written != 2 || openings != 0 {
		t.Fatalf("ming's transactions written = %d, splitting opening balances = %d", written, openings)
	}
}

func TestSettingAPlaceholderToAnother(t *testing.T) {
	hs := newHarness(t)
	hs.addUser("jie", "jie-password")
	admin := hs.browser().mustLogin(adminName, adminPassword)
	jie := hs.browser().mustLogin("jie", "jie-password")
	me, _ := admin.me()
	f := newLedgerFixture(t, admin)

	hua, huazai, mei, crew := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	if code, probs := saveSplitting(admin, api.SplittingBatch{
		Friends: []api.FriendUpsert{{Id: hua, DisplayName: "阿華"}, {Id: huazai, DisplayName: "華仔"}, {Id: mei, DisplayName: "小美"}},
		Groups:  []api.GroupUpsert{{Id: crew, Name: "球隊", Members: []uuid.UUID{hua, huazai}}},
	}); code != http.StatusOK {
		t.Fatalf("friends = %d %+v", code, probs)
	}
	friends := listFriends(t, admin)
	drinks := api.SharedExpenseInput{
		Id: uuid.New(), Kind: api.SharedKindExpense, Date: day(5), Description: "飲料", Total: 200,
		SplitMethod: api.Equal, Payers: []api.SharedPayer{{UserId: me.Id, Amount: 200}},
		Shares:    []api.SharedShareInput{{UserId: me.Id}, {UserId: hua}},
		AccountId: &f.bank.Id, CategoryId: &f.food.Id,
	}
	if code, probs := saveShared(admin, friends[hua], []api.SharedExpenseInput{drinks}); code != http.StatusOK {
		t.Fatalf("drinks = %d %+v", code, probs)
	}
	court := api.SharedExpenseInput{
		Id: uuid.New(), Kind: api.SharedKindExpense, Date: day(6), Description: "場地", Total: 300,
		SplitMethod: api.Equal, Payers: []api.SharedPayer{{UserId: me.Id, Amount: 300}},
		Shares:    []api.SharedShareInput{{UserId: me.Id}, {UserId: hua}, {UserId: huazai}},
		AccountId: &f.bank.Id, CategoryId: &f.food.Id,
	}
	if code, probs := saveGroup(admin, api.Group{Id: crew}, []api.SharedExpenseInput{court}); code != http.StatusOK {
		t.Fatalf("court = %d %+v", code, probs)
	}

	// An expense naming both is in the way.
	code, probs := saveSplitting(admin, api.SplittingBatch{Merges: []api.PlaceholderSetting{{FriendId: hua, PlaceholderId: &huazai}}})
	if code != http.StatusUnprocessableEntity || probs[hua].Code != "named_twice" || !strings.Contains(probs[hua].Message, "場地") {
		t.Fatalf("named twice = %d %+v", code, probs)
	}
	if code, probs := saveGroup(admin, api.Group{Id: crew}, nil, court.Id); code != http.StatusOK {
		t.Fatalf("delete court = %d %+v", code, probs)
	}

	// Without it, 阿華 becomes 華仔 at once: the drinks, the friend account's
	// entries and the place in 球隊.
	if code, probs := saveSplitting(admin, api.SplittingBatch{Merges: []api.PlaceholderSetting{{FriendId: hua, PlaceholderId: &huazai}}}); code != http.StatusOK {
		t.Fatalf("set = %d %+v", code, probs)
	}
	friends = listFriends(t, admin)
	if _, ok := friends[hua]; ok {
		t.Fatal("阿華 is still listed")
	}
	if got := friends[huazai]; got.Balance != 100 || got.ExpenseCount != 1 {
		t.Fatalf("華仔 = %+v", got)
	}
	members := groupNamed(t, admin, crew).Members
	if len(members) != 2 || members[1].UserId != huazai {
		t.Fatalf("球隊 = %+v", members)
	}
	onBudgetHolds(t, admin, f.budget)

	// Set to @jie, who declines: the setting is dropped and nothing moved.
	lunch := api.SharedExpenseInput{
		Id: uuid.New(), Kind: api.SharedKindExpense, Date: day(7), Description: "午餐", Total: 400,
		SplitMethod: api.Equal, Payers: []api.SharedPayer{{UserId: me.Id, Amount: 400}},
		Shares:    []api.SharedShareInput{{UserId: me.Id}, {UserId: mei}},
		AccountId: &f.bank.Id, CategoryId: &f.food.Id,
	}
	if code, probs := saveShared(admin, friends[mei], []api.SharedExpenseInput{lunch}); code != http.StatusOK {
		t.Fatalf("lunch = %d %+v", code, probs)
	}
	if code, probs := saveSplitting(admin, api.SplittingBatch{Merges: []api.PlaceholderSetting{{FriendId: mei, Username: ptr("jie")}}}); code != http.StatusOK {
		t.Fatalf("set mei = %d %+v", code, probs)
	}
	if code, probs := saveSplitting(jie, api.SplittingBatch{DeclineRequests: []uuid.UUID{me.Id}}); code != http.StatusOK {
		t.Fatalf("decline = %d %+v", code, probs)
	}
	if got := listFriends(t, admin)[mei]; got.Becomes != nil || got.ExpenseCount != 1 || got.Balance != 200 {
		t.Fatalf("小美 after declining = %+v", got)
	}

	// Set again and cleared by the creator: the request is withdrawn.
	if code, probs := saveSplitting(admin, api.SplittingBatch{Merges: []api.PlaceholderSetting{{FriendId: mei, Username: ptr("jie")}}}); code != http.StatusOK {
		t.Fatalf("set mei again = %d %+v", code, probs)
	}
	if code, probs := saveSplitting(admin, api.SplittingBatch{Merges: []api.PlaceholderSetting{{FriendId: mei}}}); code != http.StatusOK {
		t.Fatalf("clear = %d %+v", code, probs)
	}
	if len(friendRequests(t, jie)) != 0 || listFriends(t, admin)[mei].Becomes != nil {
		t.Fatal("clearing left the request or the setting")
	}
}

// An archived group lists no invites and its balances are zero: the
// placeholder's place there moves at once.
func TestSettingAPlaceholderInAnArchivedGroup(t *testing.T) {
	hs := newHarness(t)
	hs.addUser("ming", "ming-password")
	admin := hs.browser().mustLogin(adminName, adminPassword)
	ming := hs.browser().mustLogin("ming", "ming-password")
	me, _ := admin.me()
	mingUser, _ := ming.me()
	f := newLedgerFixture(t, admin)
	createBudget(t, ming, "明的帳", true)

	xm, old := uuid.New(), uuid.New()
	if code, probs := saveSplitting(admin, api.SplittingBatch{
		Friends: []api.FriendUpsert{{Id: xm, DisplayName: "小明"}},
		Groups:  []api.GroupUpsert{{Id: old, Name: "去年", Members: []uuid.UUID{xm}}},
	}); code != http.StatusOK {
		t.Fatalf("friends = %d %+v", code, probs)
	}
	// Each paid their half: settled.
	meal := api.SharedExpenseInput{
		Id: uuid.New(), Kind: api.SharedKindExpense, Date: day(5), Description: "晚餐", Total: 200,
		SplitMethod: api.Equal, Payers: []api.SharedPayer{{UserId: me.Id, Amount: 100}, {UserId: xm, Amount: 100}},
		Shares:    []api.SharedShareInput{{UserId: me.Id}, {UserId: xm}},
		AccountId: &f.bank.Id, CategoryId: &f.food.Id,
	}
	if code, probs := saveGroup(admin, api.Group{Id: old}, []api.SharedExpenseInput{meal}); code != http.StatusOK {
		t.Fatalf("meal = %d %+v", code, probs)
	}
	if code, probs := saveSplitting(admin, api.SplittingBatch{
		Groups: []api.GroupUpsert{{Id: old, Name: "去年", Members: []uuid.UUID{xm}, Archived: true}},
	}); code != http.StatusOK {
		t.Fatalf("archive = %d %+v", code, probs)
	}

	if code, probs := saveSplitting(admin, api.SplittingBatch{Merges: []api.PlaceholderSetting{{FriendId: xm, Username: ptr("ming")}}}); code != http.StatusOK {
		t.Fatalf("set = %d %+v", code, probs)
	}
	members := groupNamed(t, admin, old).Members
	if len(members) != 2 || members[1].UserId != mingUser.Id || members[1].Pending {
		t.Fatalf("去年 = %+v", members)
	}
	if got := listFriends(t, admin)[xm]; got.Becomes == nil || !got.Becomes.WaitingFriend || len(got.Becomes.WaitingGroups) != 0 {
		t.Fatalf("placeholder = %+v", got.Becomes)
	}
	if len(groupInvites(t, ming)) != 0 {
		t.Fatal("an archived group's invite")
	}
	// Accepting the request moves the rest and the placeholder goes.
	if code, probs := saveSplitting(ming, api.SplittingBatch{AcceptRequests: []uuid.UUID{me.Id}}); code != http.StatusOK {
		t.Fatalf("accept = %d %+v", code, probs)
	}
	if _, ok := listFriends(t, admin)[xm]; ok {
		t.Fatal("the placeholder is still listed")
	}
}
