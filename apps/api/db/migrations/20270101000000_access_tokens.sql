-- +goose Up
-- Personal access tokens for the Claude connector at /api/mcp (ADR-184): a
-- user's named bearer tokens, kept as their SHA-256 as sessions are, shown
-- once when made and revoked by deleting the row.
create table access_tokens (
    id           uuid primary key,
    user_id      uuid not null references users (id) on delete cascade,
    name         text not null check (name <> '' and char_length(name) <= 200),
    token_hash   bytea not null unique,
    created_at   timestamptz not null default now(),
    last_used_at timestamptz
);
create index access_tokens_user on access_tokens (user_id, created_at desc);

-- +goose Down
drop table access_tokens;
