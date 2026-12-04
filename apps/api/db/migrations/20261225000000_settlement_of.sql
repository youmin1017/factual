-- +goose Up
-- A settlement may say which expense it repays (ADR-158): typed on the
-- expense's member line as 已還, it is still a settlement of its own, with
-- its date, account and transaction; the link only shows it there.
alter table shared_expenses add column settles uuid references shared_expenses (id) on delete set null
    deferrable initially deferred;  -- the expense may come later in the same batch
alter table shared_expenses add constraint shared_expenses_settles_kind
    check (settles is null or kind = 'settlement');
create index shared_expenses_settles_idx on shared_expenses (settles) where settles is not null;

-- +goose Down
alter table shared_expenses drop column settles;
