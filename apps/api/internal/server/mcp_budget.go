package server

// The connector's tools for the budget's structure (ADR-233): categories
// added, changed (renamed, moved, pooled, archived, labelled, their base
// amount set, reordered) and deleted through the budget page's batch (POST
// .../budget/batch: changing the tree needs `manage`, bases `write`); goals
// saved and deleted through the goals page's batch; payees renamed, merged,
// typed and deleted through the payees page's batch; and a skipped
// occurrence of a schedule brought back (:unskip).

import (
	"context"
	"fmt"
	"net/url"
	"slices"
	"strings"

	"github.com/google/uuid"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"factual/apps/api/internal/api"
)

type addCategoryIn struct {
	BudgetID   string   `json:"budgetId,omitempty" jsonschema:"the budget's id from list_budgets; the caller's default budget when left out"`
	Name       string   `json:"name" jsonschema:"the category's name (no /)"`
	Parent     string   `json:"parent,omitempty" jsonschema:"the parent's path or name; left out for a top-level category (at most three levels; a subcategory takes its parent's kind)"`
	Kind       string   `json:"kind,omitempty" jsonschema:"expense (the default) or income, for a top-level category"`
	Pooled     *bool    `json:"pooled,omitempty" jsonschema:"an expense category whose subcategories share its budget (one envelope); true by default for expense categories"`
	Labels     []string `json:"labels,omitempty" jsonschema:"labels grouping categories across the tree (at most 8)"`
	BaseAmount *int64   `json:"baseAmount,omitempty" jsonschema:"the envelope's base amount per month, its target before schedules and goals"`
	Position   *int     `json:"position,omitempty" jsonschema:"its place among its siblings, from 1; last when left out"`
}

type updateCategoryIn struct {
	BudgetID   string    `json:"budgetId,omitempty" jsonschema:"the budget's id from list_budgets; the caller's default budget when left out"`
	Category   string    `json:"category" jsonschema:"the category's id, path (飲食/外食) or name"`
	Name       *string   `json:"name,omitempty" jsonschema:"a new name"`
	Parent     *string   `json:"parent,omitempty" jsonschema:"move it, with what is under it, under this parent (path or name); empty for the top level"`
	Pooled     *bool     `json:"pooled,omitempty" jsonschema:"whether its subcategories share its budget"`
	Archived   *bool     `json:"archived,omitempty" jsonschema:"archive it (hidden, kept for its history) or bring it back"`
	Labels     *[]string `json:"labels,omitempty" jsonschema:"its labels, replacing the ones it has (empty removes them)"`
	BaseAmount *int64    `json:"baseAmount,omitempty" jsonschema:"the envelope's base amount per month (0 removes it)"`
	Position   *int      `json:"position,omitempty" jsonschema:"its place among its siblings, from 1"`
}

type categoriesIn struct {
	BudgetID   string   `json:"budgetId,omitempty" jsonschema:"the budget's id from list_budgets; the caller's default budget when left out"`
	Categories []string `json:"categories" jsonschema:"the categories' ids, paths or names"`
}

type goalIn struct {
	BudgetID       string  `json:"budgetId,omitempty" jsonschema:"the budget's id from list_budgets; the caller's default budget when left out"`
	Goal           string  `json:"goal,omitempty" jsonschema:"a goal's id or name (list_goals) to change it; left out to make a new one"`
	Name           string  `json:"name,omitempty" jsonschema:"what it is for (needed for a new one)"`
	Category       string  `json:"category,omitempty" jsonschema:"the expense category it saves in, by path or name (needed for a new one); it counts for that category's envelope"`
	Kind           string  `json:"kind,omitempty" jsonschema:"target (目標金額: a total, optionally at most monthlyAmount a month), targetByDate (期限前存到: a total by targetDate), maintain (維持水位: maintainMonths times the average monthly spending) or monthly (每月固定: monthlyAmount every month)"`
	TargetAmount   *int64  `json:"targetAmount,omitempty" jsonschema:"the total, for target and targetByDate"`
	TargetDate     *string `json:"targetDate,omitempty" jsonschema:"YYYY-MM-DD, for targetByDate"`
	MonthlyAmount  *int64  `json:"monthlyAmount,omitempty" jsonschema:"each month's amount for monthly; at most this much a month for target and maintain (0 for no limit)"`
	MaintainMonths *int32  `json:"maintainMonths,omitempty" jsonschema:"months of spending to keep, for maintain"`
	Note           *string `json:"note,omitempty"`
	URL            *string `json:"url,omitempty" jsonschema:"where the thing to buy is sold"`
	WaitUntil      *string `json:"waitUntil,omitempty" jsonschema:"a cooling-off date, YYYY-MM-DD (empty for none): a full goal shows 冷靜中 until then"`
	Achieved       *bool   `json:"achieved,omitempty" jsonschema:"mark it reached (已達成)"`
	Archived       *bool   `json:"archived,omitempty"`
	Priority       *int    `json:"priority,omitempty" jsonschema:"its place in the goals' priority order, from 1 (first funded); last when left out for a new one"`
}

