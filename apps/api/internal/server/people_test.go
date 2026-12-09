package server

import (
	"net/http"
	"testing"

	"github.com/google/uuid"

	"factual/apps/api/internal/api"
)

// People start in groups (ADR-193): a name added to a group is a
// placeholder member, not a friend; anyone in the group may make them a
// friend, which is the same person rather than a copy; a friend who stays
// in a group can stop being one; and a placeholder no one refers to any
// more goes.

func memberOf(t *testing.T, b *browser, group, user uuid.UUID) (api.GroupMember, bool) {
	t.Helper()
	for _, m := range groupNamed(t, b, group).Members {
		if m.UserId == user {
			return m, true
		}
	}
	return api.GroupMember{}, false
}

func userExists(t *testing.T, hs *harness, id uuid.UUID) bool {
	t.Helper()
	var n int
	if err := hs.pool.QueryRow(t.Context(), `select count(*) from users where id = $1`, id).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n == 1
}

func TestPeopleStartInGroups(t *testing.T) {
	hs := newHarness(t)
	hs.addUser("ming", "ming-password")
	admin := hs.browser().mustLogin(adminName, adminPassword)
	ming := hs.browser().mustLogin("ming", "ming-password")
	me, _ := admin.me()
	mingUser, _ := ming.me()
	f := newLedgerFixture(t, admin)
	createBudget(t, ming, "明的帳", true)
	if code, probs := saveSplitting(admin, api.SplittingBatch{Requests: []api.FriendRequestInput{{Id: uuid.New(), Username: "ming"}}}); code != http.StatusOK {
		t.Fatalf("request = %d %+v", code, probs)
	}
	if code, probs := saveSplitting(ming, api.SplittingBatch{AcceptRequests: []uuid.UUID{me.Id}}); code != http.StatusOK {
		t.Fatalf("accept = %d %+v", code, probs)
	}

	// The company: ming and a new name, 小華, who is only a member.
	no := false
	yes := true
	office, hua := uuid.New(), uuid.New()
	if code, probs := saveSplitting(admin, api.SplittingBatch{
		Friends: []api.FriendUpsert{{Id: hua, DisplayName: "小華", Friend: &no}},
		Groups:  []api.GroupUpsert{{Id: office, Name: "公司", Members: []uuid.UUID{mingUser.Id, hua}}},
	}); code != http.StatusOK {
		t.Fatalf("office = %d %+v", code, probs)
	}
	if code, probs := saveSplitting(ming, api.SplittingBatch{AcceptRequests: []uuid.UUID{office}}); code != http.StatusOK {
		t.Fatalf("ming joins = %d %+v", code, probs)
	}
	if _, ok := listFriends(t, admin)[hua]; ok {
		t.Fatal("a member added by name became a friend")
	}
	if m, ok := memberOf(t, admin, office, hua); !ok || !m.Mine || !m.Placeholder {
		t.Fatalf("小華 for the admin = %+v", m)
	}
	if m, ok := memberOf(t, ming, office, hua); !ok || m.Mine || m.Invite != nil {
		t.Fatalf("小華 for ming = %+v", m)
	}
	lunch := api.SharedExpenseInput{
		Id: uuid.New(), Kind: api.SharedKindExpense, Date: day(5), Description: "午餐", Total: 600,
		SplitMethod: api.Equal, Payers: []api.SharedPayer{{UserId: me.Id, Amount: 600}},
		Shares:    []api.SharedShareInput{{UserId: me.Id}, {UserId: hua}},
		AccountId: &f.bank.Id, CategoryId: &f.food.Id,
	}
	if code, probs := saveGroup(admin, api.Group{Id: office}, []api.SharedExpenseInput{lunch}); code != http.StatusOK {
		t.Fatalf("lunch = %d %+v", code, probs)
	}

	// Another group takes the same 小華, not a second one; a stranger is
	// refused.
	team, stranger := uuid.New(), uuid.New()
	code, probs := saveSplitting(admin, api.SplittingBatch{
		Groups: []api.GroupUpsert{{Id: team, Name: "專案", Members: []uuid.UUID{hua, stranger}}},
	})
	if code != http.StatusUnprocessableEntity || probs[team].Code != "not_friend" {
		t.Fatalf("stranger = %d %+v", code, probs)
	}
	if code, probs := saveSplitting(admin, api.SplittingBatch{
		Groups: []api.GroupUpsert{{Id: team, Name: "專案", Members: []uuid.UUID{hua}}},
	}); code != http.StatusOK {
		t.Fatalf("team = %d %+v", code, probs)
	}

	// Ming makes 小華 a friend of theirs: the same person. Only the admin,
	// who added them, renames or invites them.
	if code, probs := saveSplitting(ming, api.SplittingBatch{
		Friends: []api.FriendUpsert{{Id: hua, DisplayName: "小華"}},
	}); code != http.StatusOK {
		t.Fatalf("ming befriends 小華 = %d %+v", code, probs)
	}
	if fr, ok := listFriends(t, ming)[hua]; !ok || fr.AccountId == nil || !fr.Placeholder {
		t.Fatalf("ming's 小華 = %+v", fr)
	}
	code, probs = saveSplitting(ming, api.SplittingBatch{
		Friends: []api.FriendUpsert{{Id: hua, DisplayName: "阿華"}},
		Invites: []api.InviteUpsert{{Id: uuid.New(), FriendId: hua}},
	})
	if code != http.StatusUnprocessableEntity || probs[hua].Code != "not_creator" {
		t.Fatalf("ming renames 小華 = %d %+v", code, probs)
	}
	// Someone else splits with 小華 directly: setting them to a user would
	// move that too, so it waits.
	code, probs = saveSplitting(admin, api.SplittingBatch{
		Merges: []api.PlaceholderSetting{{FriendId: hua, Username: ptr("ming")}},
	})
	if code != http.StatusUnprocessableEntity || probs[hua].Code != "placeholder_shared" {
		t.Fatalf("set a shared placeholder = %d %+v", code, probs)
	}

	// The admin makes 小華 a friend and splits a coffee with them; while it
	// stands they stay a friend, then become only a member again.
	if code, probs := saveSplitting(admin, api.SplittingBatch{
		Friends: []api.FriendUpsert{{Id: hua, DisplayName: "小華", Friend: &yes}},
	}); code != http.StatusOK {
		t.Fatalf("admin befriends 小華 = %d %+v", code, probs)
	}
	friend := listFriends(t, admin)[hua]
	coffee := api.SharedExpenseInput{
		Id: uuid.New(), Kind: api.SharedKindExpense, Date: day(6), Description: "咖啡", Total: 200,
		SplitMethod: api.Equal, Payers: []api.SharedPayer{{UserId: me.Id, Amount: 200}},
		Shares:    []api.SharedShareInput{{UserId: me.Id}, {UserId: hua}},
		AccountId: &f.bank.Id, CategoryId: &f.food.Id,
	}
	if code, probs := saveShared(admin, friend, []api.SharedExpenseInput{coffee}); code != http.StatusOK {
		t.Fatalf("coffee = %d %+v", code, probs)
	}
	unfriend := api.SplittingBatch{Friends: []api.FriendUpsert{{Id: hua, DisplayName: "小華", Friend: &no}}}
	code, probs = saveSplitting(admin, unfriend)
	if code != http.StatusUnprocessableEntity || probs[hua].Code != "friend_in_use" {
		t.Fatalf("unfriend with a coffee = %d %+v", code, probs)
	}
	if code, probs := saveShared(admin, friend, nil, coffee.Id); code != http.StatusOK {
		t.Fatalf("delete coffee = %d %+v", code, probs)
	}
	if code, probs := saveSplitting(admin, unfriend); code != http.StatusOK {
		t.Fatalf("unfriend = %d %+v", code, probs)
	}
	if _, ok := listFriends(t, admin)[hua]; ok {
		t.Fatal("小華 is still the admin's friend")
	}
	for _, a := range listAccounts(t, admin, f.budget) {
		if a.Id == *friend.AccountId {
			t.Fatalf("the empty friend account stayed: %+v", a)
		}
	}
	if _, ok := memberOf(t, admin, office, hua); !ok {
		t.Fatal("小華 left the group with the friendship")
	}

	// Ming deletes 小華 as a friend: still in the groups.
	if code, probs := saveSplitting(ming, api.SplittingBatch{DeleteFriends: []uuid.UUID{hua}}); code != http.StatusOK {
		t.Fatalf("ming unfriends = %d %+v", code, probs)
	}
	if _, ok := memberOf(t, ming, office, hua); !ok || !userExists(t, hs, hua) {
		t.Fatal("小華 went while in groups")
	}

	// 小李, only in 專案, goes when taken out of it: no one refers to them.
	li := uuid.New()
	if code, probs := saveSplitting(admin, api.SplittingBatch{
		Friends: []api.FriendUpsert{{Id: li, DisplayName: "小李", Friend: &no}},
		Groups:  []api.GroupUpsert{{Id: team, Name: "專案", Members: []uuid.UUID{hua, li}}},
		Invites: []api.InviteUpsert{{Id: uuid.New(), FriendId: li}},
	}); code != http.StatusOK {
		t.Fatalf("小李 = %d %+v", code, probs)
	}
	if m, ok := memberOf(t, admin, team, li); !ok || m.Invite == nil {
		t.Fatalf("小李's link = %+v", m)
	}
	if code, probs := saveSplitting(admin, api.SplittingBatch{
		Groups: []api.GroupUpsert{{Id: team, Name: "專案", Members: []uuid.UUID{hua}}},
	}); code != http.StatusOK {
		t.Fatalf("remove 小李 = %d %+v", code, probs)
	}
	if userExists(t, hs, li) {
		t.Fatal("小李 stayed after leaving their only group")
	}
}
