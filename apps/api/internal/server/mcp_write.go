package server

// The connector's writing tools (ADR-185), listed only for a token that may
// write. Each builds the request a page would send and sends it through the
// REST API in-process (mcpCaller.call): the register's batch for
// transactions, the month's allocations, a friend's or group's expense
// batch. The API checks it as it checks the pages' saves; a tool only turns
// names into ids, and a refusal comes back as the tool's error.

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"factual/apps/api/internal/api"
	"factual/apps/api/internal/domain/ledger"
)

// splitIn is a line of the register's split window: in a category, or a
// transfer of that part to another account (ADR-249).
type splitIn struct {
	Category   string `json:"category,omitempty" jsonschema:"the category's path (飲食/外食) or name; left out for a transfer between two on-budget accounts, e.g. a card's payment"`
	TransferTo string `json:"transferTo,omitempty" jsonschema:"when this part went to another account: its id or name, e.g. the credit card this part paid"`
	Amount     int64  `json:"amount" jsonschema:"this part, in minor units, signed as the transaction's amount is (its account's side)"`
	Memo       string `json:"memo,omitempty" jsonschema:"a note for this part"`
}

type newTransactionIn struct {
	Account    string    `json:"account" jsonschema:"the account's id or name (list_accounts)"`
	Date       string    `json:"date,omitempty" jsonschema:"YYYY-MM-DD; today when left out"`
	Amount     int64     `json:"amount" jsonschema:"the change in the account's balance in minor units: negative for spending or money going out, positive for income or money coming in"`
	Payee      string    `json:"payee,omitempty" jsonschema:"whom the money went to or came from (made if new); left out for a transfer"`
	Category   string    `json:"category,omitempty" jsonschema:"the category's path (飲食/外食) or name: an expense category for spending, an income category for income (it goes to the pool). Required on an on-budget account, except for a transfer between two on-budget accounts"`
	Note       string    `json:"note,omitempty"`
	TransferTo string    `json:"transferTo,omitempty" jsonschema:"for a transfer: the other account's id or name, which gets the opposite amount (to several accounts at once, give splits instead)"`
	Cleared    bool      `json:"cleared,omitempty" jsonschema:"already on the bank or card statement"`
	Splits     []splitIn `json:"splits,omitempty" jsonschema:"instead of category and transferTo: the amount divided over several categories, transfers to other accounts (the credit cards one payment paid) or both, the parts summing to amount"`
	// ADR-209, ADR-217.
	InvoiceNumbers []string `json:"invoiceNumbers,omitempty" jsonschema:"the numbers of the e-invoices (統一發票) it paid for, e.g. [XY12345678] (list_invoices): usually one, several when one payment had several invoices; a number is on one transaction only (record_invoices records invoices more simply)"`
	// ADR-242.
	PhoneNotifications []string `json:"phoneNotifications,omitempty" jsonschema:"the ids of the phone notifications it is recorded from (list_phone_notifications), which then no longer wait: all those of the same payment"`
	// ADR-246.
	ScheduleID string `json:"scheduleId,omitempty" jsonschema:"when this is an occurrence of a schedule that has not posted yet (list_upcoming): the schedule's id, given with occurrence; it is then recorded as given here and the schedule does not post it again"`
	Occurrence string `json:"occurrence,omitempty" jsonschema:"with scheduleId: which occurrence, its occurrence in list_upcoming, YYYY-MM-DD"`
}

type addTransactionsIn struct {
	BudgetID     string             `json:"budgetId,omitempty" jsonschema:"the budget's id from list_budgets; the caller's default budget when left out"`
	Transactions []newTransactionIn `json:"transactions" jsonschema:"one or more transactions, saved together: all or none"`
}

type setBalanceIn struct {
	BudgetID string `json:"budgetId,omitempty" jsonschema:"the budget's id from list_budgets; the caller's default budget when left out"`
	Account  string `json:"account" jsonschema:"the account's id or name (list_accounts)"`
	Balance  int64  `json:"balance" jsonschema:"what the account's balance is, in minor units, as the bank or the wallet shows it: the balance itself, never the difference; negative for money owed (a credit card's debt)"`
	Date     string `json:"date,omitempty" jsonschema:"the day whose end has this balance, YYYY-MM-DD; today when left out"`
	Note     string `json:"note,omitempty"`
}