type goalsIn struct {
	BudgetID string   `json:"budgetId,omitempty" jsonschema:"the budget's id from list_budgets; the caller's default budget when left out"`
	Goals    []string `json:"goals" jsonschema:"the goals' ids or names"`
}

type payeeChangeIn struct {
	Payee     string  `json:"payee" jsonschema:"the payee's id or name (list_payees)"`
	Name      *string `json:"name,omitempty" jsonschema:"a new name"`
	Kind      string  `json:"kind,omitempty" jsonschema:"person, business, or auto (left to the guess)"`
	MergeInto string  `json:"mergeInto,omitempty" jsonschema:"another payee (id or name) this one becomes: its transactions, schedules and companies move there and it is deleted"`
}

type savePayeesIn struct {
	BudgetID string          `json:"budgetId,omitempty" jsonschema:"the budget's id from list_budgets; the caller's default budget when left out"`
	Changes  []payeeChangeIn `json:"changes,omitempty"`
	Delete   []string        `json:"delete,omitempty" jsonschema:"payees nothing uses, by id or name, to delete"`
}

func addBudgetTools(srv *mcp.Server, m *mcpCaller) {
	writes := func(name, title, description string, destructive bool) *mcp.Tool {
		return &mcp.Tool{Name: name, Title: title, Description: description, Annotations: &mcp.ToolAnnotations{
			DestructiveHint: &destructive, OpenWorldHint: new(false),
		}}
	}
	mcp.AddTool(srv, writes("add_category", "Add a category",
		"Add a category to a budget's tree, as the budget page does: an expense category (its envelope, 預算) or an income category, at the top or under a parent, with its labels and base amount per month. Only the budget's owner changes categories. Returns the category.", false),
		answer(m.addCategory))
	mcp.AddTool(srv, writes("update_category", "Change a category",
		"Rename a category, move it (with what is under it) under another parent, pool or unpool its subcategories, archive it or bring it back, set its labels, its envelope's base amount per month (目標的基本額) or its place among its siblings. What is left out stays. System categories (期初餘額, 餘額調整) cannot change.", false),
		answer(m.updateCategory))
	mcp.AddTool(srv, writes("delete_categories", "Delete categories",
		"Delete categories nothing was ever recorded in (archive the others with update_category). All are deleted or none.", true),
		answer(m.deleteCategories))
	mcp.AddTool(srv, writes("save_goal", "Make or change a savings goal",
		"Make a savings goal (存錢目標) in an expense category's envelope, or change one: its name, category, kind and amounts, date, note, link, cooling-off date, whether it is reached or archived, and its priority (goals are funded in priority order). What is left out stays. Returns the goal as list_goals gives it.", false),
		answer(m.saveGoal))
	mcp.AddTool(srv, writes("delete_goals", "Delete savings goals",
		"Delete savings goals; the money they saved stays in their envelopes. All are deleted or none.", true),
		answer(m.deleteGoals))
	mcp.AddTool(srv, writes("save_payees", "Rename, merge or delete payees",
		"Tidy a budget's payees (收付款對象), as the payees page saves them, all or none: rename one, say whether it is a person or a business, merge one into another (its transactions, schedules and companies move there), or delete payees nothing uses.", false),
		answer(m.savePayees))
	mcp.AddTool(srv, writes("unskip_occurrence", "Bring back a skipped occurrence",
		"Bring back an occurrence of a schedule that was skipped (skipped in list_schedules), so it posts again, as :unskip does. One autopay payment for several cards comes back whole.", false),
		answer(m.unskipOccurrence))
}

// ---------- categories

