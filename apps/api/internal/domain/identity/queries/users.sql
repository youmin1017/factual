-- name: CountLoginUsers :one
-- Users who can log in: with a password or a linked identity. Placeholder
-- members (friends who have not registered) are not counted.
select count(*)
  from users u
 where u.password_hash is not null
    or exists (select 1 from user_identities i where i.user_id = u.id);

-- name: GetUserByUsername :one
select id,
       coalesce(username, '')::text      as username,
       display_name,
       coalesce(email, '')::text         as email,
       coalesce(password_hash, '')::text as password_hash,
       role,
       (disabled_at is not null)::boolean as disabled,
       (select members_can_invite from instance_settings)::boolean as members_can_invite
  from users
 where lower(username) = lower(sqlc.arg(username)::text);

-- name: GetUserByID :one
select id,
       coalesce(username, '')::text      as username,
       display_name,
       coalesce(email, '')::text         as email,
       coalesce(password_hash, '')::text as password_hash,
       role,
       (disabled_at is not null)::boolean as disabled,
       (select members_can_invite from instance_settings)::boolean as members_can_invite
  from users
 where users.id = $1;

-- name: CreateUser :one
-- A user who can log in; without a password, one who registered with a
-- sign-in identity (ADR-132).
insert into users (username, display_name, password_hash, role)
values (sqlc.arg(username)::text, sqlc.arg(display_name), sqlc.narg(password_hash)::text, sqlc.arg(role))
returning id;

-- name: SetUserLastLogin :exec
update users set last_login_at = sqlc.arg(last_login_at)::timestamptz where id = sqlc.arg(id);

-- name: UpdateUserPassword :exec
update users set password_hash = sqlc.arg(password_hash)::text where id = sqlc.arg(id);

-- name: GetPreferences :one
select editor_keymap, amount_grouping, editor_mode from users where id = $1;

-- name: UpdatePreferences :one
-- Only the fields given change; with keymap_version, only while the saved
-- mappings still have that version (the first 16 hex digits of their
-- SHA-256, as keymapVersion works it out, ADR-206): no row when not.
update users
   set editor_keymap = coalesce(sqlc.narg(editor_keymap)::text, editor_keymap),
       amount_grouping = coalesce(sqlc.narg(amount_grouping)::smallint, amount_grouping),
       editor_mode = coalesce(sqlc.narg(editor_mode)::text, editor_mode)
 where id = sqlc.arg(id)
   and (sqlc.narg(keymap_version)::text is null
        or left(encode(sha256(convert_to(editor_keymap, 'UTF8')), 'hex'), 16) = sqlc.narg(keymap_version)::text)
returning editor_keymap, amount_grouping, editor_mode;

-- name: UpdateUserProfile :exec
update users
   set username = sqlc.arg(username)::text, display_name = sqlc.arg(display_name)
 where id = sqlc.arg(id);

-- name: GetInstanceSettings :one
select members_can_invite from instance_settings;

-- name: SetMembersCanInvite :exec
update instance_settings set members_can_invite = $1;
