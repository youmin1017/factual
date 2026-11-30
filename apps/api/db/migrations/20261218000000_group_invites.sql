-- +goose Up
-- A registered user added to a group is invited until they accept (M15,
-- ADR-129): pending members are not in the group's expenses and do not see
-- it as theirs. Placeholders and the group's creator are members at once.
alter table group_members add column pending boolean not null default false;

-- +goose Down
alter table group_members drop column pending;