func categoryInput(c api.Category) api.CategoryInput {
	labels := slices.Clone(c.Labels)
	if labels == nil {
		labels = []string{}
	}
	return api.CategoryInput{
		Id: c.Id, ParentId: c.ParentId, Name: c.Name, Kind: c.Kind, Pooled: c.Pooled, Archived: c.Archived,
		SortOrder: c.SortOrder, Labels: labels,
	}
}

func (m *mcpCaller) saveBudgetBatch(ctx context.Context, b api.Budget, batch api.BudgetBatch) error {
	if batch.Categories == nil {
		batch.Categories = []api.CategoryInput{}
	}
	if batch.DeleteCategories == nil {
		batch.DeleteCategories = []uuid.UUID{}
	}
	if batch.Allocations == nil {
		batch.Allocations = []api.AllocationChange{}
	}
	if batch.Bases == nil {
		batch.Bases = []api.BaseChange{}
	}
	return m.call(ctx, "POST", "/budgets/"+b.Id.String()+"/budget/batch", nil, batch, nil)
}

// place puts c among the categories of its parent and kind at position
// (from 1; last when nil): c first, then every sibling whose order changes.
func (n names) place(c api.CategoryInput, position *int) []api.CategoryInput {
	var siblings []api.Category
	for _, x := range n.categories {
		if x.Id != c.Id && !x.IsSystem && x.Kind == c.Kind && sameParent(x.ParentId, c.ParentId) {
			siblings = append(siblings, x)
		}
	}
	slices.SortStableFunc(siblings, func(a, b api.Category) int {
		if a.SortOrder != b.SortOrder {
			return int(a.SortOrder - b.SortOrder)
		}
		return strings.Compare(a.Name, b.Name)
	})
	at := len(siblings)
	if position != nil {
		at = min(max(*position, 1), len(siblings)+1) - 1
	}
	out := []api.CategoryInput{c}
	for i := range len(siblings) + 1 {
		order := int32(i + 1)
		switch {
		case i == at:
			out[0].SortOrder = order
		case i < at && siblings[i].SortOrder != order:
			x := categoryInput(siblings[i])
			x.SortOrder = order
			out = append(out, x)
		case i > at && siblings[i-1].SortOrder != order:
			x := categoryInput(siblings[i-1])
			x.SortOrder = order
			out = append(out, x)
		}
	}
	return out
}

func sameParent(a, b *uuid.UUID) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}

func tidyLabels(labels []string) []string {
	out := []string{}
	for _, l := range labels {
		if l = strings.TrimSpace(l); l != "" && !slices.Contains(out, l) {
			out = append(out, l)
		}
	}
	return out
}

func (m *mcpCaller) categoryOut(ctx context.Context, b api.Budget, id uuid.UUID) (any, error) {
	n, err := m.names(ctx, b.Id)
	if err != nil {
		return nil, err
	}
	c, ok := n.categories[id]
	if !ok {
		return map[string]any{"saved": true}, nil
	}
	return categoryOut{
		ID: id, Name: c.Name, Path: n.path(&id), Kind: string(c.Kind), ParentID: c.ParentId,
		Pooled: c.Pooled, Archived: c.Archived, System: c.IsSystem, Labels: c.Labels, Base: c.BudgetBase,
	}, nil
}

func (m *mcpCaller) addCategory(ctx context.Context, in addCategoryIn) (any, error) {
	b, err := m.budget(ctx, in.BudgetID)
	if err != nil {
		return nil, err
	}
	n, err := m.names(ctx, b.Id)
	if err != nil {
		return nil, err
	}
	c := api.CategoryInput{Id: uuid.New(), Name: strings.TrimSpace(in.Name), Kind: api.CategoryKindExpense, Labels: tidyLabels(in.Labels)}
	switch strings.TrimSpace(in.Kind) {
	case "", "expense":
	case "income":
		c.Kind = api.CategoryKindIncome
	default:
		return nil, toolError{"kind is expense or income"}
	}
	if strings.TrimSpace(in.Parent) != "" {
		p, err := findCategory(n, in.Parent)
		if err != nil {
			return nil, err
		}
		c.ParentId = &p
		c.Kind = n.categories[p].Kind
	}
	c.Pooled = c.Kind == api.CategoryKindExpense
	if in.Pooled != nil && c.Kind == api.CategoryKindExpense {
		c.Pooled = *in.Pooled
	}
	batch := api.BudgetBatch{Categories: n.place(c, in.Position)}
	if in.BaseAmount != nil {
		batch.Bases = []api.BaseChange{{CategoryId: c.Id, Amount: *in.BaseAmount}}
	}
	if err := m.saveBudgetBatch(ctx, b, batch); err != nil {
		return nil, err
	}
	return m.categoryOut(ctx, b, c.Id)
}

