package server

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"factual/apps/api/internal/api"
)

// Notifications (M15): someone with the app open hears, as server-sent
// events, what others did that concerns them.

// listen opens the user's event stream on a real server and returns the
// events as they come.
func listen(t *testing.T, srv *httptest.Server, b *browser) <-chan api.SplittingEvent {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/api/events", nil)
	if err != nil {
		t.Fatal(err)
	}
	for name, value := range b.cookies {
		req.AddCookie(&http.Cookie{Name: name, Value: value})
	}
	res, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != http.StatusOK || res.Header.Get("Content-Type") != "text/event-stream" {
		t.Fatalf("stream = %d %s", res.StatusCode, res.Header.Get("Content-Type"))
	}
	out := make(chan api.SplittingEvent, 16)
	ready := make(chan struct{})
	go func() {
		defer func() { _ = res.Body.Close() }()
		lines := bufio.NewScanner(res.Body)
		for lines.Scan() {
			line := lines.Text()
			if strings.HasPrefix(line, ": connected") {
				close(ready)
			}
			if data, ok := strings.CutPrefix(line, "data: "); ok {
				var e api.SplittingEvent
				if json.Unmarshal([]byte(data), &e) == nil {
					out <- e
				}
			}
		}
	}()
	select {
	case <-ready:
	case <-time.After(5 * time.Second):
		t.Fatal("the stream did not open")
	}
	return out
}

func next(t *testing.T, events <-chan api.SplittingEvent) api.SplittingEvent {
	t.Helper()
	select {
	case e := <-events:
		return e
	case <-time.After(5 * time.Second):
		t.Fatal("no event came")
	}
	return api.SplittingEvent{}
}

func TestEventsReachThoseConcerned(t *testing.T) {
	hs := newHarness(t)
	srv := httptest.NewServer(hs.h)
	// Registered first, so it runs after the streams' cancels (cleanups run
	// last first): Close waits for open requests.
	t.Cleanup(srv.Close)
	hs.addUser("ming", "ming-password")
	admin := hs.browser().mustLogin(adminName, adminPassword)
	ming := hs.browser().mustLogin("ming", "ming-password")
	me, _ := admin.me()
	mingUser, _ := ming.me()
	f := newLedgerFixture(t, admin)
	createBudget(t, ming, "明的帳", true)
	wantStatus(t, hs.browser().do(http.MethodGet, "/api/events", nil), http.StatusUnauthorized)

	mingHears := listen(t, srv, ming)
	adminHears := listen(t, srv, admin)

	// A friend request reaches ming; accepting it reaches me.
	saveSplitting(admin, api.SplittingBatch{Requests: []api.FriendRequestInput{{Id: uuid.New(), Username: "ming"}}})
	if e := next(t, mingHears); e.Kind != api.SplittingEventKindFriendRequest || !strings.Contains(e.Text, me.DisplayName) {
		t.Fatalf("ming heard %+v", e)
	}
	saveSplitting(ming, api.SplittingBatch{AcceptRequests: []uuid.UUID{me.Id}})
	if e := next(t, adminHears); e.Kind != api.SplittingEventKindFriendAccepted {
		t.Fatalf("I heard %+v", e)
	}

	// A dinner I record reaches ming, saying what it is.
	dinner := api.SharedExpenseInput{
		Id: uuid.New(), Kind: api.SharedKindExpense, Date: day(5), Description: "晚餐", Total: 2400,
		SplitMethod: api.Equal, Payers: []api.SharedPayer{{UserId: me.Id, Amount: 2400}},
		Shares:    []api.SharedShareInput{{UserId: me.Id}, {UserId: mingUser.Id}},
		AccountId: &f.bank.Id, CategoryId: &f.food.Id,
	}
	if code, probs := saveShared(admin, listFriends(t, admin)[mingUser.Id], []api.SharedExpenseInput{dinner}); code != http.StatusOK {
		t.Fatalf("dinner = %d %+v", code, probs)
	}
	if e := next(t, mingHears); e.Kind != api.SplittingEventKindExpenses || !strings.Contains(e.Text, "晚餐") {
		t.Fatalf("ming heard %+v", e)
	}
	// And a group invite.
	trip := uuid.New()
	saveSplitting(admin, api.SplittingBatch{Groups: []api.GroupUpsert{{Id: trip, Name: "花蓮", Members: []uuid.UUID{mingUser.Id}}}})
	if e := next(t, mingHears); e.Kind != api.SplittingEventKindGroupInvite || !strings.Contains(e.Text, "花蓮") {
		t.Fatalf("ming heard %+v", e)
	}
	// They are kept to read again, newest first, until marked read.
	var list api.Notifications
	rec := ming.do(http.MethodGet, "/api/notifications", nil)
	wantStatus(t, rec, http.StatusOK)
	decode(t, rec, &list)
	if list.Unread != 3 || len(list.Items) != 3 || list.Items[0].Kind != api.NotificationKindGroupInvite || list.Items[0].Read {
		t.Fatalf("ming's notifications = %+v", list)
	}
	wantStatus(t, ming.do(http.MethodPost, "/api/notifications/read", nil), http.StatusNoContent)
	rec = ming.do(http.MethodGet, "/api/notifications", nil)
	decode(t, rec, &list)
	if list.Unread != 0 || !list.Items[2].Read {
		t.Fatalf("after reading = %+v", list)
	}
	// I hear nothing of my own.
	select {
	case e := <-adminHears:
		t.Fatalf("I heard my own %+v", e)
	case <-time.After(200 * time.Millisecond):
	}
}
