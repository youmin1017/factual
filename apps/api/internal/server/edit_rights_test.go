package server

import (
	"net/http"
	"testing"

	"github.com/google/uuid"

	"factual/apps/api/internal/api"
)

// Who may change a shared expense (ADR-128): its recorder; a friend the
// recorder allows; in a group, as the admin's rule says.

func expenseOf(t *testing.T, list []api.SharedExpense, id uuid.UUID) api.SharedExpense {
	t.Helper()
	for _, x := range list {
		if x.Id == id {
			return x
		}
	}
	t.Fatalf("expense %s not listed", id)
	return api.SharedExpense{}
}

func TestEditRights(t *testing.T) {
	hs := newHarness(t)
	hs.addUser("ming", "ming-password")
	admin := hs.browser().mustLogin(adminName, adminPassword)
	ming := hs.browser().mustLogin("ming", "ming-password")
	me, _ := admin.me()
	mingUser, _ := ming.me()
	f := newLedgerFixture(t, admin)
	mb := createBudget(t, ming, "明的帳", true)
	mingBank := createAccount(t, ming, mb, accountInput("郵局", api.NewAccountKindBank, true, 20000))
	var mingFood uuid.UUID
	for _, c := range listCategories(t, ming, mb) {
		if c.Name == "外食" {
			mingFood = c.Id
		}
	}
	saveSplitting(admin, api.SplittingBatch{Requests: []api.FriendRequestInput{{Id: uuid.New(), Username: "ming"}}})
	if code, probs := saveSplitting(ming, api.SplittingBatch{AcceptRequests: []uuid.UUID{me.Id}}); code != http.StatusOK {
		t.Fatalf("accept = %d %+v", code, probs)
	}

	// I record a dinner; ming may not change it.
	dinner := api.SharedExpenseInput{
		Id: uuid.New(), Kind: api.SharedKindExpense, Date: day(5), Description: "晚餐", Total: 2400,
		SplitMethod: api.Equal, Payers: []api.SharedPayer{{UserId: me.Id, Amount: 2400}},
		Shares:    []api.SharedShareInput{{UserId: me.Id}, {UserId: mingUser.Id}},
		AccountId: &f.bank.Id, CategoryId: &f.food.Id,
	}
	if code, probs := saveShared(admin, listFriends(t, admin)[mingUser.Id], []api.SharedExpenseInput{dinner}); code != http.StatusOK {
		t.Fatalf("dinner = %d %+v", code, probs)
	}
	mine := listFriends(t, ming)[me.Id]
	if x := expenseOf(t, friendExpenses(t, ming, mine).Expenses, dinner.Id); x.Editable {
		t.Fatal("ming may change my dinner")
	}
	byMing := dinner
	byMing.Total, byMing.Payers = 3000, []api.SharedPayer{{UserId: me.Id, Amount: 3000}}
	byMing.AccountId, byMing.CategoryId = nil, &mingFood
	if _, probs := saveShared(ming, mine, []api.SharedExpenseInput{byMing}); probs[dinner.Id].Code != "not_allowed" {
		t.Fatalf("ming changing my dinner = %+v", probs)
	}

	// I let ming change what I record (a placeholder could not be let).
	hua := uuid.New()
	_, probs := saveSplitting(admin, api.SplittingBatch{
		Friends:   []api.FriendUpsert{{Id: hua, DisplayName: "小華"}},
		EditRules: []api.EditRule{{PartyId: hua, Allow: ptr(true)}},
	})
	if probs[hua].Code != "placeholder_edits" {
		t.Fatalf("placeholder = %+v", probs)
	}
	if code, probs := saveSplitting(admin, api.SplittingBatch{EditRules: []api.EditRule{{PartyId: mingUser.Id, Allow: ptr(true)}}}); code != http.StatusOK {
		t.Fatalf("allow = %d %+v", code, probs)
	}
	if f := listFriends(t, admin)[mingUser.Id]; !f.IAllow || f.AllowsMe {
		t.Fatalf("my side = %+v", f)
	}
	mine = listFriends(t, ming)[me.Id]
	if !mine.AllowsMe || !expenseOf(t, friendExpenses(t, ming, mine).Expenses, dinner.Id).Editable {
		t.Fatalf("ming's side = %+v", mine)
	}
	if code, probs := saveShared(ming, mine, []api.SharedExpenseInput{byMing}); code != http.StatusOK {
		t.Fatalf("ming changing my dinner = %d %+v", code, probs)
	}
	// It says who changed it; my transaction follows, for my review, in my category.
	friend := listFriends(t, admin)[mingUser.Id]
	x := expenseOf(t, friendExpenses(t, admin, friend).Expenses, dinner.Id)
	if x.Total != 3000 || x.RecordedBy != me.Id || x.UpdatedBy == nil || *x.UpdatedBy != mingUser.Id {
		t.Fatalf("dinner after ming = %+v", x)
	}
	tx := sharedTransaction(t, admin, f.budget, accountByID(t, admin, f.budget, *friend.AccountId), dinner.Id)
	if tx == nil || !tx.NeedsReview {
		t.Fatalf("my dinner after ming = %+v", tx)
	}
	for _, e := range tx.Entries {
		if e.CategoryId != nil && (*e.CategoryId != f.food.Id || e.Amount != -1500) {
			t.Fatalf("my share = %+v", e)
		}
	}
	_ = mingBank

	// A group: ming joins; the rule starts at "the recorder".
	trip := uuid.New()
	if code, probs := saveSplitting(admin, api.SplittingBatch{Groups: []api.GroupUpsert{{Id: trip, Name: "花蓮", Members: []uuid.UUID{mingUser.Id}}}}); code != http.StatusOK {
		t.Fatalf("group = %d %+v", code, probs)
	}
	saveSplitting(ming, api.SplittingBatch{AcceptRequests: []uuid.UUID{trip}})
	if g := groupNamed(t, admin, trip); g.EditPolicy != api.Recorder {
		t.Fatalf("policy = %q", g.EditPolicy)
	}
	group := api.Group{Id: trip}
	hotel := api.SharedExpenseInput{
		Id: uuid.New(), Kind: api.SharedKindExpense, Date: day(6), Description: "民宿", Total: 1000,
		SplitMethod: api.Equal, Payers: []api.SharedPayer{{UserId: mingUser.Id, Amount: 1000}},
		Shares:    []api.SharedShareInput{{UserId: me.Id}, {UserId: mingUser.Id}},
		AccountId: &mingBank.Id, CategoryId: &mingFood,
	}
	if code, probs := saveGroup(ming, group, []api.SharedExpenseInput{hotel}); code != http.StatusOK {
		t.Fatalf("ming's hotel = %d %+v", code, probs)
	}
	asAdmin := hotel
	asAdmin.AccountId, asAdmin.CategoryId = nil, &f.food.Id
	if _, probs := saveGroup(admin, group, []api.SharedExpenseInput{asAdmin}); probs[hotel.Id].Code != "not_allowed" {
		t.Fatalf("admin under recorder = %+v", probs)
	}
	// Only the admin sets the rule; with recorder_admin the admin may.
	if _, probs := saveSplitting(ming, api.SplittingBatch{EditRules: []api.EditRule{{PartyId: trip, Policy: ptr(api.Members)}}}); probs[trip].Code != "forbidden" {
		t.Fatalf("ming setting the rule = %+v", probs)
	}
	if code, probs := saveSplitting(admin, api.SplittingBatch{EditRules: []api.EditRule{{PartyId: trip, Policy: ptr(api.RecorderAdmin)}}}); code != http.StatusOK {
		t.Fatalf("rule = %d %+v", code, probs)
	}
	if code, probs := saveGroup(admin, group, []api.SharedExpenseInput{asAdmin}); code != http.StatusOK {
		t.Fatalf("admin under recorder_admin = %d %+v", code, probs)
	}
	// Ming still may not change mine there; with members, anyone may delete.
	lunch := api.SharedExpenseInput{
		Id: uuid.New(), Kind: api.SharedKindExpense, Date: day(7), Description: "午餐", Total: 400,
		SplitMethod: api.Equal, Payers: []api.SharedPayer{{UserId: me.Id, Amount: 400}},
		Shares:    []api.SharedShareInput{{UserId: me.Id}, {UserId: mingUser.Id}},
		AccountId: &f.bank.Id, CategoryId: &f.food.Id,
	}
	if code, probs := saveGroup(admin, group, []api.SharedExpenseInput{lunch}); code != http.StatusOK {
		t.Fatalf("lunch = %d %+v", code, probs)
	}
	if _, probs := saveGroup(ming, group, nil, lunch.Id); probs[lunch.Id].Code != "not_allowed" {
		t.Fatalf("ming deleting my lunch = %+v", probs)
	}
	saveSplitting(admin, api.SplittingBatch{EditRules: []api.EditRule{{PartyId: trip, Policy: ptr(api.Members)}}})
	if code, probs := saveGroup(ming, group, nil, lunch.Id); code != http.StatusOK {
		t.Fatalf("ming deleting under members = %d %+v", code, probs)
	}
}