func (m *mcpCaller) updateCategory(ctx context.Context, in updateCategoryIn) (any, error) {
	b, err := m.budget(ctx, in.BudgetID)
	if err != nil {
		return nil, err
	}
	n, err := m.names(ctx, b.Id)
	if err != nil {
		return nil, err
	}
	id, err := findCategory(n, in.Category)
	if err != nil {
		return nil, err
	}
	cur := n.categories[id]
	c := categoryInput(cur)
	tree := in.Name != nil || in.Parent != nil || in.Pooled != nil || in.Archived != nil || in.Labels != nil || in.Position != nil
	if in.Name != nil {
		c.Name = strings.TrimSpace(*in.Name)
	}
	if in.Pooled != nil {
		c.Pooled = *in.Pooled
	}
	if in.Archived != nil {
		c.Archived = *in.Archived
	}
	if in.Labels != nil {
		c.Labels = tidyLabels(*in.Labels)
	}
	position := in.Position
	if in.Parent != nil {
		c.ParentId = nil
		if strings.TrimSpace(*in.Parent) != "" {
			p, err := findCategory(n, *in.Parent)
			if err != nil {
				return nil, err
			}
			if n.categories[p].Kind != cur.Kind {
				return nil, toolError{"a category moves only under a parent of its kind"}
			}
			c.ParentId = &p
		}
	}
	batch := api.BudgetBatch{}
	if tree {
		if in.Parent != nil || position != nil {
			batch.Categories = n.place(c, position)
		} else {
			batch.Categories = []api.CategoryInput{c}
		}
	}
	if in.BaseAmount != nil {
		batch.Bases = []api.BaseChange{{CategoryId: id, Amount: *in.BaseAmount}}
	}
	if !tree && in.BaseAmount == nil {
		return nil, toolError{"say what to change"}
	}
	if err := m.saveBudgetBatch(ctx, b, batch); err != nil {
		return nil, err
	}
	return m.categoryOut(ctx, b, id)
}

func (m *mcpCaller) deleteCategories(ctx context.Context, in categoriesIn) (any, error) {
	if len(in.Categories) == 0 {
		return nil, toolError{"give the categories to delete"}
	}
	b, err := m.budget(ctx, in.BudgetID)
	if err != nil {
		return nil, err
	}
	n, err := m.names(ctx, b.Id)
	if err != nil {
		return nil, err
	}
	batch := api.BudgetBatch{}
	var deleted []string
	for _, text := range in.Categories {
		id, err := findCategory(n, text)
		if err != nil {
			return nil, err
		}
		batch.DeleteCategories = append(batch.DeleteCategories, id)
		deleted = append(deleted, n.path(&id))
	}
	if err := m.saveBudgetBatch(ctx, b, batch); err != nil {
		return nil, err
	}
	return map[string]any{"deleted": deleted}, nil
}

// ---------- goals

func goalInput(g api.Goal) api.GoalInput {
	return api.GoalInput{
		Id: g.Id, CategoryId: g.CategoryId, Name: g.Name, Kind: g.Kind, TargetAmount: g.TargetAmount, TargetDate: g.TargetDate,
		MonthlyAmount: g.MonthlyAmount, MaintainMonths: g.MaintainMonths, Note: g.Note, Url: g.Url, WaitUntil: g.WaitUntil,
		Achieved: g.Achieved, Archived: g.Archived, SortOrder: g.SortOrder,
	}
}

func findGoal(goals []api.Goal, text string) (api.Goal, error) {
	text = strings.TrimSpace(text)
	var found []api.Goal
	for _, g := range goals {
		if g.Id.String() == text {
			return g, nil
		}
		if strings.EqualFold(g.Name, text) {
			found = append(found, g)
		}
	}
	switch len(found) {
	case 1:
		return found[0], nil
	case 0:
		return api.Goal{}, toolError{fmt.Sprintf("no goal is called %q: call list_goals", text)}
	}
	return api.Goal{}, toolError{fmt.Sprintf("%d goals are called %q: give the id", len(found), text)}
}

