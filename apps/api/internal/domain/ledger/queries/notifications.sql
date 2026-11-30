-- Notifications kept for reading again (M15).

-- name: CreateNotification :exec
insert into notifications (user_id, kind, text) values ($1, $2, $3);

-- name: PruneNotifications :exec
-- Only the newest 200 of a user's are kept.
delete from notifications n
 where n.user_id = $1
   and n.id not in (select id from notifications where user_id = $1 order by created_at desc, id limit 200);

-- name: ListNotifications :many
select id, kind, text, created_at, (read_at is not null)::boolean as read
  from notifications
 where user_id = $1
 order by created_at desc, id
 limit 50;

-- name: CountUnreadNotifications :one
select count(*)::integer from notifications where user_id = $1 and read_at is null;

-- name: MarkNotificationsRead :exec
update notifications set read_at = now() where user_id = $1 and read_at is null;
