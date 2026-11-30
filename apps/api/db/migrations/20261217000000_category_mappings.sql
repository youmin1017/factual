-- +goose Up
-- Each user's category for a shared expense's category hint (ADR-039): the
-- recorder's category path, mapped to one of the user's categories once
-- they recategorized a transaction it generated, per budget.
create table category_mappings (
    budget_id   uuid not null references budgets (id) on delete cascade,
    user_id     uuid not null references users (id) on delete cascade,
    hint        text not null,
    category_id uuid not null,
    primary key (budget_id, user_id, hint),
    foreign key (budget_id, category_id) references categories (budget_id, id) on delete cascade
);

-- +goose Down
drop table category_mappings;
