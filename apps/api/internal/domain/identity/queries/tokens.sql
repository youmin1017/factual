-- name: ListAccessTokens :many
select t.id, t.name, t.created_at, t.last_used_at, t.can_write, t.purpose, t.client_id,
       c.redirect_uris as client_redirect_uris,
       c.metadata_url  as client_metadata_url
  from access_tokens t
  left join oauth_clients c on c.id = t.client_id
 where t.user_id = $1
   and (t.refresh_expires_at is null or t.refresh_expires_at > now())
 order by t.created_at desc, t.id;

-- name: CreateAccessToken :exec
insert into access_tokens (id, user_id, name, token_hash, created_at, can_write, purpose)
values ($1, $2, $3, $4, $5, $6, $7);

-- name: UpdateAccessToken :execrows
-- A phone's token never writes (ADR-241).
update access_tokens set name = $3, can_write = (sqlc.arg(can_write)::boolean and purpose = 'connector')
 where id = $1 and user_id = $2;

-- name: DeleteAccessToken :execrows
delete from access_tokens where id = $1 and user_id = $2;

-- name: AccessTokenIDExists :one
select exists (select 1 from access_tokens where id = $1)::boolean;

-- name: GetAccessTokenByHash :one
select t.id,
       t.user_id,
       t.last_used_at,
       t.can_write,
       t.purpose,
       t.expires_at,
       coalesce(u.username, '')::text       as username,
       u.display_name,
       u.role,
       (u.disabled_at is not null)::boolean as disabled,
       (select members_can_invite from instance_settings)::boolean as members_can_invite
  from access_tokens t
  join users u on u.id = t.user_id
 where t.token_hash = $1;

-- name: TouchAccessToken :exec
update access_tokens set last_used_at = $2 where id = $1;

-- ---------- OAuth (ADR-186)

-- name: GetOAuthClientByURL :one
select * from oauth_clients where metadata_url = $1;

-- name: SaveOAuthClientDocument :one
-- A client's metadata document as last read (ADR-187, ADR-192).
insert into oauth_clients (id, name, redirect_uris, metadata_url, fetched_at, created_at,
                           auth_method, jwks_uri, jwks)
values ($1, $2, $3, $4, $5, $5, $6, $7, $8)
on conflict (metadata_url) do update
   set name = excluded.name, redirect_uris = excluded.redirect_uris, fetched_at = excluded.fetched_at,
       auth_method = excluded.auth_method, jwks_uri = excluded.jwks_uri, jwks = excluded.jwks
returning *;

-- name: UseClientAssertion :execrows
-- A client assertion's jti, taken once (ADR-192); 0 rows: seen before.
insert into oauth_client_assertions (client_id, jti, expires_at)
values ($1, $2, $3)
on conflict do nothing;

-- name: PruneClientAssertions :exec
delete from oauth_client_assertions where expires_at < $1;

-- name: CreateOAuthCode :exec
insert into oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, can_write, expires_at)
values ($1, $2, $3, $4, $5, $6, $7);

-- name: TakeOAuthCode :one
delete from oauth_codes where code_hash = $1
returning client_id, user_id, redirect_uri, code_challenge, can_write, expires_at;

-- name: CreateOAuthGrant :exec
insert into access_tokens (id, user_id, name, token_hash, created_at, can_write,
                           client_id, expires_at, refresh_hash, refresh_expires_at)
values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10);

-- name: GetOAuthGrantByRefresh :one
select t.id, t.user_id, t.client_id, t.can_write, t.refresh_expires_at,
       coalesce(u.username, '')::text       as username,
       (u.disabled_at is not null)::boolean as disabled
  from access_tokens t
  join users u on u.id = t.user_id
 where t.refresh_hash = $1;

-- name: RenewOAuthGrant :execrows
update access_tokens
   set token_hash = $3, expires_at = $4, refresh_hash = $5, refresh_expires_at = $6
 where id = $1 and refresh_hash = $2;

-- name: RevokeOAuthToken :execrows
delete from access_tokens
 where client_id = $1 and (token_hash = $2 or refresh_hash = $2);

-- Codes past their ten minutes, authorizations whose refresh token ran out,
-- and clients read from their metadata document a day ago that were never
-- allowed.

-- name: PruneOAuthCodes :exec
delete from oauth_codes where expires_at < $1;

-- name: PruneOAuthGrants :exec
delete from access_tokens where refresh_expires_at < $1;

-- name: PruneOAuthClients :exec
delete from oauth_clients c
 where c.created_at < $1
   and not exists (select 1 from access_tokens t where t.client_id = c.id)
   and not exists (select 1 from oauth_codes o where o.client_id = c.id);
