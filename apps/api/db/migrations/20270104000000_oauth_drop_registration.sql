-- +goose Up
-- OAuth clients are known only by their client ID metadata document
-- (ADR-188): dynamic registration is gone, and with it client secrets.
-- Registered clients are dropped with their codes and authorizations (the
-- foreign keys cascade); their users connect again and are asked to allow
-- the client once more.
delete from oauth_clients where metadata_url is null;

alter table oauth_clients
    drop constraint oauth_clients_metadata,
    drop column secret_hash,
    alter column metadata_url set not null,
    alter column fetched_at set not null;

-- +goose Down
alter table oauth_clients
    alter column fetched_at drop not null,
    alter column metadata_url drop not null,
    add column secret_hash bytea,
    add constraint oauth_clients_metadata check (
        metadata_url is null or (fetched_at is not null and secret_hash is null)
    );