type updateTransactionIn struct {
	BudgetID string  `json:"budgetId,omitempty" jsonschema:"the budget's id from list_budgets; the caller's default budget when left out"`
	ID       string  `json:"id" jsonschema:"the transaction's id (from get_register)"`
	Date     *string `json:"date,omitempty" jsonschema:"a new date, YYYY-MM-DD"`
	Payee    *string `json:"payee,omitempty" jsonschema:"a new payee (empty for none)"`
	Note     *string `json:"note,omitempty" jsonschema:"a new note"`
	Category *string `json:"category,omitempty" jsonschema:"a new category, by path or name (only for a transaction in one category; else give splits)"`
	Amount   *int64  `json:"amount,omitempty" jsonschema:"a new amount: the change in account's balance (for a transfer the other side follows); for a transaction divided into parts, give splits too"`
	Account  string  `json:"account,omitempty" jsonschema:"whose balance amount and splits are about: needed for a transfer, by id or name"`
	// ADR-249.
	Splits  []splitIn `json:"splits,omitempty" jsonschema:"every part of the transaction anew, in place of those it has (one part makes it whole again): in a category or a transfer to another account, summing to amount, or to what it is now when amount is left out"`
	Cleared *bool     `json:"cleared,omitempty" jsonschema:"mark it cleared (on the statement) or not"`
	// ADR-239.
	PaidFrom string `json:"paidFrom,omitempty" jsonschema:"for a shared expense someone else recorded that the caller paid, still on 待確認付款: the budget's own account that paid, by id or name; this confirms it"`
	// ADR-209, ADR-217.
	InvoiceNumbers *[]string `json:"invoiceNumbers,omitempty" jsonschema:"all the numbers of the e-invoices it paid for, e.g. [XY12345678] (an empty list takes them off; left out, they stay)"`
	// ADR-242.
	PhoneNotifications []string `json:"phoneNotifications,omitempty" jsonschema:"the ids of phone notifications about this transaction (list_phone_notifications), added to those it has: they no longer wait"`
}

type deleteTransactionsIn struct {
	BudgetID string   `json:"budgetId,omitempty" jsonschema:"the budget's id from list_budgets; the caller's default budget when left out"`
	IDs      []string `json:"ids" jsonschema:"the transactions' ids (from get_register)"`
}

type allocationIn struct {
	Category string `json:"category" jsonschema:"the envelope's category, by path (飲食/外食) or name"`
	Set      *int64 `json:"set,omitempty" jsonschema:"the month's allocation becomes this (minor units; 0 removes it)"`
	Add      *int64 `json:"add,omitempty" jsonschema:"added to the month's allocation (negative gives money back to the pool)"`
}

type allocateIn struct {
	BudgetID string         `json:"budgetId,omitempty" jsonschema:"the budget's id from list_budgets; the caller's default budget when left out"`
	Month    string         `json:"month,omitempty" jsonschema:"YYYY-MM; this month when left out"`
	Changes  []allocationIn `json:"changes" jsonschema:"each envelope's change: set or add. To move money between envelopes, add a negative amount to one and the same positive amount to the other"`
}

type shareIn struct {
	Name   string `json:"name" jsonschema:"a member's name, or me"`
	Amount int64  `json:"amount" jsonschema:"their share in minor units"`
}

type sharedExpenseIn struct {
	Friend      string    `json:"friend,omitempty" jsonschema:"the friend's id or name (give this or group)"`
	Group       string    `json:"group,omitempty" jsonschema:"the group's id or name (give this or friend)"`
	Date        string    `json:"date,omitempty" jsonschema:"YYYY-MM-DD; today when left out"`
	Total       int64     `json:"total" jsonschema:"the whole amount paid, positive, in minor units"`
	Payee       string    `json:"payee,omitempty" jsonschema:"where the money went, e.g. the restaurant (a payee or a description is required)"`
	Description string    `json:"description,omitempty" jsonschema:"what it was for"`
	PaidBy      string    `json:"paidBy,omitempty" jsonschema:"who paid all of it: me (the default) or a member's name"`
	Among       []string  `json:"among,omitempty" jsonschema:"who share it equally, by name (me for the caller); everyone when left out (the friend and the caller, or the group's members)"`
	Shares      []shareIn `json:"shares,omitempty" jsonschema:"instead of among: each one's exact share, summing to total"`
	Account     string    `json:"account,omitempty" jsonschema:"the caller's account it was paid from, by id or name; needed when the caller paid"`
	Category    string    `json:"category,omitempty" jsonschema:"the category of the caller's share, by path or name; needed when the caller has a share"`
}

func addWriteTools(srv *mcp.Server, m *mcpCaller) {
	writes := func(name, title, description string, destructive bool) *mcp.Tool {
		return &mcp.Tool{Name: name, Title: title, Description: description, Annotations: &mcp.ToolAnnotations{
			DestructiveHint: &destructive, OpenWorldHint: new(false),
		}}
	}

	mcp.AddTool(srv, writes("add_transactions", "Record transactions",
		"Record one or more transactions, as the register does: spending (negative amount) or income (positive) on an account with its payee and category, a transfer between two accounts, or an amount divided (splits) over categories, transfers to other accounts or both, with the e-invoice numbers it paid for when there are any (invoiceNumbers, from list_invoices). What a schedule was going to post is recorded as its occurrence (scheduleId and occurrence, from list_upcoming), so it is not posted again. One payment to the bank for several of its credit cards is one transaction on the account it left, with a part per card (transferTo the card): list_statements says what each card still asks, limitGroup in list_accounts which cards are the same bank's. To make an account show the balance it really has (餘額調整), use set_balance instead. All are saved or none. Returns them as saved, with their ids.", false),
		answer(m.addTransactions))

	mcp.AddTool(srv, writes("set_balance", "Set an account's balance",
		"Set what an account's balance is now (餘額調整), as the register's :balance does: give the balance the bank or the wallet shows, and the difference from what is recorded is worked out and saved as a balance adjustment (on an on-budget account it goes to or comes out of the pool). It is the balance at the end of its day: a transaction recorded afterwards with that date or an earlier one is taken as already in it, and changes the adjustment rather than the balance. For cash, bank, credit card and investment accounts; a loan is aligned with align_loan, and friend and group accounts change only through splitting. Returns the balance before and the adjustment made.", false),
		answer(m.setBalance))

	mcp.AddTool(srv, writes("update_transaction", "Change a transaction",
		"Change a transaction's date, payee, note, category, amount, parts (splits: over categories, transfers to other accounts or both), cleared state or e-invoice number (put an invoice from list_invoices on the transaction it paid for), or say which phone notifications it was (phoneNotifications); what is left out stays. A transaction made from a shared expense can only change its category, cleared state, invoice number and phone notifications here, and name the account that paid (paidFrom) while it is on 待確認付款; the rest is changed on the splitting pages.", false),
		answer(m.updateTransaction))

	mcp.AddTool(srv, writes("delete_transactions", "Delete transactions",
		"Delete transactions by id. All are deleted or none.", true),
		answer(m.deleteTransactions))

	mcp.AddTool(srv, writes("allocate", "Allocate from the pool",
		"Give envelopes money from the pool for a month (set or add to their allocation), take it back (a negative add), or move it between envelopes. Returns the envelopes changed and the pool afterwards.", false),
		answer(m.allocate))

	mcp.AddTool(srv, writes("add_shared_expense", "Add a shared expense",
		"Record an expense shared with a friend or a group, as the splitting pages do: who paid it all, and who share it equally or in exact shares. The caller's part is recorded in their budget (the account they paid from, the category of their share) and the others' balances follow.", false),
		answer(m.addSharedExpense))

	addScheduleTools(srv, m)
	addAccountTools(srv, m)
	addBudgetTools(srv, m)
}

