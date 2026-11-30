package server

import (
	"net/http"
	"testing"

	"github.com/google/uuid"

	"factual/apps/api/internal/api"
)

// Friend requests between registered users (ADR-132, ADR-139).

func friendRequests(t *testing.T, b *browser) []api.FriendRequest {
	t.Helper()
	rec := b.do(http.MethodGet, "/api/friend-requests", nil)
	wantStatus(t, rec, http.StatusOK)
	var out []api.FriendRequest
	decode(t, rec, &out)
	return out
}

func TestFriendRequests(t *testing.T) {
	hs := newHarness(t)
	hs.addUser("ming", "ming-password")
	hs.addUser("hua", "hua-password")
	admin := hs.browser().mustLogin(adminName, adminPassword)
	ming := hs.browser().mustLogin("ming", "ming-password")
	hua := hs.browser().mustLogin("hua", "hua-password")
	me, _ := admin.me()
	mingUser, _ := ming.me()
	huaUser, _ := hua.me()
	newLedgerFixture(t, admin)
	budget := createBudget(t, ming, "明的帳", true)

	// Asking goes by exact username (letter case aside); unknown names,
	// one's own and someone asked twice are refused.
	line, nobody, self, twice := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	_, probs := saveSplitting(admin, api.SplittingBatch{Requests: []api.FriendRequestInput{
		{Id: nobody, Username: "nobody"}, {Id: self, Username: adminName},
		{Id: line, Username: "@Ming"}, {Id: twice, Username: "ming"},
	}})
	if probs[nobody].Code != "user_not_found" || probs[self].Code != "own_username" || probs[twice].Code != "duplicate_request" {
		t.Fatalf("problems = %+v", probs)
	}
	if code, probs := saveSplitting(admin, api.SplittingBatch{
		Requests: []api.FriendRequestInput{{Id: line, Username: "@Ming"}, {Id: uuid.New(), Username: "hua"}},
	}); code != http.StatusOK {
		t.Fatalf("request = %d %+v", code, probs)
	}
	sent := friendRequests(t, admin)
	if len(sent) != 2 || sent[0].Incoming || sent[1].Incoming {
		t.Fatalf("sent = %+v", sent)
	}
	got := friendRequests(t, ming)
	if len(got) != 1 || !got[0].Incoming || got[0].UserId != me.Id || got[0].Username != adminName {
		t.Fatalf("ming's requests = %+v", got)
	}
	// Not friends yet; asking again is refused.
	if _, ok := listFriends(t, admin)[mingUser.Id]; ok {
		t.Fatal("a request made a friend")
	}
	again := uuid.New()
	_, probs = saveSplitting(admin, api.SplittingBatch{Requests: []api.FriendRequestInput{{Id: again, Username: "ming"}}})
	if probs[again].Code != "already_requested" {
		t.Fatalf("again = %+v", probs)
	}

	// Ming accepts: friends both ways, with a friend account in ming's budget.
	_, probs = saveSplitting(ming, api.SplittingBatch{AcceptRequests: []uuid.UUID{uuid.New()}})
	if len(probs) != 1 {
		t.Fatalf("accepting no request = %+v", probs)
	}
	if code, probs := saveSplitting(ming, api.SplittingBatch{AcceptRequests: []uuid.UUID{me.Id}}); code != http.StatusOK {
		t.Fatalf("accept = %d %+v", code, probs)
	}
	f, ok := listFriends(t, ming)[me.Id]
	if !ok || f.Placeholder || f.AccountId == nil || *f.BudgetId != budget.Id {
		t.Fatalf("ming's friend = %+v", f)
	}
	if _, ok := listFriends(t, admin)[mingUser.Id]; !ok {
		t.Fatal("the requester does not have the friend")
	}
	friends := uuid.New()
	_, probs = saveSplitting(admin, api.SplittingBatch{Requests: []api.FriendRequestInput{{Id: friends, Username: "ming"}}})
	if probs[friends].Code != "already_friends" {
		t.Fatalf("friends = %+v", probs)
	}

	// Hua declines; asking back instead would have accepted.
	if code, probs := saveSplitting(hua, api.SplittingBatch{DeclineRequests: []uuid.UUID{me.Id}}); code != http.StatusOK {
		t.Fatalf("decline = %d %+v", code, probs)
	}
	if len(friendRequests(t, admin)) != 0 || len(friendRequests(t, hua)) != 0 {
		t.Fatal("a declined request is still open")
	}
	if code, probs := saveSplitting(hua, api.SplittingBatch{Requests: []api.FriendRequestInput{{Id: uuid.New(), Username: adminName}}}); code != http.StatusOK {
		t.Fatalf("hua asks = %d %+v", code, probs)
	}
	if code, probs := saveSplitting(admin, api.SplittingBatch{Requests: []api.FriendRequestInput{{Id: uuid.New(), Username: "hua"}}}); code != http.StatusOK {
		t.Fatalf("asking back = %d %+v", code, probs)
	}
	if _, ok := listFriends(t, admin)[huaUser.Id]; !ok {
		t.Fatal("asking back did not accept")
	}
}
