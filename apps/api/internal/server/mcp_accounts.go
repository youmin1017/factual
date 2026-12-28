package server

// The connector's tools for accounts (ADR-233): adding one with its opening
// balance, renaming, closing, reopening, reordering or setting a card's
// statement settings, deleting unused ones, all as the accounts page sends
// them (its batch, POST .../accounts/batch, which needs `manage`); and
// confirming transactions that wait for review, as :review does.

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"github.com/google/uuid"
	"github.com/modelcontextprotocol/go-sdk/mcp"

	"factual/apps/api/internal/api"
)

type cardIn struct {
	StatementDay      int32   `json:"statementDay,omitempty" jsonschema:"結帳日, 1 to 31 (a month without that day closes on its last day)"`
	DueDay            int32   `json:"dueDay,omitempty" jsonschema:"繳款截止日: a day of the month (in the month after the statement day when not later than it), or with dueAfterStatement the number of days after the statement day (1 to 60)"`
	DueAfterStatement *bool   `json:"dueAfterStatement,omitempty" jsonschema:"dueDay counts days after the statement day"`
	CreditLimit       *int64  `json:"creditLimit,omitempty" jsonschema:"the credit limit in minor units (0 for none); for a card in a limitGroup, the total its cards share"`
	AutopayFrom       *string `json:"autopayFrom,omitempty" jsonschema:"the account the card is paid from on the due date (自動扣繳), by id or name; empty for none"`
	LastFour          *string `json:"lastFour,omitempty" jsonschema:"the card number's last four digits (末四碼), by which its bank's notifications name it, e.g. 2700; empty for none"`
	LimitGroup        *string `json:"limitGroup,omitempty" jsonschema:"額度群組: the cards sharing one credit limit, by the group's name (limitGroup in list_accounts). An existing name joins it; a new one makes the group, whose total is creditLimit or, when left out, the card's own limit; empty takes the card out"`
	RenameLimitGroup  *string `json:"renameLimitGroup,omitempty" jsonschema:"a new name for the card's limitGroup, for all its cards"`
	CardLimit         *int64  `json:"cardLimit,omitempty" jsonschema:"卡片額度: a cap of its own for a card in a limitGroup, in minor units (0 for none)"`
}

type addAccountIn struct {
	BudgetID       string  `json:"budgetId,omitempty" jsonschema:"the budget's id from list_budgets; the caller's default budget when left out"`
	Name           string  `json:"name" jsonschema:"the account's name, unique in the budget"`
	Kind           string  `json:"kind" jsonschema:"cash, bank, credit_card, loan or investment"`
	OnBudget       *bool   `json:"onBudget,omitempty" jsonschema:"whether its money is budgeted (預算內): true by default for cash and bank; credit cards are always, loans and investments never (預算外)"`
	OpeningBalance int64   `json:"openingBalance,omitempty" jsonschema:"its balance on openingDate in minor units: negative for money owed (a card's debt, a loan)"`
	OpeningDate    string  `json:"openingDate,omitempty" jsonschema:"YYYY-MM-DD; today when left out"`
	OpeningBilled  *int64  `json:"openingBilled,omitempty" jsonschema:"a new credit card with card settings only: the part of openingBalance already billed in its latest statement (本期帳單, negative when owed); the rest is billed at the next closing"`
	Card           *cardIn `json:"card,omitempty" jsonschema:"a credit card's statement settings; statementDay and dueDay are needed"`
	Loan           *loanIn `json:"loan,omitempty" jsonschema:"a loan's terms (kind loan only): it then owes what they leave owed, and openingBalance is ignored"`
}

type updateAccountIn struct {
	BudgetID string  `json:"budgetId,omitempty" jsonschema:"the budget's id from list_budgets; the caller's default budget when left out"`
	Account  string  `json:"account" jsonschema:"the account's id or name"`
	Name     *string `json:"name,omitempty" jsonschema:"a new name"`
	Closed   *bool   `json:"closed,omitempty" jsonschema:"close it (only with a zero balance; hidden from pickers) or reopen it"`
	Position *int    `json:"position,omitempty" jsonschema:"its place in the list of accounts, from 1"`
	Card     *cardIn `json:"card,omitempty" jsonschema:"a credit card's statement settings; what is left out stays"`
}

type accountsIn struct {
	BudgetID string   `json:"budgetId,omitempty" jsonschema:"the budget's id from list_budgets; the caller's default budget when left out"`
	Accounts []string `json:"accounts" jsonschema:"the accounts' ids or names"`
}

type reviewIn struct {
	BudgetID string   `json:"budgetId,omitempty" jsonschema:"the budget's id from list_budgets; the caller's default budget when left out"`
	IDs      []string `json:"ids" jsonschema:"the transactions' ids (get_register with needsReview)"`
}