// ---------- finding things by name

// findCategory resolves a category by id, path (飲食/外食) or name.
func findCategory(n names, text string) (uuid.UUID, error) {
	text = strings.Trim(strings.TrimSpace(text), "/")
	if text == "" {
		return uuid.Nil, toolError{"a category is needed: call list_categories for their paths"}
	}
	var byPath, byName []uuid.UUID
	for id, c := range n.categories {
		if id.String() == text {
			return id, nil
		}
		if strings.EqualFold(n.path(&id), text) {
			byPath = append(byPath, id)
		}
		if strings.EqualFold(c.Name, text) {
			byName = append(byName, id)
		}
	}
	if len(byPath) == 1 {
		return byPath[0], nil
	}
	switch len(byName) {
	case 1:
		return byName[0], nil
	case 0:
		return uuid.Nil, toolError{fmt.Sprintf("no category is called %q: call list_categories for their paths", text)}
	}
	paths := make([]string, 0, len(byName))
	for _, id := range byName {
		paths = append(paths, n.path(&id))
	}
	slices.Sort(paths)
	return uuid.Nil, toolError{fmt.Sprintf("%q could be %s: give the path", text, strings.Join(paths, ", "))}
}

func (n names) findAccount(text string) (api.Account, error) {
	accounts := make([]api.Account, 0, len(n.accounts))
	for _, a := range n.accounts {
		accounts = append(accounts, a)
	}
	return findAccount(accounts, text)
}

func parseDate(text string) (openapi_types.Date, error) {
	if strings.TrimSpace(text) == "" {
		return openapi_types.Date{Time: today()}, nil
	}
	t, err := time.Parse(time.DateOnly, strings.TrimSpace(text))
	if err != nil {
		return openapi_types.Date{}, toolError{fmt.Sprintf("%q is no date: write YYYY-MM-DD", text)}
	}
	return openapi_types.Date{Time: t}, nil
}

func today() time.Time {
	now := time.Now()
	return time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
}

func cleared(yes bool) api.ClearedState {
	if yes {
		return api.Cleared
	}
	return api.Uncleared
}

func parseID(text, what string) (uuid.UUID, error) {
	id, err := uuid.Parse(strings.TrimSpace(text))
	if err != nil {
		return uuid.Nil, toolError{fmt.Sprintf("%q is no %s id", text, what)}
	}
	return id, nil
}

// ---------- transactions

// scheduledOccurrence is the schedule's occurrence a new transaction posts,
// as saving an edited 預定 row does (ADR-085); nil for none.
func scheduledOccurrence(t newTransactionIn) (*api.ScheduledOccurrence, error) {
	schedule, occurrence := strings.TrimSpace(t.ScheduleID), strings.TrimSpace(t.Occurrence)
	if schedule == "" && occurrence == "" {
		return nil, nil
	}
	if schedule == "" || occurrence == "" {
		return nil, toolError{"a schedule's occurrence needs both scheduleId and occurrence (list_upcoming)"}
	}
	id, err := parseID(schedule, "schedule")
	if err != nil {
		return nil, err
	}
	date, err := parseDate(occurrence)
	if err != nil {
		return nil, err
	}
	return &api.ScheduledOccurrence{ScheduleId: id, Occurrence: date}, nil
}

