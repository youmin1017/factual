package ledger

import (
	"testing"

	"github.com/google/uuid"

	"factual/apps/api/internal/api"
)

func TestPlanPayees(t *testing.T) {
	budget := uuid.New()
	pxmart, pxmart2, seven, unused := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	names := map[uuid.UUID]string{pxmart: "全聯", pxmart2: "全聯福利中心", seven: "7-11", unused: "舊店"}
	sellers := map[uuid.UUID]map[string]bool{pxmart2: {"12345678": true}}
	inUse := map[uuid.UUID]bool{pxmart: true, pxmart2: true, seven: true}
	str := func(s string) *string { return &s }
	// A merge, a forget, a delete and a rename onto a name merged away.
	plan, probs := planPayees(budget, api.PayeeBatch{
		Changes: []api.PayeeChange{
			{Id: pxmart, MergeInto: &pxmart2},
			{Id: pxmart2, Name: str(" 全聯 "), Forget: &[]string{"12345678", "12345678"}},
		},
		Deletes: []uuid.UUID{unused},
	}, names, sellers, inUse)
	if len(probs) > 0 {
		t.Fatalf("problems = %+v", probs)
	}
	if got := plan.merges[pxmart2]; len(got) != 1 || got[0] != pxmart {
		t.Fatalf("merges = %+v", plan.merges)
	}
	if plan.renames[pxmart2] != "全聯" || len(plan.forgets) != 1 || len(plan.deletes) != 1 {
		t.Fatalf("plan = %+v", plan)
	}

	// Two payees may swap names; an unchanged name is no rename.
	plan, probs = planPayees(budget, api.PayeeBatch{
		Changes: []api.PayeeChange{
			{Id: pxmart, Name: str("7-11")},
			{Id: seven, Name: str("全聯")},
			{Id: unused, Name: str("舊店")},
		},
		Deletes: []uuid.UUID{},
	}, names, sellers, inUse)
	if len(probs) > 0 || len(plan.renames) != 2 {
		t.Fatalf("swap: plan = %+v, problems = %+v", plan, probs)
	}

	// Every problem is reported, per payee.
	_, probs = planPayees(budget, api.PayeeBatch{
		Changes: []api.PayeeChange{
			{Id: pxmart, Name: str("7-11")},
			{Id: seven, Forget: &[]string{"99999999"}},
			{Id: unused, Name: str("  ")},
		},
		Deletes: []uuid.UUID{seven, uuid.Nil},
	}, names, sellers, inUse)
	for _, w := range []struct {
		id          uuid.UUID
		field, code string
	}{
		{pxmart, "name", "payee_exists"},
		{seven, "sellers", "not_found"},
		{seven, "", "duplicate_id"},
		{unused, "name", "invalid_payee_name"},
		{uuid.Nil, "", "not_found"},
	} {
		if !hasCode(probs, w.id, w.field, w.code) {
			t.Errorf("%s: no %s:%s in %+v", names[w.id], w.field, w.code, probs)
		}
	}

	// A payee in use cannot be deleted; one cannot be merged into itself,
	// nor into one merged away.
	_, probs = planPayees(budget, api.PayeeBatch{
		Changes: []api.PayeeChange{
			{Id: pxmart2, MergeInto: &pxmart2},
			{Id: seven, MergeInto: &unused},
			{Id: unused, MergeInto: &pxmart2},
		},
		Deletes: []uuid.UUID{pxmart},
	}, names, sellers, inUse)
	if !hasCode(probs, pxmart, "", "payee_in_use") || !hasCode(probs, pxmart2, "mergeInto", "invalid_merge") ||
		!hasCode(probs, seven, "mergeInto", "merge_target_gone") {
		t.Fatalf("problems = %+v", probs)
	}
}

func hasCode(p problems, id uuid.UUID, field, code string) bool {
	for _, x := range p {
		if x.Id == id && x.Field == field && x.Code == code {
			return true
		}
	}
	return false
}