func addAccountTools(srv *mcp.Server, m *mcpCaller) {
	writes := func(name, title, description string, destructive bool) *mcp.Tool {
		return &mcp.Tool{Name: name, Title: title, Description: description, Annotations: &mcp.ToolAnnotations{
			DestructiveHint: &destructive, OpenWorldHint: new(false),
		}}
	}
	mcp.AddTool(srv, writes("add_account", "Add an account",
		"Add an account to a budget, as the accounts page does: cash, a bank account, a credit card (with its statement and due days, credit limit, own or shared with other cards of the bank (limitGroup), the account it is paid from and its number's last four digits), a loan (with its terms) or an investment, with its balance on a day (期初餘額). Only the budget's owner adds accounts. Returns the account.", false),
		answer(m.addAccount))
	mcp.AddTool(srv, writes("update_account", "Change an account",
		"Rename an account, close it (its balance must be 0) or reopen it, move it in the list, or set a credit card's statement settings (結帳日, 繳款截止日, credit limit, the limit it shares with other cards (額度群組), autopay account, 末四碼). What is left out stays. Friend and group accounts change only through splitting. To make an account show the bank's balance, use set_balance.", false),
		answer(m.updateAccount))
	mcp.AddTool(srv, writes("delete_accounts", "Delete accounts",
		"Delete accounts that have no transactions besides their opening balance (close the others instead). All are deleted or none.", true),
		answer(m.deleteAccounts))
	mcp.AddTool(srv, writes("review_transactions", "Confirm transactions to review",
		"Confirm transactions that wait for review (待確認: posted by a schedule with an estimated amount, or written for the caller from a shared expense someone else recorded), as :review does: they stay as they are and stop asking. Read them first with get_register (needsReview); change any that is wrong with update_transaction, which confirms it too. One the caller paid (an entry on 待確認付款) is not confirmed until update_transaction says which account paid (paidFrom): ask when it is not known.", false),
		answer(m.reviewTransactions))
}

func accountKind(text string) (api.NewAccountKind, error) {
	k := api.NewAccountKind(strings.ToLower(strings.TrimSpace(text)))
	switch k {
	case api.NewAccountKindCash, api.NewAccountKindBank, api.NewAccountKindCreditCard, api.NewAccountKindLoan, api.NewAccountKindInvestment:
		return k, nil
	}
	return "", toolError{fmt.Sprintf("%q is no kind of account: cash, bank, credit_card, loan or investment", text)}
}

// cardSettings merges what was given into a card's settings.
func (n names) cardSettings(cur *api.CardSettings, in *cardIn) (*api.CardSettings, error) {
	out := api.CardSettings{}
	if cur != nil {
		out = *cur
	}
	if in.StatementDay != 0 {
		out.StatementDay = in.StatementDay
	}
	if in.DueDay != 0 {
		out.DueDay = in.DueDay
	}
	if in.DueAfterStatement != nil {
		out.DueAfterStatement = *in.DueAfterStatement
	}
	if err := n.cardLimits(&out, in); err != nil {
		return nil, err
	}
	if in.AutopayFrom != nil {
		out.AutopayAccountId = nil
		if strings.TrimSpace(*in.AutopayFrom) != "" {
			a, err := n.findAccount(*in.AutopayFrom)
			if err != nil {
				return nil, err
			}
			out.AutopayAccountId = &a.Id
		}
	}
	if in.LastFour != nil {
		out.LastFour = nil
		if digits := strings.TrimSpace(*in.LastFour); digits != "" {
			out.LastFour = &digits
		}
	}
	if out.StatementDay == 0 || out.DueDay == 0 {
		return nil, toolError{"a card's settings need statementDay and dueDay"}
	}
	return &out, nil
}

// limitOf is a limit as given: 0 for none.
func limitOf(amount *int64) *int64 {
	if amount == nil || *amount == 0 {
		return nil
	}
	return amount
}