// transactionInput is what the register would send for a new transaction
// (toInput in the web app's register.ts).
func transactionInput(n names, t newTransactionIn) (api.TransactionInput, error) {
	a, err := n.findAccount(t.Account)
	if err != nil {
		return api.TransactionInput{}, err
	}
	date, err := parseDate(t.Date)
	if err != nil {
		return api.TransactionInput{}, err
	}
	in := api.TransactionInput{
		Id: uuid.New(), Date: date, Payee: strings.TrimSpace(t.Payee), Note: strings.TrimSpace(t.Note),
	}
	if len(t.InvoiceNumbers) > 0 {
		numbers := slices.Clone(t.InvoiceNumbers)
		in.InvoiceNumbers = &numbers
	}
	if len(t.PhoneNotifications) > 0 {
		ids, err := phoneNotificationIDs(t.PhoneNotifications)
		if err != nil {
			return in, err
		}
		in.PhoneNotificationIds = &ids
	}
	if in.Occurrence, err = scheduledOccurrence(t); err != nil {
		return in, err
	}
	state := cleared(t.Cleared)
	if len(t.Splits) > 0 {
		if strings.TrimSpace(t.TransferTo) != "" {
			return in, toolError{"with splits, say transferTo on each part that went to another account, not on the transaction"}
		}
		in.Entries, err = splitEntries(n, a, t.Amount, t.Splits, state)
		return in, err
	}
	if strings.TrimSpace(t.TransferTo) != "" {
		in.Payee = ""
	}
	in.Entries, err = partEntries(n, a, splitIn{Category: t.Category, TransferTo: t.TransferTo, Amount: t.Amount}, state)
	return in, err
}

// partEntries are the entries of one part of a transaction on account a, or
// of all of it: in its category, or a transfer's two sides (lineEntries in
// the web app's register.ts).
func partEntries(n names, a api.Account, p splitIn, state api.ClearedState) ([]api.EntryInput, error) {
	memo := strings.TrimSpace(p.Memo)
	if strings.TrimSpace(p.TransferTo) == "" {
		var c *uuid.UUID
		if a.OnBudget {
			id, err := findCategory(n, p.Category)
			if err != nil {
				return nil, err
			}
			// An adjustment is told by the balance, not by the change (ADR-240).
			if key := n.categories[id].SystemKey; key != nil && *key == api.BalanceAdjustment {
				return nil, toolError{"餘額調整 is not recorded as an amount: give the account's balance to set_balance"}
			}
			c = &id
		}
		return []api.EntryInput{{AccountId: a.Id, CategoryId: c, Amount: p.Amount, Memo: memo, Cleared: state}}, nil
	}
	o, err := n.findAccount(p.TransferTo)
	if err != nil {
		return nil, err
	}
	if o.Id == a.Id {
		return nil, toolError{"a transfer goes to another account"}
	}
	// Money leaving or entering the budget needs a category on its budget
	// side; between two accounts on the same side it needs none.
	var mine, theirs *uuid.UUID
	if a.OnBudget != o.OnBudget {
		id, err := findCategory(n, p.Category)
		if err != nil {
			return nil, toolError{"a transfer between an on-budget and an off-budget account needs a category: " + err.Error()}
		}
		if a.OnBudget {
			mine = &id
		} else {
			theirs = &id
		}
	}
	return []api.EntryInput{
		{AccountId: a.Id, CategoryId: mine, Amount: p.Amount, Memo: memo, Cleared: state},
		{AccountId: o.Id, CategoryId: theirs, Amount: -p.Amount, Memo: memo, Cleared: api.Uncleared},
	}, nil
}

// splitEntries are the entries of an amount on account a divided into parts.
func splitEntries(n names, a api.Account, amount int64, parts []splitIn, state api.ClearedState) ([]api.EntryInput, error) {
	var out []api.EntryInput
	var sum int64
	for i, p := range parts {
		entries, err := partEntries(n, a, p, state)
		if err != nil {
			return nil, toolError{fmt.Sprintf("part %d of the splits: %s", i+1, err.Error())}
		}
		out = append(out, entries...)
		sum += p.Amount
	}
	if sum != amount {
		return nil, toolError{fmt.Sprintf("the splits come to %d, not the amount %d", sum, amount)}
	}
	return out, nil
}

// resplit gives a saved transaction's parts anew, as closing the split
// window does: seen from the account named, or from the only one it is on;
// each account's entries keep their cleared state.
func resplit(n names, entries []api.EntryInput, in updateTransactionIn) ([]api.EntryInput, error) {
	var id uuid.UUID
	if in.Account != "" {
		a, err := n.findAccount(in.Account)
		if err != nil {
			return nil, err
		}
		id = a.Id
	} else {
		id = entries[0].AccountId
		if slices.ContainsFunc(entries, func(e api.EntryInput) bool { return e.AccountId != id }) {
			return nil, toolError{"the transaction is on several accounts: say whose side splits is (account)"}
		}
	}
	var amount int64
	states := map[uuid.UUID]api.ClearedState{}
	for _, e := range entries {
		if _, ok := states[e.AccountId]; !ok {
			states[e.AccountId] = e.Cleared
		}
		if e.AccountId == id {
			amount += e.Amount
		}
	}
	state, ok := states[id]
	if !ok {
		return nil, toolError{"the transaction is not on that account"}
	}
	if in.Amount != nil {
		amount = *in.Amount
	}
	out, err := splitEntries(n, n.accounts[id], amount, in.Splits, state)
	if err != nil {
		return nil, err
	}
	for i, e := range out {
		if was, ok := states[e.AccountId]; ok {
			out[i].Cleared = was
		}
	}
	return out, nil
}

