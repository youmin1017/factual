package server

import (
	"net/http"
	"testing"

	"github.com/google/uuid"

	"factual/apps/api/internal/api"
)

// Registered users join groups by invitation (M15, ADR-129): invited until
// they accept, into the budget they choose; until then not in its expenses.

func groupInvites(t *testing.T, b *browser) []api.GroupInvite {
	t.Helper()
	rec := b.do(http.MethodGet, "/api/group-invites", nil)
	wantStatus(t, rec, http.StatusOK)
	var out []api.GroupInvite
	decode(t, rec, &out)
	return out
}

func TestGroupInvites(t *testing.T) {
	hs := newHarness(t)
	hs.addUser("ming", "ming-password")
	admin := hs.browser().mustLogin(adminName, adminPassword)
	ming := hs.browser().mustLogin("ming", "ming-password")
	me, _ := admin.me()
	mingUser, _ := ming.me()
	f := newLedgerFixture(t, admin)
	createBudget(t, ming, "明的帳", true)
	trips := createBudget(t, ming, "旅行", true)
	if code, probs := saveSplitting(admin, api.SplittingBatch{Requests: []api.FriendRequestInput{{Id: uuid.New(), Username: "ming"}}}); code != http.StatusOK {
		t.Fatalf("request = %d %+v", code, probs)
	}
	if code, probs := saveSplitting(ming, api.SplittingBatch{AcceptRequests: []uuid.UUID{me.Id}}); code != http.StatusOK {
		t.Fatalf("accept friend = %d %+v", code, probs)
	}

	// A trip with ming (registered: invited) and 小華 (a placeholder: a member).
	trip, hua, beach := uuid.New(), uuid.New(), uuid.New()
	if code, probs := saveSplitting(admin, api.SplittingBatch{
		Friends: []api.FriendUpsert{{Id: hua, DisplayName: "小華"}},
		Groups: []api.GroupUpsert{
			{Id: trip, Name: "花蓮", Members: []uuid.UUID{mingUser.Id, hua}},
			{Id: beach, Name: "墾丁", Members: []uuid.UUID{mingUser.Id}},
		},
	}); code != http.StatusOK {
		t.Fatalf("groups = %d %+v", code, probs)
	}
	pending := map[uuid.UUID]bool{}
	for _, m := range groupNamed(t, admin, trip).Members {
		pending[m.UserId] = m.Pending
	}
	if !pending[mingUser.Id] || pending[hua] || pending[me.Id] {
		t.Fatalf("pending = %+v", pending)
	}
	invites := groupInvites(t, ming)
	if len(invites) != 2 || invites[0].InvitedBy != me.DisplayName {
		t.Fatalf("ming's invites = %+v", invites)
	}
	rec := ming.do(http.MethodGet, "/api/groups", nil)
	var mine []api.Group
	decode(t, rec, &mine)
	if len(mine) != 0 {
		t.Fatalf("ming sees groups before accepting: %+v", mine)
	}

	// Until ming accepts, no expense of the trip includes them.
	group := api.Group{Id: trip}
	early := api.SharedExpenseInput{
		Id: uuid.New(), Kind: api.SharedKindExpense, Date: day(5), Description: "民宿", Total: 900,
		SplitMethod: api.Equal, Payers: []api.SharedPayer{{UserId: me.Id, Amount: 900}},
		Shares:    []api.SharedShareInput{{UserId: me.Id}, {UserId: hua}, {UserId: mingUser.Id}},
		AccountId: &f.bank.Id, CategoryId: &f.food.Id,
	}
	if code, _ := saveGroup(admin, group, []api.SharedExpenseInput{early}); code != http.StatusUnprocessableEntity {
		t.Fatalf("an expense with an invited member = %d", code)
	}

	// Ming accepts the trip into 旅行 and declines 墾丁.
	if code, probs := saveSplitting(ming, api.SplittingBatch{
		AcceptRequests: []uuid.UUID{trip}, DeclineRequests: []uuid.UUID{beach},
		Budgets: []api.PartyBudget{{PartyId: trip, BudgetId: &trips.Id}},
	}); code != http.StatusOK {
		t.Fatalf("answer = %d %+v", code, probs)
	}
	if len(groupInvites(t, ming)) != 0 {
		t.Fatal("answered invites are still open")
	}
	g := groupNamed(t, ming, trip)
	if g.BudgetId == nil || *g.BudgetId != trips.Id {
		t.Fatalf("ming's trip = %+v", g)
	}
	if members := groupNamed(t, admin, beach).Members; len(members) != 1 {
		t.Fatalf("墾丁 after declining = %+v", members)
	}

	// Now the expense includes ming, written into their 旅行 budget.
	if code, probs := saveGroup(admin, group, []api.SharedExpenseInput{early}); code != http.StatusOK {
		t.Fatalf("expense = %d %+v", code, probs)
	}
	g = groupNamed(t, ming, trip)
	if g.AccountId == nil || g.Balance != -300 {
		t.Fatalf("ming's group account = %+v", g)
	}
	tx := sharedTransaction(t, ming, trips, accountByID(t, ming, trips, *g.AccountId), early.Id)
	if tx == nil || !tx.NeedsReview || tx.Entries[0].Amount != -300 {
		t.Fatalf("ming's transaction = %+v", tx)
	}
}
