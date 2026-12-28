-- The notifications a user's phone sent (ADR-242).

-- name: LockPhoneNotifications :exec
-- One upload of a user at a time, so that a repeat finds the first.
select pg_advisory_xact_lock(hashtextextended('phone_notifications:' || sqlc.arg(user_id)::uuid::text, 0));

-- name: RepeatPhoneNotification :one
-- The same notification sent again within moments is counted, not kept twice.
update phone_notifications set times = times + 1
 where id = (select p.id from phone_notifications p
              where p.user_id = sqlc.arg(user_id) and p.app = sqlc.arg(app) and p.title = sqlc.arg(title)
                and p.text = sqlc.arg(text) and p.received_at > sqlc.arg(since)
              order by p.received_at desc
              limit 1)
returning id, received_at, times;

-- name: CreatePhoneNotification :one
insert into phone_notifications (user_id, app, title, text, received_at)
values ($1, $2, $3, $4, $5)
returning id, received_at, times;

-- name: PrunePhoneNotifications :exec
delete from phone_notifications where user_id = $1 and received_at < sqlc.arg(before);

-- name: ListPhoneNotifications :many
-- With the transaction each was recorded on, while the user is still in its
-- budget: the account it paid from, or was paid into, and what moved there.
select p.id, p.app, p.title, p.text, p.received_at, p.times, p.transaction_id,
       t.budget_id, t.date, coalesce(y.name, '')::text as payee,
       coalesce(e.account_id, '00000000-0000-0000-0000-000000000000')::uuid as account_id,
       coalesce(e.amount, 0)::bigint as amount,
       (p.dismissed_at is not null)::boolean as dismissed
  from phone_notifications p
  left join transactions t on t.id = p.transaction_id
        and exists (select 1 from budget_members m where m.budget_id = t.budget_id and m.user_id = p.user_id)
  left join payees y on y.id = t.payee_id
  left join lateral (select x.account_id, sum(x.amount) as amount
                       from entries x where x.transaction_id = t.id
                      group by x.account_id
                      order by sum(x.amount), x.account_id
                      limit 1) e on true
 where p.user_id = sqlc.arg(user_id)
   and case sqlc.arg(show)::text
         when 'waiting'   then p.transaction_id is null and p.dismissed_at is null
         when 'recorded'  then p.transaction_id is not null
         when 'dismissed' then p.transaction_id is null and p.dismissed_at is not null
         else true
       end
   and (sqlc.arg(contains)::text = ''
        or strpos(lower(p.app || E'\n' || p.title || E'\n' || p.text), lower(sqlc.arg(contains)::text)) > 0)
   and (sqlc.narg(before)::timestamptz is null or p.received_at < sqlc.narg(before)::timestamptz)
 order by p.received_at desc, p.id
 limit sqlc.arg(at_most);

-- name: CountWaitingPhoneNotifications :one
select count(*)::integer from phone_notifications
 where user_id = $1 and transaction_id is null and dismissed_at is null;

-- name: ListPhoneNotificationRefs :many
-- The user's own among the ids, and the transaction each is recorded on.
select id, transaction_id from phone_notifications
 where user_id = sqlc.arg(user_id) and id = any(sqlc.arg(ids)::uuid[]);

-- name: RecordPhoneNotifications :execrows
-- Recorded on the transaction, unless another one took them meanwhile.
update phone_notifications set transaction_id = sqlc.arg(transaction_id)::uuid, dismissed_at = null
 where user_id = sqlc.arg(user_id) and id = any(sqlc.arg(ids)::uuid[])
   and (transaction_id is null or transaction_id = sqlc.arg(transaction_id)::uuid);

-- name: DismissPhoneNotifications :exec
update phone_notifications set dismissed_at = coalesce(dismissed_at, sqlc.arg(at)::timestamptz)
 where user_id = sqlc.arg(user_id) and id = any(sqlc.arg(ids)::uuid[]) and transaction_id is null;

-- name: RestorePhoneNotifications :exec
update phone_notifications set dismissed_at = null, transaction_id = null
 where user_id = sqlc.arg(user_id) and id = any(sqlc.arg(ids)::uuid[]);
