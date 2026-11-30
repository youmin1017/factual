-- +goose Up
-- Read-only share links of a group's or a friend's splitting (ADR-134): a
-- random token kept by its SHA-256 (and sealed, to copy it again, ADR-135),
-- revocable and replaceable, one open link per group or per (user, friend).
create table share_links (
    id           uuid primary key,
    token_hash   bytea not null unique,
    token_sealed text not null default '',
    group_id     uuid references groups (id) on delete cascade,
    friend_id    uuid references users (id) on delete cascade,
    created_by   uuid not null references users (id) on delete cascade,
    created_at   timestamptz not null default now(),
    revoked_at   timestamptz,
    -- A group's link, or the link of the creator's splitting with a friend.
    check ((group_id is null) <> (friend_id is null))
);
create unique index share_links_group_key on share_links (group_id) where revoked_at is null and group_id is not null;
create unique index share_links_friend_key on share_links (created_by, friend_id) where revoked_at is null and friend_id is not null;

-- +goose Down
drop table share_links;
