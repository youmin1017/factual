-- Read-only share links (ADR-134).

-- name: ListShareLinks :many
-- The open links the user made, for groups and for friends.
select id, group_id, friend_id, token_sealed, created_at
  from share_links
 where created_by = $1 and revoked_at is null
 order by created_at desc, id;

-- name: RevokeShareLinksOf :exec
-- Ends the open link of a group, or of the user's splitting with a friend,
-- before a new one replaces it.
update share_links set revoked_at = now()
 where revoked_at is null
   and (group_id = sqlc.narg(group_id)::uuid
        or (created_by = sqlc.arg(created_by)::uuid and friend_id = sqlc.narg(friend_id)::uuid));

-- name: CreateShareLink :exec
insert into share_links (id, token_hash, token_sealed, group_id, friend_id, created_by)
values (sqlc.arg(id), sqlc.arg(token_hash), sqlc.arg(token_sealed), sqlc.narg(group_id), sqlc.narg(friend_id),
        sqlc.arg(created_by));

-- name: RevokeShareLink :execrows
update share_links set revoked_at = now()
 where id = sqlc.arg(id) and created_by = sqlc.arg(created_by) and revoked_at is null;

-- name: GetShareLink :one
-- An open link by its token's hash.
select group_id, friend_id, created_by from share_links where token_hash = $1 and revoked_at is null;

-- name: GetSharedGroup :one
select name, currency from groups where id = $1;
