-- +goose Up
-- Instance settings that widen what members may do (ADR-131): one row.
-- members_can_invite grants members the invite permission (join links).
create table instance_settings (
    id                 boolean primary key default true check (id),
    members_can_invite boolean not null default false
);
insert into instance_settings default values;

-- +goose Down
drop table instance_settings;