func (m *mcpCaller) addTransactions(ctx context.Context, in addTransactionsIn) (any, error) {
	if len(in.Transactions) == 0 {
		return nil, toolError{"give at least one transaction"}
	}
	if len(in.Transactions) > 200 {
		return nil, toolError{"at most 200 transactions at a time"}
	}
	b, err := m.budget(ctx, in.BudgetID)
	if err != nil {
		return nil, err
	}
	n, err := m.names(ctx, b.Id)
	if err != nil {
		return nil, err
	}
	batch := api.TransactionBatch{Deletes: []uuid.UUID{}}
	for i, t := range in.Transactions {
		input, err := transactionInput(n, t)
		if err != nil {
			if len(in.Transactions) > 1 {
				return nil, toolError{fmt.Sprintf("transaction %d: %s", i+1, err.Error())}
			}
			return nil, err
		}
		batch.Upserts = append(batch.Upserts, input)
	}
	if err := m.call(ctx, "POST", "/budgets/"+b.Id.String()+"/transactions/batch", nil, batch, nil); err != nil {
		return nil, err
	}
	out := make([]transactionOut, 0, len(batch.Upserts))
	for _, t := range batch.Upserts {
		tx := n.transactionOut(t.Id, t.Date, t.Payee, t.Note, t.Entries)
		if t.InvoiceNumbers != nil {
			tx.InvoiceNumbers = tidyNumbers(*t.InvoiceNumbers)
		}
		out = append(out, tx)
	}
	return map[string]any{"saved": len(out), "minorUnits": b.MinorUnits, "transactions": out}, nil
}

// setBalance records the adjustment `:balance` would add (adjustmentRow in
// the web app's register.ts): the server works out its amount from the
// balance it keeps (ADR-150), which is then read back.
func (m *mcpCaller) setBalance(ctx context.Context, in setBalanceIn) (any, error) {
	b, err := m.budget(ctx, in.BudgetID)
	if err != nil {
		return nil, err
	}
	n, err := m.names(ctx, b.Id)
	if err != nil {
		return nil, err
	}
	a, err := n.findAccount(in.Account)
	if err != nil {
		return nil, err
	}
	date, err := parseDate(in.Date)
	if err != nil {
		return nil, err
	}
	base := "/budgets/" + b.Id.String()
	input := api.TransactionInput{
		Id: uuid.New(), Date: date, Payee: "餘額調整", Note: strings.TrimSpace(in.Note), AnchorBalance: &in.Balance,
		Entries: []api.EntryInput{{AccountId: a.Id, Cleared: api.Cleared}},
	}
	batch := api.TransactionBatch{Upserts: []api.TransactionInput{input}, Deletes: []uuid.UUID{}}
	if err := m.call(ctx, "POST", base+"/transactions/batch", nil, batch, nil); err != nil {
		return nil, err
	}
	var txs []api.Transaction
	if err := m.get(ctx, base+"/accounts/"+a.Id.String()+"/register", nil, &txs); err != nil {
		return nil, err
	}
	i := slices.IndexFunc(txs, func(t api.Transaction) bool { return t.Id == input.Id })
	if i < 0 {
		return nil, toolError{"the balance was set, but its adjustment could not be read back: see get_register"}
	}
	adjustment := txs[i].Entries[0].Amount
	return map[string]any{
		"minorUnits": b.MinorUnits, "account": a.Name, "date": date.String(), "balanceBefore": in.Balance - adjustment,
		"balance": in.Balance, "adjustment": adjustment, "transactionId": input.Id,
	}, nil
}

func (n names) transactionOut(id uuid.UUID, date openapi_types.Date, payee, note string, entries []api.EntryInput) transactionOut {
	tx := transactionOut{ID: id, Date: date.String(), Payee: payee, Note: note}
	for _, e := range entries {
		tx.Entries = append(tx.Entries, entryOut{
			Account: n.account(e.AccountId), Category: n.path(e.CategoryId), Amount: e.Amount,
			Cleared: string(e.Cleared), Memo: e.Memo,
		})
	}
	return tx
}

// transaction finds a saved transaction of the budget by id.
func (m *mcpCaller) transaction(ctx context.Context, budgetID, id uuid.UUID) (api.Transaction, error) {
	var txs []api.Transaction
	if err := m.get(ctx, "/budgets/"+budgetID.String()+"/register", map[string][]string{"scope": {"all"}}, &txs); err != nil {
		return api.Transaction{}, err
	}
	for _, t := range txs {
		if t.Id == id {
			return t, nil
		}
	}
	return api.Transaction{}, toolError{"no such transaction in this budget: call get_register for the ids"}
}