// cardLimits merges the limits given into a card's settings, as the
// accounts page's lines do (ADR-248): creditLimit is the group's total
// while the card is in one, cardLimit then the card's own.
func (n names) cardLimits(out *api.CardSettings, in *cardIn) error {
	if in.LimitGroup != nil {
		name := strings.TrimSpace(*in.LimitGroup)
		if name == "" {
			out.LimitGroupId, out.LimitGroupName, out.GroupLimit = nil, nil, nil
		} else if mate := n.limitGroup(name); mate != nil {
			out.LimitGroupId, out.LimitGroupName, out.GroupLimit = mate.LimitGroupId, mate.LimitGroupName, mate.GroupLimit
		} else {
			// A new group takes over the card's own limit as its total.
			out.LimitGroupId, out.LimitGroupName, out.GroupLimit = new(uuid.New()), &name, out.CreditLimit
			out.CreditLimit = nil
		}
	}
	if out.LimitGroupId == nil {
		if in.RenameLimitGroup != nil {
			return toolError{"the card is in no limitGroup to rename"}
		}
		if in.CardLimit != nil {
			return toolError{"cardLimit is for a card in a limitGroup: give creditLimit"}
		}
		if in.CreditLimit != nil {
			out.CreditLimit = limitOf(in.CreditLimit)
		}
		return nil
	}
	if in.RenameLimitGroup != nil {
		name := strings.TrimSpace(*in.RenameLimitGroup)
		if name == "" {
			return toolError{"a limitGroup needs a name; to take the card out, give an empty limitGroup"}
		}
		out.LimitGroupName = &name
	}
	if in.CreditLimit != nil {
		out.GroupLimit = limitOf(in.CreditLimit)
	}
	if out.GroupLimit == nil {
		return toolError{"a limitGroup needs creditLimit, the total its cards share"}
	}
	if in.CardLimit != nil {
		out.CreditLimit = limitOf(in.CardLimit)
	}
	return nil
}

// limitGroup is the settings of a card in the group of that name, or nil
// when no card is in one.
func (n names) limitGroup(name string) *api.CardSettings {
	for _, a := range n.accounts {
		if c := a.Card; c != nil && c.LimitGroupId != nil && strings.EqualFold(*c.LimitGroupName, name) {
			return c
		}
	}
	return nil
}

// accountUpsert is an existing account as the accounts page sends it back.
func accountUpsert(a api.Account) api.AccountInput {
	return api.AccountInput{
		Id: a.Id, Name: a.Name, Kind: api.NewAccountKind(a.Kind), OnBudget: a.OnBudget, Closed: a.Closed, SortOrder: a.SortOrder,
		OpeningDate: openapiToday(),
	}
}

func (m *mcpCaller) saveAccounts(ctx context.Context, b api.Budget, batch api.AccountBatch) error {
	if batch.Upserts == nil {
		batch.Upserts = []api.AccountInput{}
	}
	if batch.Deletes == nil {
		batch.Deletes = []uuid.UUID{}
	}
	return m.call(ctx, "POST", "/budgets/"+b.Id.String()+"/accounts/batch", nil, batch, nil)
}

// limitGroupOut is the limit a card shares, with the cards sharing it.
type limitGroupOut struct {
	Name  string   `json:"name"`
	Limit int64    `json:"limit"`
	Cards []string `json:"cards"`
}

type accountWithGroup struct {
	api.Account
	LimitGroup *limitGroupOut `json:"limitGroup,omitempty"`
}

// accountsOut are a budget's accounts, each card with the group it shares
// its limit with (ADR-248).
func (m *mcpCaller) accountsOut(ctx context.Context, b api.Budget) ([]accountWithGroup, error) {
	var accounts []api.Account
	if err := m.get(ctx, "/budgets/"+b.Id.String()+"/accounts", nil, &accounts); err != nil {
		return nil, err
	}
	groups := map[uuid.UUID]*limitGroupOut{}
	out := make([]accountWithGroup, 0, len(accounts))
	for _, a := range accounts {
		o := accountWithGroup{Account: a}
		if c := a.Card; c != nil && c.LimitGroupId != nil {
			g := groups[*c.LimitGroupId]
			if g == nil {
				g = &limitGroupOut{Name: *c.LimitGroupName, Limit: *c.GroupLimit}
				groups[*c.LimitGroupId] = g
			}
			g.Cards = append(g.Cards, a.Name)
			o.LimitGroup = g
		}
		out = append(out, o)
	}
	return out, nil
}

// accountOut is an account as list_accounts gives it, read again after a save.
func (m *mcpCaller) accountOut(ctx context.Context, b api.Budget, id uuid.UUID) (any, error) {
	accounts, err := m.accountsOut(ctx, b)
	if err != nil {
		return nil, err
	}
	for _, a := range accounts {
		if a.Id == id {
			return map[string]any{"minorUnits": b.MinorUnits, "account": a}, nil
		}
	}
	return map[string]any{"saved": true}, nil
}

