-- +goose Up
-- An access token has a purpose (ADR-241): the connector's, at /api/mcp, or
-- a phone's, which can only send the notifications the phone gets and so
-- never writes a budget or belongs to an OAuth client.
alter table access_tokens
    add column purpose text not null default 'connector' check (purpose in ('connector', 'phone')),
    add constraint access_tokens_phone check (purpose = 'connector' or (client_id is null and not can_write));

-- The notifications a user's phone sent (ADR-242), to record transactions
-- from. One is recorded while the transaction made from it exists, set aside
-- when dismissed, and waits otherwise.
create table phone_notifications (
    id             uuid primary key default gen_random_uuid(),
    user_id        uuid not null references users (id) on delete cascade,
    app            text not null default '',
    title          text not null default '',
    text           text not null default '',
    received_at    timestamptz not null,
    times          integer not null default 1, -- sent this often within moments
    transaction_id uuid references transactions (id) on delete set null,
    dismissed_at   timestamptz                 -- the user will not record it
);
create index phone_notifications_user on phone_notifications (user_id, received_at desc);
create index phone_notifications_transaction on phone_notifications (transaction_id) where transaction_id is not null;

-- +goose Down
drop table phone_notifications;
delete from access_tokens where purpose = 'phone';
alter table access_tokens
    drop constraint access_tokens_phone,
    drop column purpose;