func (m *mcpCaller) updateTransaction(ctx context.Context, in updateTransactionIn) (any, error) {
	id, err := parseID(in.ID, "transaction")
	if err != nil {
		return nil, err
	}
	b, err := m.budget(ctx, in.BudgetID)
	if err != nil {
		return nil, err
	}
	t, err := m.transaction(ctx, b.Id, id)
	if err != nil {
		return nil, err
	}
	if t.IsOpening || t.AnchorBalance != nil {
		return nil, toolError{"this is an opening balance or a balance adjustment: change it on the register page, or set the account's balance again with set_balance"}
	}
	n, err := m.names(ctx, b.Id)
	if err != nil {
		return nil, err
	}
	input := api.TransactionInput{Id: t.Id, Date: t.Date, Note: t.Note}
	if t.PayeeName != nil {
		input.Payee = *t.PayeeName
	}
	for _, e := range t.Entries {
		input.Entries = append(input.Entries, api.EntryInput{
			AccountId: e.AccountId, CategoryId: e.CategoryId, Amount: e.Amount, Memo: e.Memo, Cleared: e.Cleared,
		})
	}
	if in.Date != nil {
		if input.Date, err = parseDate(*in.Date); err != nil {
			return nil, err
		}
	}
	if in.Payee != nil {
		input.Payee = strings.TrimSpace(*in.Payee)
	}
	if in.Note != nil {
		input.Note = strings.TrimSpace(*in.Note)
	}
	if len(in.Splits) > 0 {
		if in.Category != nil || in.PaidFrom != "" {
			return nil, toolError{"splits gives every part with its own category: leave out category and paidFrom"}
		}
		if input.Entries, err = resplit(n, input.Entries, in); err != nil {
			return nil, err
		}
	}
	if in.Category != nil {
		c, err := findCategory(n, *in.Category)
		if err != nil {
			return nil, err
		}
		var categorized []int
		for i, e := range input.Entries {
			if e.CategoryId != nil {
				categorized = append(categorized, i)
			}
		}
		if len(categorized) != 1 {
			return nil, toolError{"the transaction is not in exactly one category: give its parts in splits"}
		}
		input.Entries[categorized[0]].CategoryId = &c
	}
	if in.Amount != nil && len(in.Splits) == 0 {
		switch len(input.Entries) {
		case 1:
			input.Entries[0].Amount = *in.Amount
		case 2:
			e0, e1 := input.Entries[0], input.Entries[1]
			if e0.AccountId == e1.AccountId || e0.Amount != -e1.Amount {
				return nil, toolError{"the transaction is divided into parts: give them in splits"}
			}
			if in.Account == "" {
				return nil, toolError{"for a transfer, say whose balance amount is (account)"}
			}
			a, err := n.findAccount(in.Account)
			if err != nil {
				return nil, err
			}
			switch a.Id {
			case e0.AccountId:
				input.Entries[0].Amount, input.Entries[1].Amount = *in.Amount, -*in.Amount
			case e1.AccountId:
				input.Entries[1].Amount, input.Entries[0].Amount = *in.Amount, -*in.Amount
			default:
				return nil, toolError{"the transfer is not on that account"}
			}
		default:
			return nil, toolError{"the transaction is divided into parts: give them in splits"}
		}
	}
	if in.PaidFrom != "" {
		a, err := n.findAccount(in.PaidFrom)
		if err != nil {
			return nil, err
		}
		waits := slices.IndexFunc(input.Entries, func(e api.EntryInput) bool {
			return e.CategoryId == nil && n.accounts[e.AccountId].Kind == api.AccountKindSuspense
		})
		if waits < 0 {
			return nil, toolError{"nothing of this transaction waits for its account on 待確認付款"}
		}
		input.Entries[waits].AccountId = a.Id
	}
	if in.InvoiceNumbers != nil {
		numbers := slices.Clone(*in.InvoiceNumbers)
		input.InvoiceNumbers = &numbers
	}
	if len(in.PhoneNotifications) > 0 {
		ids, err := phoneNotificationIDs(in.PhoneNotifications)
		if err != nil {
			return nil, err
		}
		input.PhoneNotificationIds = &ids
	}
	if in.Cleared != nil {
		for i, e := range input.Entries {
			// A reconciled entry stays so either way.
			if e.Cleared != api.Reconciled {
				input.Entries[i].Cleared = cleared(*in.Cleared)
			}
		}
	}
	batch := api.TransactionBatch{Upserts: []api.TransactionInput{input}, Deletes: []uuid.UUID{}}
	if err := m.call(ctx, "POST", "/budgets/"+b.Id.String()+"/transactions/batch", nil, batch, nil); err != nil {
		return nil, err
	}
	out := n.transactionOut(input.Id, input.Date, input.Payee, input.Note, input.Entries)
	if input.InvoiceNumbers != nil {
		out.InvoiceNumbers = tidyNumbers(*input.InvoiceNumbers)
	} else {
		out.InvoiceNumbers = t.InvoiceNumbers
	}
	return map[string]any{"minorUnits": b.MinorUnits, "transaction": out}, nil
}

func (m *mcpCaller) deleteTransactions(ctx context.Context, in deleteTransactionsIn) (any, error) {
	if len(in.IDs) == 0 {
		return nil, toolError{"give the ids of the transactions to delete"}
	}
	b, err := m.budget(ctx, in.BudgetID)
	if err != nil {
		return nil, err
	}
	// The batch passes over an id it does not know; Claude is told instead.
	var txs []api.Transaction
	if err := m.get(ctx, "/budgets/"+b.Id.String()+"/register", map[string][]string{"scope": {"all"}}, &txs); err != nil {
		return nil, err
	}
	batch := api.TransactionBatch{Upserts: []api.TransactionInput{}}
	for _, text := range in.IDs {
		id, err := parseID(text, "transaction")
		if err != nil {
			return nil, err
		}
		if !slices.ContainsFunc(txs, func(t api.Transaction) bool { return t.Id == id }) {
			return nil, toolError{fmt.Sprintf("no transaction %s in this budget: nothing was deleted", id)}
		}
		batch.Deletes = append(batch.Deletes, id)
	}
	if err := m.call(ctx, "POST", "/budgets/"+b.Id.String()+"/transactions/batch", nil, batch, nil); err != nil {
		return nil, err
	}
	return map[string]any{"deleted": len(batch.Deletes)}, nil
}

