-- +goose Up
-- Setting a placeholder to the person it really is (M16, ADR-153): the
-- registered user or the creator's other placeholder it becomes. Kept on the
-- placeholder's row until every part (its direct expenses with its creator,
-- its place in each group) has moved; the row is then deleted.
alter table users add column becomes uuid references users (id) on delete set null;
create index users_becomes_idx on users (becomes) where becomes is not null;

-- +goose Down
drop index users_becomes_idx;
alter table users drop column becomes;
