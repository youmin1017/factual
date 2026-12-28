-- +goose Up
-- Cards of one bank sharing a credit limit (ADR-248): a group of its own,
-- named, with the bank's total limit; a card in a group may still have a
-- limit of its own (credit_cards.credit_limit), which then caps it within
-- the group. No card is in a group yet.
create table credit_limit_groups (
    id           uuid primary key default gen_random_uuid(),
    budget_id    uuid not null references budgets (id) on delete cascade,
    name         text not null check (char_length(name) between 1 and 64),
    credit_limit bigint not null check (credit_limit >= 0),
    unique (budget_id, id),
    unique (budget_id, name)
);

-- A card's budget, so that its group is one of the same budget's: filled in
-- from its account, which it always shares.
alter table credit_cards add column budget_id uuid;
update credit_cards c set budget_id = a.budget_id from accounts a where a.id = c.account_id;
alter table credit_cards alter column budget_id set not null,
    add constraint credit_cards_account_budget_fkey
        foreign key (budget_id, account_id) references accounts (budget_id, id) on delete cascade,
    add column limit_group_id uuid,
    add constraint credit_cards_limit_group_fkey
        foreign key (budget_id, limit_group_id) references credit_limit_groups (budget_id, id)
        on delete set null (limit_group_id);
create index credit_cards_limit_group_idx on credit_cards (limit_group_id) where limit_group_id is not null;

-- +goose Down
alter table credit_cards drop column limit_group_id,
    drop constraint credit_cards_account_budget_fkey,
    drop column budget_id;
drop table credit_limit_groups;