// ---------- allocations

func (m *mcpCaller) allocate(ctx context.Context, in allocateIn) (any, error) {
	if len(in.Changes) == 0 {
		return nil, toolError{"give at least one change"}
	}
	b, err := m.budget(ctx, in.BudgetID)
	if err != nil {
		return nil, err
	}
	month := in.Month
	if month == "" {
		month = time.Now().Format("2006-01")
	}
	if _, err := time.Parse("2006-01", month); err != nil {
		return nil, toolError{"month is YYYY-MM, e.g. 2026-12"}
	}
	base := "/budgets/" + b.Id.String()
	var before api.BudgetMonth
	if err := m.get(ctx, base+"/months/"+month, nil, &before); err != nil {
		return nil, err
	}
	n, err := m.names(ctx, b.Id)
	if err != nil {
		return nil, err
	}
	allocated := map[uuid.UUID]int64{}
	for _, e := range before.Envelopes {
		allocated[e.CategoryId] = e.Allocated
	}
	var order []uuid.UUID
	next := map[uuid.UUID]int64{}
	for _, c := range in.Changes {
		id, err := findCategory(n, c.Category)
		if err != nil {
			return nil, err
		}
		if _, seen := next[id]; !seen {
			next[id] = allocated[id]
			order = append(order, id)
		}
		switch {
		case c.Set != nil && c.Add == nil:
			next[id] = *c.Set
		case c.Add != nil && c.Set == nil:
			next[id] += *c.Add
		default:
			return nil, toolError{fmt.Sprintf("%s: give set or add (one of them)", c.Category)}
		}
	}
	batch := api.AllocationBatch{}
	for _, id := range order {
		batch.Allocations = append(batch.Allocations, api.AllocationInput{CategoryId: id, Amount: next[id]})
	}
	if err := m.call(ctx, "PUT", base+"/months/"+month+"/allocations", nil, batch, nil); err != nil {
		return nil, err
	}
	var after api.BudgetMonth
	if err := m.get(ctx, base+"/months/"+month, nil, &after); err != nil {
		return nil, err
	}
	changed := make([]envelopeOut, 0, len(order))
	for _, e := range after.Envelopes {
		if !slices.Contains(order, e.CategoryId) {
			continue
		}
		id := e.CategoryId
		changed = append(changed, envelopeOut{
			CategoryID: id, Path: n.path(&id), Carried: e.Carried, Allocated: e.Allocated, Activity: e.Activity,
			Balance: e.Carried + e.Allocated + e.Activity,
		})
	}
	return map[string]any{
		"month": month, "minorUnits": b.MinorUnits, "poolBefore": before.Pool, "pool": after.Pool, "envelopes": changed,
	}, nil
}

// ---------- shared expenses

// party is a friend or group the caller shares expenses with: the members
// by name, and the budget the caller's side goes to.
type party struct {
	path string
	// friend or group is its id.
	friend, group *uuid.UUID
	budget        *uuid.UUID
	members       map[uuid.UUID]string
	me            api.CurrentUser
}

func (p party) find(name string) (uuid.UUID, error) {
	name = strings.TrimSpace(name)
	switch strings.ToLower(name) {
	case "me", "i", "myself", "我", "自己", strings.ToLower(p.me.Username), strings.ToLower(p.me.DisplayName):
		return p.me.Id, nil
	}
	var found []uuid.UUID
	for id, n := range p.members {
		if id.String() == name || strings.EqualFold(n, name) {
			found = append(found, id)
		}
	}
	if len(found) == 1 {
		return found[0], nil
	}
	if len(found) == 0 {
		return uuid.Nil, toolError{fmt.Sprintf("%q is not one of them: call get_splitting for the members' names", name)}
	}
	return uuid.Nil, toolError{fmt.Sprintf("%d members are called %q: give the id", len(found), name)}
}

// name is how a member is called in a tool's answer.
func (p party) name(id uuid.UUID) string {
	if id == p.me.Id {
		return p.me.DisplayName
	}
	if n, ok := p.members[id]; ok {
		return n
	}
	return id.String()
}

func (m *mcpCaller) party(ctx context.Context, friend, group string) (party, error) {
	var p party
	if err := m.get(ctx, "/me", nil, &p.me); err != nil {
		return p, err
	}
	p.members = map[uuid.UUID]string{}
	switch {
	case friend != "" && group == "":
		var friends []api.Friend
		if err := m.get(ctx, "/friends", nil, &friends); err != nil {
			return p, err
		}
		for _, f := range friends {
			if f.Id.String() == friend || strings.EqualFold(f.DisplayName, strings.TrimSpace(friend)) {
				p.path, p.budget, p.friend = "/friends/"+f.Id.String(), f.BudgetId, &f.Id
				p.members[f.Id] = f.DisplayName
				return p, nil
			}
		}
		return p, toolError{"no such friend: call get_splitting for their names"}
	case group != "" && friend == "":
		var groups []api.Group
		if err := m.get(ctx, "/groups", nil, &groups); err != nil {
			return p, err
		}
		for _, g := range groups {
			if g.Id.String() == group || strings.EqualFold(g.Name, strings.TrimSpace(group)) {
				p.path, p.budget, p.group = "/groups/"+g.Id.String(), g.BudgetId, &g.Id
				for _, mem := range g.Members {
					if !mem.Pending && mem.UserId != p.me.Id {
						p.members[mem.UserId] = mem.DisplayName
					}
				}
				return p, nil
			}
		}
		return p, toolError{"no such group: call get_splitting for their names"}
	}
	return p, toolError{"give either friend or group"}
}

