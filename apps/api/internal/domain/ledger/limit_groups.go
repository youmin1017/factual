package ledger

import (
	"context"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"

	"factual/apps/api/internal/api"
	"factual/apps/api/internal/domain/ledger/internal/db"
	"factual/apps/api/internal/shared/apperr"
)

// Cards of one bank sharing a credit limit (額度群組, ADR-248): a group has
// a name and the limit its cards share. It is saved with the cards in it,
// each naming the whole group, and goes with its last card. What the cards
// can still be charged is worked out in cards.go.

const maxLimitGroupNameLen = 64

// limitGroup is a group as the cards being saved name it.
type limitGroup struct {
	id    uuid.UUID
	name  string
	limit int64
}

// cardSave is a card whose group a save settles: the one its settings
// name, or none when they name none or it is closed or deleted (nil).
type cardSave struct {
	account  uuid.UUID
	settings *api.CardSettings
}

// leaveLimitGroup takes a card out of its group: it keeps its own limit.
func leaveLimitGroup(c *api.CardSettings) {
	c.LimitGroupId, c.LimitGroupName, c.GroupLimit = nil, nil, nil
}

// checkLimitGroups is the groups the cards being saved name. It reports a
// card whose group has no name or limit, is another budget's, is given
// differently by two cards, or takes the name of another group that will
// still have cards after the save.
func (s *Service) checkLimitGroups(ctx context.Context, budgetID uuid.UUID, cards []cardSave, report func(card uuid.UUID, code, message string)) ([]limitGroup, error) {
	var groups []limitGroup
	var ids []uuid.UUID
	named := map[uuid.UUID]limitGroup{}
	by := map[uuid.UUID]uuid.UUID{} // the first card naming each group
	settled := map[uuid.UUID]bool{}
	for _, c := range cards {
		settled[c.account] = true
		if c.settings == nil || c.settings.LimitGroupId == nil {
			continue
		}
		g := limitGroup{id: *c.settings.LimitGroupId}
		if c.settings.LimitGroupName != nil {
			g.name = strings.TrimSpace(*c.settings.LimitGroupName)
		}
		if g.name == "" || utf8.RuneCountInString(g.name) > maxLimitGroupNameLen {
			report(c.account, "invalid_card", "a shared credit limit's name is 1 to 64 characters")
			continue
		}
		if c.settings.GroupLimit == nil || *c.settings.GroupLimit < 0 {
			report(c.account, "invalid_card", "a shared credit limit is an amount, not below zero")
			continue
		}
		g.limit = *c.settings.GroupLimit
		if other, ok := named[g.id]; ok {
			if other != g {
				report(c.account, "limit_group_mismatch", "cards sharing a credit limit give it one name and one limit")
			}
			continue
		}
		named[g.id], by[g.id] = g, c.account
		groups, ids = append(groups, g), append(ids, g.id)
	}
	if len(groups) == 0 {
		return nil, nil
	}

	owners, err := s.q.GetLimitGroupOwners(ctx, ids)
	if err != nil {
		return nil, err
	}
	for _, o := range owners {
		if o.BudgetID != budgetID {
			report(by[o.ID], "not_found", "the shared credit limit is not in this budget")
		}
	}

	// The names the other groups keep: those a card stays in.
	taken := map[string]uuid.UUID{}
	settings, err := s.q.ListCardSettings(ctx, budgetID)
	if err != nil {
		return nil, err
	}
	for _, c := range settings {
		if _, renamed := named[c.LimitGroupID.UUID]; c.LimitGroupID.Valid && !settled[c.AccountID] && !renamed {
			taken[c.LimitGroupName.String] = c.LimitGroupID.UUID
		}
	}
	for _, g := range groups {
		if _, ok := taken[g.name]; ok {
			report(by[g.id], "limit_group_name_taken", "another shared credit limit of the budget has this name")
			continue
		}
		taken[g.name] = g.id
	}
	return groups, nil
}

// checkLimitGroupsOf is checkLimitGroups for one card saved by itself.
func (s *Service) checkLimitGroupsOf(ctx context.Context, budgetID, card uuid.UUID, c *api.CardSettings) ([]limitGroup, error) {
	var problem error
	groups, err := s.checkLimitGroups(ctx, budgetID, []cardSave{{account: card, settings: c}}, func(_ uuid.UUID, code, message string) {
		if problem == nil {
			problem = apperr.BadRequest(code, message)
		}
	})
	if err != nil {
		return nil, err
	}
	return groups, problem
}

// saveLimitGroups writes the groups before the cards that name them. The
// cards being saved or closed leave theirs first, so a group none is in any
// more goes and its name is free; the names left move to placeholders, so
// that two groups can swap theirs.
func saveLimitGroups(ctx context.Context, q *db.Queries, budgetID uuid.UUID, cards []uuid.UUID, groups []limitGroup) error {
	if len(cards) > 0 {
		if err := q.LeaveLimitGroups(ctx, db.LeaveLimitGroupsParams{BudgetID: budgetID, Ids: cards}); err != nil {
			return err
		}
	}
	if err := q.DeleteEmptyLimitGroups(ctx, budgetID); err != nil {
		return err
	}
	for _, g := range groups {
		if err := q.RenameLimitGroup(ctx, db.RenameLimitGroupParams{BudgetID: budgetID, ID: g.id, Name: g.id.String()}); err != nil {
			return err
		}
	}
	for _, g := range groups {
		err := q.UpsertLimitGroup(ctx, db.UpsertLimitGroupParams{ID: g.id, BudgetID: budgetID, Name: g.name, CreditLimit: g.limit})
		if err != nil {
			return err
		}
	}
	return nil
}
