-- +goose Up
-- Who may change a shared expense (ADR-128). Each side of a friendship says
-- whether the other may change the expenses it recorded (allow_a: user_a
-- lets user_b); a group's admin sets one rule for the group; an expense
-- keeps who changed it last.
alter table friendships
    add column allow_a boolean not null default false,
    add column allow_b boolean not null default false;
alter table groups add column edit_policy text not null default 'recorder'
    check (edit_policy in ('recorder', 'recorder_admin', 'members'));
alter table shared_expenses add column updated_by uuid references users (id) on delete set null;

-- +goose Down
alter table shared_expenses drop column updated_by;
alter table groups drop column edit_policy;
alter table friendships drop column allow_b, drop column allow_a;
