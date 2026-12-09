-- +goose Up
-- The Claude connector writes and signs in with OAuth (ADR-185, ADR-186).
--
-- A token says whether it may write (record transactions, allocate, add
-- shared expenses); the tokens made before could only read and keep that.
-- An OAuth authorization is a row of access_tokens as well, with the client
-- it was given to: its access token expires within the hour and is renewed
-- with its refresh token, both kept as their SHA-256 and both replaced at
-- each renewal; revoking it is deleting the row, as for a personal token.
create table oauth_clients (
    id            uuid primary key,
    name          text not null check (char_length(name) <= 200),
    redirect_uris text[] not null check (cardinality(redirect_uris) between 1 and 10),
    -- Null for a public client (token_endpoint_auth_method none).
    secret_hash   bytea,
    created_at    timestamptz not null default now()
);

alter table access_tokens
    add column can_write          boolean not null default false,
    add column client_id          uuid references oauth_clients (id) on delete cascade,
    add column expires_at         timestamptz,
    add column refresh_hash       bytea unique,
    add column refresh_expires_at timestamptz,
    add constraint access_tokens_oauth check (
        (client_id is null and expires_at is null and refresh_hash is null and refresh_expires_at is null)
        or (client_id is not null and expires_at is not null and refresh_hash is not null and refresh_expires_at is not null)
    );

-- An authorization code: made when the user allows a client on the consent
-- page, used once (deleted) within ten minutes, bound to the client, the
-- redirect URI, the PKCE challenge (S256) and what was allowed.
create table oauth_codes (
    code_hash      bytea primary key,
    client_id      uuid not null references oauth_clients (id) on delete cascade,
    user_id        uuid not null references users (id) on delete cascade,
    redirect_uri   text not null,
    code_challenge text not null,
    can_write      boolean not null,
    expires_at     timestamptz not null
);

-- +goose Down
drop table oauth_codes;
alter table access_tokens
    drop constraint access_tokens_oauth,
    drop column refresh_expires_at,
    drop column refresh_hash,
    drop column expires_at,
    drop column client_id,
    drop column can_write;
drop table oauth_clients;
