package server

import (
	"net/http"
	"testing"

	"github.com/google/uuid"

	"factual/apps/api/internal/api"
)

// Every participant's transaction (M15, ADR-035, ADR-038, ADR-039): saving
// a shared expense writes one into the budget of each registered
// participant, marked for review, keeping what they changed.

// sharedTransaction is the participant's transaction of an expense, found
// through the account it is on.
func sharedTransaction(t *testing.T, b *browser, budget api.Budget, account api.Account, expense uuid.UUID) *api.Transaction {
	t.Helper()
	for _, tx := range register(t, b, budget, account) {
		if tx.SharedExpenseId != nil && *tx.SharedExpenseId == expense {
			return &tx
		}
	}
	return nil
}

func accountByID(t *testing.T, b *browser, budget api.Budget, id uuid.UUID) api.Account {
	t.Helper()
	for _, a := range listAccounts(t, b, budget) {
		if a.Id == id {
			return a
		}
	}
	t.Fatalf("account %s not listed", id)
	return api.Account{}
}

func categoryPath(t *testing.T, b *browser, budget api.Budget, id uuid.UUID) string {
	t.Helper()
	cats := listCategories(t, b, budget)
	byID := map[uuid.UUID]api.Category{}
	for _, c := range cats {
		byID[c.Id] = c
	}
	c, ok := byID[id]
	if !ok {
		return ""
	}
	if c.ParentId != nil {
		return byID[*c.ParentId].Name + "/" + c.Name
	}
	return c.Name
}