func (m *mcpCaller) addAccount(ctx context.Context, in addAccountIn) (any, error) {
	kind, err := accountKind(in.Kind)
	if err != nil {
		return nil, err
	}
	b, err := m.budget(ctx, in.BudgetID)
	if err != nil {
		return nil, err
	}
	n, err := m.names(ctx, b.Id)
	if err != nil {
		return nil, err
	}
	date, err := parseDate(in.OpeningDate)
	if err != nil {
		return nil, err
	}
	onBudget := kind == api.NewAccountKindCash || kind == api.NewAccountKindBank || kind == api.NewAccountKindCreditCard
	if in.OnBudget != nil && (kind == api.NewAccountKindCash || kind == api.NewAccountKindBank) {
		onBudget = *in.OnBudget
	}
	var last int32
	for _, a := range n.accounts {
		last = max(last, a.SortOrder)
	}
	input := api.AccountInput{
		Id: uuid.New(), Name: strings.TrimSpace(in.Name), Kind: kind, OnBudget: onBudget,
		OpeningBalance: in.OpeningBalance, OpeningDate: date, OpeningBilled: in.OpeningBilled, SortOrder: last + 1,
	}
	if in.Card != nil {
		if kind != api.NewAccountKindCreditCard {
			return nil, toolError{"only a credit card has statement settings"}
		}
		if input.Card, err = n.cardSettings(nil, in.Card); err != nil {
			return nil, err
		}
	}
	if in.Loan != nil {
		if kind != api.NewAccountKindLoan {
			return nil, toolError{"only a loan account has loan terms"}
		}
		terms, err := n.loanTerms(nil, in.Loan)
		if err != nil {
			return nil, err
		}
		input.Loan = &terms
	}
	if err := m.saveAccounts(ctx, b, api.AccountBatch{Upserts: []api.AccountInput{input}}); err != nil {
		return nil, err
	}
	return m.accountOut(ctx, b, input.Id)
}

func (m *mcpCaller) updateAccount(ctx context.Context, in updateAccountIn) (any, error) {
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
	input := accountUpsert(a)
	batch := api.AccountBatch{}
	if in.Name != nil {
		input.Name = strings.TrimSpace(*in.Name)
	}
	if in.Closed != nil {
		input.Closed = *in.Closed
	}
	if in.Card != nil {
		if a.Kind != api.AccountKindCreditCard {
			return nil, toolError{"only a credit card has statement settings"}
		}
		if input.Card, err = n.cardSettings(a.Card, in.Card); err != nil {
			return nil, err
		}
	}
	if in.Position != nil {
		// The accounts in their order, this one moved; every one whose
		// place changes is sent with its new order.
		list := make([]api.Account, 0, len(n.accounts))
		for _, x := range n.accounts {
			if x.Id != a.Id {
				list = append(list, x)
			}
		}
		slices.SortStableFunc(list, func(x, y api.Account) int {
			if x.SortOrder != y.SortOrder {
				return int(x.SortOrder - y.SortOrder)
			}
			return strings.Compare(x.Name, y.Name)
		})
		at := min(max(*in.Position, 1), len(list)+1) - 1
		list = slices.Insert(list, at, a)
		for i, x := range list {
			order := int32(i + 1)
			switch {
			case x.Id == a.Id:
				input.SortOrder = order
			case x.SortOrder != order && x.Kind != api.AccountKindFriend && x.Kind != api.AccountKindSuspense:
				other := accountUpsert(x)
				other.SortOrder = order
				batch.Upserts = append(batch.Upserts, other)
			}
		}
	}
	batch.Upserts = append([]api.AccountInput{input}, batch.Upserts...)
	if err := m.saveAccounts(ctx, b, batch); err != nil {
		return nil, err
	}
	return m.accountOut(ctx, b, a.Id)
}

func (m *mcpCaller) deleteAccounts(ctx context.Context, in accountsIn) (any, error) {
	if len(in.Accounts) == 0 {
		return nil, toolError{"give the accounts to delete"}
	}
	b, err := m.budget(ctx, in.BudgetID)
	if err != nil {
		return nil, err
	}
	n, err := m.names(ctx, b.Id)
	if err != nil {
		return nil, err
	}
	batch := api.AccountBatch{}
	var deleted []string
	for _, text := range in.Accounts {
		a, err := n.findAccount(text)
		if err != nil {
			return nil, err
		}
		batch.Deletes = append(batch.Deletes, a.Id)
		deleted = append(deleted, a.Name)
	}
	if err := m.saveAccounts(ctx, b, batch); err != nil {
		return nil, err
	}
	return map[string]any{"deleted": deleted}, nil
}

func (m *mcpCaller) reviewTransactions(ctx context.Context, in reviewIn) (any, error) {
	if len(in.IDs) == 0 {
		return nil, toolError{"give the ids of the transactions to confirm"}
	}
	b, err := m.budget(ctx, in.BudgetID)
	if err != nil {
		return nil, err
	}
	body := api.TransactionIds{}
	for _, text := range in.IDs {
		id, err := parseID(text, "transaction")
		if err != nil {
			return nil, err
		}
		body.Ids = append(body.Ids, id)
	}
	var out api.Reviewed
	if err := m.call(ctx, "POST", "/budgets/"+b.Id.String()+"/transactions/reviewed", nil, body, &out); err != nil {
		return nil, err
	}
	return map[string]any{"confirmed": out.Reviewed, "note": "ids that needed no review, or still wait for the account that paid (paidFrom of update_transaction), were passed over"}, nil
}
