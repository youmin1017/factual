-- +goose Up
-- OAuth clients that prove themselves with a signed JWT (private_key_jwt,
-- RFC 7523, ADR-192), as ChatGPT's metadata document asks: the method its
-- document names, and where its public keys are (a JWKS URL, or the keys
-- in the document itself). Each assertion's jti is kept until it expires,
-- so one is never accepted twice.
alter table oauth_clients
    add column auth_method text not null default 'none'
        check (auth_method in ('none', 'private_key_jwt')),
    add column jwks_uri text,
    add column jwks text,
    add constraint oauth_clients_keys check (
        auth_method = 'none' or jwks_uri is not null or jwks is not null
    );

create table oauth_client_assertions (
    client_id  uuid not null references oauth_clients (id) on delete cascade,
    jti        text not null check (char_length(jti) between 1 and 255),
    expires_at timestamptz not null,
    primary key (client_id, jti)
);

-- +goose Down
drop table oauth_client_assertions;
alter table oauth_clients
    drop constraint oauth_clients_keys,
    drop column jwks,
    drop column jwks_uri,
    drop column auth_method;