func (m *mcpCaller) addSharedExpense(ctx context.Context, in sharedExpenseIn) (any, error) {
	if in.Total <= 0 {
		return nil, toolError{"total is the whole amount, more than 0"}
	}
	p, err := m.party(ctx, in.Friend, in.Group)
	if err != nil {
		return nil, err
	}
	date, err := parseDate(in.Date)
	if err != nil {
		return nil, err
	}
	payer := p.me.Id
	if strings.TrimSpace(in.PaidBy) != "" {
		if payer, err = p.find(in.PaidBy); err != nil {
			return nil, err
		}
	}
	input := api.SharedExpenseInput{
		Id: uuid.New(), Kind: api.SharedKindExpense, Date: date, Description: strings.TrimSpace(in.Description), Total: in.Total,
		Payers: []api.SharedPayer{{UserId: payer, Amount: in.Total}}, SplitMethod: api.Equal,
	}
	if payee := strings.TrimSpace(in.Payee); payee != "" {
		input.Payee = &payee
	}
	mine, err := p.divide(&input, in.Among, in.Shares)
	if err != nil {
		return nil, err
	}
	if err := m.mySide(ctx, p, &input, payer == p.me.Id, mine, in.Account, in.Category); err != nil {
		return nil, err
	}
	batch := api.SharedExpenseBatch{Upserts: []api.SharedExpenseInput{input}, Deletes: []uuid.UUID{}}
	if err := m.call(ctx, "POST", p.path+"/expenses/batch", nil, batch, nil); err != nil {
		return nil, err
	}
	return map[string]any{"saved": true, "id": input.Id, "note": "see list_shared_expenses for how it was divided"}, nil
}

// divide sets how a shared expense is divided: among some equally, in
// exact shares, or equally among everyone; it says whether the caller has
// a share.
func (p party) divide(in *api.SharedExpenseInput, among []string, shares []shareIn) (bool, error) {
	in.Shares = nil
	in.SplitMethod = api.Equal
	mine := false
	switch {
	case len(shares) > 0 && len(among) > 0:
		return false, toolError{"give among or shares, not both"}
	case len(shares) > 0:
		in.SplitMethod = api.Exact
		var sum int64
		for _, s := range shares {
			id, err := p.find(s.Name)
			if err != nil {
				return false, err
			}
			amount := s.Amount
			sum += amount
			mine = mine || (id == p.me.Id && amount != 0)
			in.Shares = append(in.Shares, api.SharedShareInput{UserId: id, Amount: &amount})
		}
		if sum != in.Total {
			return false, toolError{fmt.Sprintf("the shares come to %d, not the total %d", sum, in.Total)}
		}
	case len(among) > 0:
		for _, name := range among {
			id, err := p.find(name)
			if err != nil {
				return false, err
			}
			mine = mine || id == p.me.Id
			in.Shares = append(in.Shares, api.SharedShareInput{UserId: id})
		}
	default:
		mine = true
		in.Shares = append(in.Shares, api.SharedShareInput{UserId: p.me.Id})
		ids := make([]uuid.UUID, 0, len(p.members))
		for id := range p.members {
			ids = append(ids, id)
		}
		slices.SortFunc(ids, func(a, b uuid.UUID) int { return strings.Compare(p.members[a], p.members[b]) })
		for _, id := range ids {
			in.Shares = append(in.Shares, api.SharedShareInput{UserId: id})
		}
	}
	return mine, nil
}

// mySide sets the caller's side of a shared expense: the account paid from
// when they paid, the category of their share when they have one, in the
// budget the friend or group is recorded in.
func (m *mcpCaller) mySide(ctx context.Context, p party, input *api.SharedExpenseInput, paid, mine bool, account, category string) error {
	input.AccountId, input.CategoryId = nil, nil
	if !paid && !mine {
		return nil
	}
	if p.budget == nil {
		return toolError{"you have no budget to record your side in yet"}
	}
	n, err := m.names(ctx, *p.budget)
	if err != nil {
		return err
	}
	if paid {
		if strings.TrimSpace(account) == "" {
			return toolError{"you paid: say from which account (account)"}
		}
		a, err := n.findAccount(account)
		if err != nil {
			return err
		}
		input.AccountId = &a.Id
	}
	if mine {
		c, err := findCategory(n, category)
		if err != nil {
			return toolError{"your share needs a category: " + err.Error()}
		}
		input.CategoryId = &c
	}
	return nil
}

// tidyNumbers are invoice numbers as the server keeps them.
func tidyNumbers(texts []string) []string {
	var out []string
	for _, t := range texts {
		if n, ok := ledger.NormalizeInvoiceNumber(t); ok && n != "" && !slices.Contains(out, n) {
			out = append(out, n)
		}
	}
	return out
}
