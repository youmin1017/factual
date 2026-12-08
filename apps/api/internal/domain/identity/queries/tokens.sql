-- name: ListAccessTokens :many
select id, name, created_at, last_used_at
  from access_tokens
 where user_id = $1
 order by created_at desc, id;

-- name: CreateAccessToken :exec
insert into access_tokens (id, user_id, name, token_hash, created_at)
values ($1, $2, $3, $4, $5);

-- name: RenameAccessToken :execrows
update access_tokens set name = $3 where id = $1 and user_id = $2;

-- name: DeleteAccessToken :execrows
delete from access_tokens where id = $1 and user_id = $2;

-- name: AccessTokenIDExists :one
select exists (select 1 from access_tokens where id = $1)::boolean;

-- name: GetAccessTokenByHash :one
select t.id,
       t.user_id,
       t.last_used_at,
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
