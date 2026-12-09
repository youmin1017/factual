-- +goose Up
-- OAuth clients known by a client ID metadata document (ADR-187): the
-- client_id is an https URL whose JSON says the client's name and redirect
-- URIs, so the client is who that site says it is. Such a client is kept as
-- a row as a registered one is, for codes and authorizations to point at,
-- with the URL and when the document was last read (it is read again after
-- ten minutes); it has no secret.
alter table oauth_clients
    add column metadata_url text unique,
    add column fetched_at   timestamptz,
    add constraint oauth_clients_metadata check (
        metadata_url is null or (fetched_at is not null and secret_hash is null)
    );

-- +goose Down
alter table oauth_clients
    drop constraint oauth_clients_metadata,
    drop column fetched_at,
    drop column metadata_url;