func (m *mcpCaller) goalList(ctx context.Context, b api.Budget) (api.GoalList, error) {
	var list api.GoalList
	return list, m.get(ctx, "/budgets/"+b.Id.String()+"/goals", nil, &list)
}

func (m *mcpCaller) saveGoals(ctx context.Context, b api.Budget, batch api.GoalBatch) error {
	if batch.Upserts == nil {
		batch.Upserts = []api.GoalInput{}
	}
	if batch.Deletes == nil {
		batch.Deletes = []uuid.UUID{}
	}
	return m.call(ctx, "POST", "/budgets/"+b.Id.String()+"/goals/batch", nil, batch, nil)
}

func optionalDate(text string) (*openapi_types.Date, error) {
	if strings.TrimSpace(text) == "" {
		return nil, nil
	}
	d, err := parseDate(text)
	return &d, err
}

func positive(v *int64) *int64 {
	if v == nil || *v == 0 {
		return nil
	}
	return v
}

func (m *mcpCaller) saveGoal(ctx context.Context, in goalIn) (any, error) {
	b, err := m.budget(ctx, in.BudgetID)
	if err != nil {
		return nil, err
	}
	list, err := m.goalList(ctx, b)
	if err != nil {
		return nil, err
	}
	n, err := m.names(ctx, b.Id)
	if err != nil {
		return nil, err
	}
	var g api.GoalInput
	if strings.TrimSpace(in.Goal) != "" {
		cur, err := findGoal(list.Goals, in.Goal)
		if err != nil {
			return nil, err
		}
		g = goalInput(cur)
	} else {
		if strings.TrimSpace(in.Name) == "" || strings.TrimSpace(in.Category) == "" {
			return nil, toolError{"a new goal needs its name and category"}
		}
		g = api.GoalInput{Id: uuid.New(), Kind: api.Target}
	}
	if strings.TrimSpace(in.Name) != "" {
		g.Name = strings.TrimSpace(in.Name)
	}
	if strings.TrimSpace(in.Category) != "" {
		if g.CategoryId, err = findCategory(n, in.Category); err != nil {
			return nil, err
		}
	}
	if k := strings.TrimSpace(in.Kind); k != "" {
		switch api.GoalKind(k) {
		case api.Target, api.TargetByDate, api.Maintain, api.Monthly:
			g.Kind = api.GoalKind(k)
		default:
			return nil, toolError{"kind is target, targetByDate, maintain or monthly"}
		}
	}
	if in.TargetAmount != nil {
		g.TargetAmount = positive(in.TargetAmount)
	}
	if in.MonthlyAmount != nil {
		g.MonthlyAmount = positive(in.MonthlyAmount)
	}
	if in.MaintainMonths != nil {
		g.MaintainMonths = in.MaintainMonths
		if *in.MaintainMonths == 0 {
			g.MaintainMonths = nil
		}
	}
	if in.TargetDate != nil {
		if g.TargetDate, err = optionalDate(*in.TargetDate); err != nil {
			return nil, err
		}
	}
	if in.WaitUntil != nil {
		if g.WaitUntil, err = optionalDate(*in.WaitUntil); err != nil {
			return nil, err
		}
	}
	if in.Note != nil {
		g.Note = strings.TrimSpace(*in.Note)
	}
	if in.URL != nil {
		g.Url = strings.TrimSpace(*in.URL)
	}
	if in.Achieved != nil {
		g.Achieved = *in.Achieved
	}
	if in.Archived != nil {
		g.Archived = *in.Archived
	}
	// The goals in priority order with this one in its place; every one
	// whose order changes is sent.
	others := make([]api.Goal, 0, len(list.Goals))
	for _, x := range list.Goals {
		if x.Id != g.Id {
			others = append(others, x)
		}
	}
	slices.SortStableFunc(others, func(a, b api.Goal) int { return int(a.SortOrder - b.SortOrder) })
	at := -1
	if in.Priority != nil {
		at = min(max(*in.Priority, 1), len(others)+1) - 1
	} else if strings.TrimSpace(in.Goal) == "" {
		at = len(others)
	}
	batch := api.GoalBatch{Upserts: []api.GoalInput{g}}
	if at >= 0 {
		for i := range len(others) + 1 {
			order := int32(i + 1)
			switch {
			case i == at:
				batch.Upserts[0].SortOrder = order
			case i < at && others[i].SortOrder != order:
				x := goalInput(others[i])
				x.SortOrder = order
				batch.Upserts = append(batch.Upserts, x)
			case i > at && others[i-1].SortOrder != order:
				x := goalInput(others[i-1])
				x.SortOrder = order
				batch.Upserts = append(batch.Upserts, x)
			}
		}
	}
	if err := m.saveGoals(ctx, b, batch); err != nil {
		return nil, err
	}
	after, err := m.goalList(ctx, b)
	if err != nil {
		return nil, err
	}
	for _, x := range after.Goals {
		if x.Id == g.Id {
			return map[string]any{"minorUnits": b.MinorUnits, "goal": x, "category": n.path(&x.CategoryId)}, nil
		}
	}
	return map[string]any{"saved": true, "id": g.Id}, nil
}

