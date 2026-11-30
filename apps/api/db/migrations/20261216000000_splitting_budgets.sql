-- +goose Up
-- Which budget each side of a friendship and each group membership is
-- recorded in (ADR-129): null is the user's default budget, so nothing
-- existing moves.
alter table friendships
    add column budget_a uuid references budgets (id) on delete set null,
    add column budget_b uuid references budgets (id) on delete set null;
alter table group_members add column budget_id uuid references budgets (id) on delete set null;

-- +goose Down
alter table group_members drop column budget_id;
alter table friendships drop column budget_b, drop column budget_a;