func TestParticipantsTransactions(t *testing.T) {
	hs := newHarness(t)
	hs.addUser("ming", "ming-password")
	admin := hs.browser().mustLogin(adminName, adminPassword)
	ming := hs.browser().mustLogin("ming", "ming-password")
	me, _ := admin.me()
	mingUser, _ := ming.me()
	f := newLedgerFixture(t, admin)
	mb := createBudget(t, ming, "明的帳", true) // 飲食 is one of its starter categories
	mingBank := createAccount(t, ming, mb, accountInput("郵局", api.NewAccountKindBank, true, 20000))

	// Ming and I become friends by request.
	if code, probs := saveSplitting(admin, api.SplittingBatch{Requests: []api.FriendRequestInput{{Id: uuid.New(), Username: "ming"}}}); code != http.StatusOK {
		t.Fatalf("request = %d %+v", code, probs)
	}
	if code, probs := saveSplitting(ming, api.SplittingBatch{AcceptRequests: []uuid.UUID{me.Id}}); code != http.StatusOK {
		t.Fatalf("accept = %d %+v", code, probs)
	}
	friend := listFriends(t, admin)[mingUser.Id]
	mine := listFriends(t, ming)[me.Id]
	if mine.AccountId == nil {
		t.Fatalf("ming has no account for me: %+v", mine)
	}
	theirAccount := accountByID(t, ming, mb, *mine.AccountId)

	// I pay 2,400 for dinner (飲食), split equally: ming's budget gets their
	// share, in their 飲食 (the same path), marked for review.
	dinner := api.SharedExpenseInput{
		Id: uuid.New(), Kind: api.SharedKindExpense, Date: day(5), Description: "晚餐", Payee: ptr("鼎泰豐"), Total: 2400,
		SplitMethod: api.Equal, Payers: []api.SharedPayer{{UserId: me.Id, Amount: 2400}},
		Shares:    []api.SharedShareInput{{UserId: me.Id}, {UserId: mingUser.Id}},
		AccountId: &f.bank.Id, CategoryId: &f.food.Id,
	}
	// Ming paid a 600 taxi for both, which I file under 車貸本金 (a path
	// ming does not have).
	taxi := api.SharedExpenseInput{
		Id: uuid.New(), Kind: api.SharedKindExpense, Date: day(6), Description: "計程車", Total: 600,
		SplitMethod: api.Equal, Payers: []api.SharedPayer{{UserId: mingUser.Id, Amount: 600}},
		Shares:     []api.SharedShareInput{{UserId: me.Id}, {UserId: mingUser.Id}},
		CategoryId: &f.principal.Id,
	}
	if code, probs := saveShared(admin, friend, []api.SharedExpenseInput{dinner, taxi}); code != http.StatusOK {
		t.Fatalf("save = %d %+v", code, probs)
	}
	d := sharedTransaction(t, ming, mb, theirAccount, dinner.Id)
	// The expense's payee is every participant's transaction's (ADR-162).
	if d == nil || d.PayeeName == nil || *d.PayeeName != "鼎泰豐" {
		t.Fatalf("ming's dinner payee = %+v", d)
	}
	if d == nil || !d.NeedsReview || d.Note != "晚餐" || len(d.Entries) != 1 || d.Entries[0].Amount != -1200 ||
		d.Entries[0].CategoryId == nil || categoryPath(t, ming, mb, *d.Entries[0].CategoryId) != "飲食" {
		t.Fatalf("ming's dinner = %+v", d)
	}
	// The taxi: their share in 待分類, and what they paid from the suspense
	// account (they did not record it, ADR-038).
	x := sharedTransaction(t, ming, mb, theirAccount, taxi.Id)
	if x == nil || len(x.Entries) != 3 {
		t.Fatalf("ming's taxi = %+v", x)
	}
	var suspense uuid.UUID
	for _, e := range x.Entries {
		switch {
		case e.CategoryId != nil:
			if categoryPath(t, ming, mb, *e.CategoryId) != "待分類" || e.Amount != -300 {
				t.Fatalf("share = %+v", e)
			}
		case e.AccountId != theirAccount.Id:
			suspense = e.AccountId
			if e.Amount != -600 || accountByID(t, ming, mb, e.AccountId).Kind != api.AccountKindSuspense {
				t.Fatalf("payment = %+v", e)
			}
		}
	}
	// Their budget page points at both (ADR-221): one in 待分類, two to review.
	if sum := summary(t, ming, mb); sum.Uncategorized != 1 || sum.Review != 2 {
		t.Fatalf("ming's summary = %+v", sum)
	}
	// Their friend account is what they owe me, with no opening balance.
	if got := balanceOf(t, ming, mb, theirAccount.Id); got != -1200+300 {
		t.Fatalf("ming's friend account = %d, want -900", got)
	}
	// My side is not for review.
	friend = listFriends(t, admin)[mingUser.Id]
	if mineTx := sharedTransaction(t, admin, f.budget, accountByID(t, admin, f.budget, *friend.AccountId), dinner.Id); mineTx == nil || mineTx.NeedsReview {
		t.Fatalf("my dinner = %+v", mineTx)
	}

	// Ming says the taxi was paid from their bank and files it under 交通,
	// with a note; the date or the amounts cannot change here.
	cats := listCategories(t, ming, mb)
	var transport uuid.UUID
	for _, c := range cats {
		if c.Name == "交通" {
			transport = c.Id
		}
	}
	edit := api.TransactionInput{Id: x.Id, Date: x.Date, Payee: "大都會車隊", Note: "回家", Entries: []api.EntryInput{}}
	for _, e := range x.Entries {
		in := api.EntryInput{AccountId: e.AccountId, CategoryId: e.CategoryId, Amount: e.Amount, Cleared: e.Cleared}
		if e.AccountId == suspense {
			in.AccountId = mingBank.Id
		}
		if e.CategoryId != nil {
			in.CategoryId = &transport
		}
		edit.Entries = append(edit.Entries, in)
	}
	// Without the account that paid it goes on waiting, whether it is
	// confirmed or saved with another category (ADR-239).
	review := func(ids ...uuid.UUID) int32 {
		t.Helper()
		rec := ming.do(http.MethodPost, budgetPath(mb, "/transactions/reviewed"), api.TransactionIds{Ids: ids})
		wantStatus(t, rec, http.StatusOK)
		var out api.Reviewed
		decode(t, rec, &out)
		return out.Reviewed
	}
	waits := func() bool {
		t.Helper()
		return sharedTransaction(t, ming, mb, theirAccount, taxi.Id).NeedsReview
	}
	if n := review(x.Id); n != 0 || !waits() {
		t.Fatalf("confirmed %d without the account that paid", n)
	}
	unnamed := edit
	unnamed.Entries = append([]api.EntryInput{}, edit.Entries...)
	for i, e := range unnamed.Entries {
		if e.AccountId == mingBank.Id {
			unnamed.Entries[i].AccountId = suspense
		}
	}
	wantStatus(t, save(ming, mb, []api.TransactionInput{unnamed}), http.StatusOK)
	if !waits() {
		t.Fatal("a category confirmed a payment without its account")
	}
	wantStatus(t, save(ming, mb, []api.TransactionInput{edit}), http.StatusOK)
	if waits() {
		t.Fatal("naming the account did not confirm it")
	}
	if n := review(d.Id); n != 1 {
		t.Fatalf("confirmed %d of the dinner", n)
	}
	moved := edit
	moved.Entries = append([]api.EntryInput{}, edit.Entries...)
	moved.Entries[0].Amount--
	if p := wantProblems(t, save(ming, mb, []api.TransactionInput{moved})); p[x.Id].Code != "shared_transaction" {
		t.Fatalf("changing an amount = %+v", p)
	}

	// I change the taxi: ming's account, category and note stay theirs.
	taxi.Total, taxi.Payers[0].Amount = 800, 800
	if code, probs := saveShared(admin, friend, []api.SharedExpenseInput{taxi}); code != http.StatusOK {
		t.Fatalf("taxi again = %d %+v", code, probs)
	}
	x = sharedTransaction(t, ming, mb, theirAccount, taxi.Id)
	if x == nil || x.Note != "回家" || !x.NeedsReview || x.PayeeName == nil || *x.PayeeName != "大都會車隊" {
		t.Fatalf("ming's taxi again = %+v", x)
	}
	// A settlement's payee is the other one's name, on both sides.
	back := api.SharedExpenseInput{
		Id: uuid.New(), Kind: api.SharedKindSettlement, Date: day(8), Description: "還款", Payee: ptr("忽略"), Total: 300,
		SplitMethod: api.Exact, Payers: []api.SharedPayer{{UserId: mingUser.Id, Amount: 300}},
		Shares: []api.SharedShareInput{}, AccountId: &f.bank.Id,
	}
	if code, probs := saveShared(admin, friend, []api.SharedExpenseInput{back}); code != http.StatusOK {
		t.Fatalf("settlement = %d %+v", code, probs)
	}
	if s := sharedTransaction(t, ming, mb, theirAccount, back.Id); s == nil || s.PayeeName == nil || *s.PayeeName != me.DisplayName {
		t.Fatalf("ming's settlement = %+v", s)
	}
	if s := sharedTransaction(t, admin, f.budget, accountByID(t, admin, f.budget, *friend.AccountId), back.Id); s == nil ||
		s.PayeeName == nil || *s.PayeeName != mingUser.DisplayName {
		t.Fatalf("my settlement = %+v", s)
	}
	// The other one's name on a settlement is guessed a person (ADR-228);
	// anyone else a business (ADR-229).
	if p := payees(t, admin, f.budget)[mingUser.DisplayName]; p.KindGuess != api.PayeeKindPerson || p.Kind != nil {
		t.Fatalf("the settlement's payee = %+v", p)
	}
	if p := payees(t, ming, mb)["大都會車隊"]; p.KindGuess != api.PayeeKindBusiness {
		t.Fatalf("a shop = %+v", p)
	}
	for _, e := range x.Entries {
		if e.CategoryId != nil && (*e.CategoryId != transport || e.Amount != -400) {
			t.Fatalf("share again = %+v", e)
		}
		if e.CategoryId == nil && e.AccountId != theirAccount.Id && (e.AccountId != mingBank.Id || e.Amount != -800) {
			t.Fatalf("payment again = %+v", e)
		}
	}

	// Their 交通 for my 車貸本金 is remembered: the next one goes there.
	bus := api.SharedExpenseInput{
		Id: uuid.New(), Kind: api.SharedKindExpense, Date: day(7), Payee: ptr("台北客運"), Total: 100, // a payee and no description
		SplitMethod: api.Equal, Payers: []api.SharedPayer{{UserId: me.Id, Amount: 100}},
		Shares:    []api.SharedShareInput{{UserId: me.Id}, {UserId: mingUser.Id}},
		AccountId: &f.bank.Id, CategoryId: &f.principal.Id,
	}
	if code, probs := saveShared(admin, friend, []api.SharedExpenseInput{bus}); code != http.StatusOK {
		t.Fatalf("bus = %d %+v", code, probs)
	}
	if b := sharedTransaction(t, ming, mb, theirAccount, bus.Id); b == nil || *b.Entries[0].CategoryId != transport {
		t.Fatalf("ming's bus = %+v", b)
	}

	// Deleting an expense takes every participant's transaction with it.
	if code, probs := saveShared(admin, friend, nil, dinner.Id); code != http.StatusOK {
		t.Fatalf("delete = %d %+v", code, probs)
	}
	if d := sharedTransaction(t, ming, mb, theirAccount, dinner.Id); d != nil {
		t.Fatalf("ming's dinner after deleting = %+v", d)
	}
	// The taxi and the bus, and the 300 ming paid me back.
	if got := balanceOf(t, ming, mb, theirAccount.Id); got != 400-50+300 {
		t.Fatalf("ming's friend account = %d, want 650", got)
	}
	if got := summary(t, ming, mb); got.Pool+got.EnvelopeBalance != got.OnBudgetBalance {
		t.Fatalf("ming's budget does not balance: %+v", got)
	}
}