func (m *mcpCaller) deleteGoals(ctx context.Context, in goalsIn) (any, error) {
	if len(in.Goals) == 0 {
		return nil, toolError{"give the goals to delete"}
	}
	b, err := m.budget(ctx, in.BudgetID)
	if err != nil {
		return nil, err
	}
	list, err := m.goalList(ctx, b)
	if err != nil {
		return nil, err
	}
	batch := api.GoalBatch{}
	var deleted []string
	for _, text := range in.Goals {
		g, err := findGoal(list.Goals, text)
		if err != nil {
			return nil, err
		}
		batch.Deletes = append(batch.Deletes, g.Id)
		deleted = append(deleted, g.Name)
	}
	if err := m.saveGoals(ctx, b, batch); err != nil {
		return nil, err
	}
	return map[string]any{"deleted": deleted}, nil
}

// ---------- payees

func findPayee(payees []api.Payee, text string) (api.Payee, error) {
	text = strings.TrimSpace(text)
	for _, p := range payees {
		if p.Id.String() == text {
			return p, nil
		}
	}
	for _, p := range payees {
		if strings.EqualFold(p.Name, text) {
			return p, nil
		}
	}
	return api.Payee{}, toolError{fmt.Sprintf("no payee is called %q: call list_payees", text)}
}

func (m *mcpCaller) savePayees(ctx context.Context, in savePayeesIn) (any, error) {
	if len(in.Changes) == 0 && len(in.Delete) == 0 {
		return nil, toolError{"give changes or payees to delete"}
	}
	b, err := m.budget(ctx, in.BudgetID)
	if err != nil {
		return nil, err
	}
	var payees []api.Payee
	if err := m.get(ctx, "/budgets/"+b.Id.String()+"/payees", nil, &payees); err != nil {
		return nil, err
	}
	batch := api.PayeeBatch{Changes: []api.PayeeChange{}, Deletes: []uuid.UUID{}}
	for _, c := range in.Changes {
		p, err := findPayee(payees, c.Payee)
		if err != nil {
			return nil, err
		}
		change := api.PayeeChange{Id: p.Id}
		if c.Name != nil {
			name := strings.TrimSpace(*c.Name)
			change.Name = &name
		}
		switch k := strings.TrimSpace(c.Kind); k {
		case "":
		case "person", "business", "auto":
			kind := api.PayeeChangeKind(k)
			change.Kind = &kind
		default:
			return nil, toolError{"kind is person, business or auto"}
		}
		if strings.TrimSpace(c.MergeInto) != "" {
			into, err := findPayee(payees, c.MergeInto)
			if err != nil {
				return nil, err
			}
			if into.Id == p.Id {
				return nil, toolError{"a payee is merged into another"}
			}
			change.MergeInto = &into.Id
		}
		batch.Changes = append(batch.Changes, change)
	}
	for _, text := range in.Delete {
		p, err := findPayee(payees, text)
		if err != nil {
			return nil, err
		}
		batch.Deletes = append(batch.Deletes, p.Id)
	}
	var out api.PayeeBatchSaved
	if err := m.call(ctx, "POST", "/budgets/"+b.Id.String()+"/payees/batch", nil, batch, &out); err != nil {
		return nil, err
	}
	return out, nil
}

// ---------- schedules

func (m *mcpCaller) unskipOccurrence(ctx context.Context, in occurrenceIn) (any, error) {
	path, ref, err := m.occurrence(ctx, in)
	if err != nil {
		return nil, err
	}
	if err := m.call(ctx, "DELETE", path+"/skips/"+ref.Occurrence.String(), url.Values{"together": {"true"}}, nil, nil); err != nil {
		return nil, err
	}
	return map[string]any{"restored": ref.Occurrence.String()}, nil
}
