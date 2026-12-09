-- Friends and shared expenses (M12, ADR-103..106). A direct shared expense
-- (no group) is between the two users in its shares; both always have a
-- share row, the payer of a settlement with zero.

-- name: GetSplittingBudget :one
-- The user's default budget, which receives their side of shared expenses
-- (ADR-018), and their role in it.
select b.id, b.currency, m.role
  from users u
  join budgets b on b.id = u.default_budget_id
  join budget_members m on m.budget_id = b.id and m.user_id = u.id
 where u.id = $1;

-- name: ListFriends :many
select f.id, f.display_name, (f.username is null)::boolean as placeholder, f.created_by,
       b.id as budget_id, a.id as account_id,
       -- ADR-128: whether the caller lets the friend change what the caller
       -- recorded, and whether the friend lets the caller.
       (case when fs.user_a = me.id then fs.allow_a else fs.allow_b end)::boolean as i_allow,
       (case when fs.user_a = me.id then fs.allow_b else fs.allow_a end)::boolean as allows_me,
       coalesce(ab.balance, 0)::bigint as balance,
       (select count(*)
          from shared_expenses se
         where se.group_id is null and se.deleted_at is null
           and exists (select 1 from shared_expense_shares s where s.expense_id = se.id and s.user_id = me.id)
           and exists (select 1 from shared_expense_shares s where s.expense_id = se.id and s.user_id = f.id)
       )::integer as expense_count
  from users me
  join friendships fs on (fs.user_a = me.id or fs.user_b = me.id) and fs.status = 'accepted'
  join users f on f.id = case when fs.user_a = me.id then fs.user_b else fs.user_a end
  -- The caller's side's budget (ADR-129), or their default budget.
  left join budgets b on b.id = coalesce(case when fs.user_a = me.id then fs.budget_a else fs.budget_b end,
                                         me.default_budget_id)
  left join accounts a on a.budget_id = b.id and a.friend_user_id = f.id
  left join account_balances ab on ab.account_id = a.id
 where me.id = sqlc.arg(user_id)
   and (sqlc.narg(friend_id)::uuid is null or f.id = sqlc.narg(friend_id)::uuid)
 order by f.display_name, f.id;

-- name: CreatePlaceholder :one
insert into users (display_name, created_by) values ($1, $2) returning id;

-- name: CreateFriendship :exec
-- A placeholder cannot answer a request, so the friendship starts accepted
-- (ADR-104). user_a < user_b.
insert into friendships (user_a, user_b, status, requested_by)
values (least(sqlc.arg(user_id)::uuid, sqlc.arg(friend_id)::uuid),
        greatest(sqlc.arg(user_id)::uuid, sqlc.arg(friend_id)::uuid), 'accepted', sqlc.arg(user_id)::uuid);

-- name: CreateFriendAccount :one
insert into accounts (budget_id, name, kind, on_budget, friend_user_id, sort_order)
values ($1, $2, 'friend', true, $3,
        coalesce((select max(sort_order) + 1 from accounts where budget_id = $1), 0))
returning id;

-- name: RenamePlaceholder :execrows
update users set display_name = sqlc.arg(display_name)
 where id = sqlc.arg(id) and username is null and created_by = sqlc.arg(created_by);

-- name: RenameFriendAccount :exec
update accounts set name = sqlc.arg(name)
 where budget_id = sqlc.arg(budget_id) and friend_user_id = sqlc.arg(friend_user_id);

-- name: PurgeDeletedExpensesWith :exec
-- Deleted direct expenses between the two, so that the friend can be removed.
delete from shared_expenses se
 where se.group_id is null and se.deleted_at is not null
   and exists (select 1 from shared_expense_shares s where s.expense_id = se.id and s.user_id = sqlc.arg(user_id))
   and exists (select 1 from shared_expense_shares s where s.expense_id = se.id and s.user_id = sqlc.arg(friend_id));

-- name: DeleteFriendAccount :exec
delete from accounts where budget_id = sqlc.arg(budget_id) and friend_user_id = sqlc.arg(friend_user_id);

-- name: DeleteEmptyFriendAccounts :exec
-- The user's friend accounts for someone who stays only a group member
-- (ADR-193), in every budget of theirs, unless something is kept in them.
delete from accounts a
 where a.friend_user_id = sqlc.arg(friend_id)::uuid and a.kind = 'friend'
   and a.budget_id in (select m.budget_id from budget_members m where m.user_id = sqlc.arg(user_id)::uuid)
   and not exists (select 1 from entries e where e.account_id = a.id)
   and not exists (select 1 from schedule_entries e where e.account_id = a.id)
   and not exists (select 1 from goals g where g.linked_account_id = a.id);

-- name: DeleteOrphanPlaceholderLinks :exec
-- The claim links of the user's placeholders that nothing refers to any
-- more (ADR-193), before they go.
delete from links l
 using users u
 where l.user_id = u.id and l.purpose = 'claim'
   and u.created_by = sqlc.arg(created_by)::uuid and u.username is null
   and not exists (select 1 from friendships f where f.user_a = u.id or f.user_b = u.id)
   and not exists (select 1 from group_members gm where gm.user_id = u.id)
   and not exists (select 1 from shared_expense_payers p where p.user_id = u.id)
   and not exists (select 1 from shared_expense_shares s where s.user_id = u.id)
   and not exists (select 1 from accounts a where a.friend_user_id = u.id);

-- name: DeleteOrphanPlaceholders :exec
-- The user's placeholders that are no one's friend, in no group and in no
-- expense or account any more (ADR-193): a person exists while they are in
-- one of those.
delete from users u
 where u.created_by = sqlc.arg(created_by)::uuid and u.username is null
   and not exists (select 1 from friendships f where f.user_a = u.id or f.user_b = u.id)
   and not exists (select 1 from group_members gm where gm.user_id = u.id)
   and not exists (select 1 from shared_expense_payers p where p.user_id = u.id)
   and not exists (select 1 from shared_expense_shares s where s.user_id = u.id)
   and not exists (select 1 from accounts a where a.friend_user_id = u.id)
   and not exists (select 1 from links l where l.user_id = u.id);

-- name: CountOtherFriendships :one
-- How many users besides its creator have the placeholder as a friend
-- (ADR-193: group members befriend the same person).
select count(*)::integer
  from friendships f
 where (f.user_a = sqlc.arg(id)::uuid or f.user_b = sqlc.arg(id)::uuid)
   and f.user_a <> sqlc.arg(creator)::uuid and f.user_b <> sqlc.arg(creator)::uuid;

-- name: DeleteFriendship :exec
delete from friendships
 where user_a = least(sqlc.arg(user_id)::uuid, sqlc.arg(friend_id)::uuid)
   and user_b = greatest(sqlc.arg(user_id)::uuid, sqlc.arg(friend_id)::uuid);

-- name: DeletePlaceholder :exec
delete from users where id = sqlc.arg(id) and username is null and created_by = sqlc.arg(created_by);

-- name: ListFriendExpenses :many
select se.id, se.kind, se.date, se.description, se.payee, se.note, se.currency, se.total_amount,
       se.orig_currency, se.orig_amount, se.fx_rate, se.split_method, se.created_by, se.updated_by, se.settles
  from shared_expenses se
 where se.group_id is null and se.deleted_at is null
   and exists (select 1 from shared_expense_shares s where s.expense_id = se.id and s.user_id = sqlc.arg(user_id))
   and exists (select 1 from shared_expense_shares s where s.expense_id = se.id and s.user_id = sqlc.arg(friend_id))
 order by se.date, se.created_at, se.id;

-- name: ListExpensePayers :many
select expense_id, user_id, amount
  from shared_expense_payers
 where expense_id = any(sqlc.arg(ids)::uuid[])
 order by expense_id, user_id;

-- name: ListExpenseShares :many
select expense_id, user_id, amount, weight
  from shared_expense_shares
 where expense_id = any(sqlc.arg(ids)::uuid[])
 order by expense_id, user_id;

-- name: ListMySharedEntries :many
-- The entries of the transactions the expenses generated in the budget.
select t.id as transaction_id, t.shared_expense_id, e.account_id, e.category_id, e.amount, e.cleared,
       a.kind as account_kind
  from transactions t
  join entries e on e.transaction_id = t.id
  join accounts a on a.id = e.account_id
 where t.budget_id = sqlc.arg(budget_id) and t.shared_expense_id = any(sqlc.arg(ids)::uuid[])
 order by t.id, e.amount, e.id;

-- name: GetExpenseHeads :many
-- What the batch needs to know about expenses that already exist.
select se.id, se.created_by, se.group_id, (se.deleted_at is not null)::boolean as deleted, se.kind,
       exists (select 1 from shared_expense_shares s where s.expense_id = se.id and s.user_id = sqlc.arg(user_id))::boolean as with_user,
       exists (select 1 from shared_expense_shares s where s.expense_id = se.id and s.user_id = sqlc.arg(friend_id))::boolean as with_friend
  from shared_expenses se
 where se.id = any(sqlc.arg(ids)::uuid[]);

-- name: UpsertSharedExpense :exec
-- The caller has checked that an existing id is theirs and in the same
-- group (or direct); the group is set only when the expense is created.
-- created_at is the clock's, not the transaction's start, so that the
-- expenses of one batch keep the order they were sent in (lines on the same
-- date are listed by it).
insert into shared_expenses (id, kind, group_id, date, description, payee, note, currency, total_amount,
                             orig_currency, orig_amount, fx_rate, split_method, category_hint, settles, created_by, created_at)
values (sqlc.arg(id), sqlc.arg(kind), sqlc.narg(group_id), sqlc.arg(date), sqlc.arg(description), sqlc.arg(payee), sqlc.arg(note),
        sqlc.arg(currency), sqlc.arg(total_amount), sqlc.narg(orig_currency), sqlc.narg(orig_amount),
        sqlc.narg(fx_rate), sqlc.arg(split_method), sqlc.narg(category_hint), sqlc.narg(settles), sqlc.arg(created_by),
        clock_timestamp())
on conflict (id) do update
   set kind = excluded.kind, date = excluded.date, description = excluded.description, payee = excluded.payee, note = excluded.note,
       total_amount = excluded.total_amount, orig_currency = excluded.orig_currency,
       orig_amount = excluded.orig_amount, fx_rate = excluded.fx_rate, split_method = excluded.split_method,
       category_hint = excluded.category_hint, settles = excluded.settles, updated_by = excluded.created_by, updated_at = now()
 where shared_expenses.deleted_at is null;

-- name: DeleteExpensePayers :exec
delete from shared_expense_payers where expense_id = $1;

-- name: DeleteExpenseShares :exec
delete from shared_expense_shares where expense_id = $1;

-- name: CreateExpensePayer :exec
insert into shared_expense_payers (expense_id, user_id, amount) values ($1, $2, $3);

-- name: CreateExpenseShare :exec
insert into shared_expense_shares (expense_id, user_id, amount, weight) values ($1, $2, $3, $4);

-- name: SoftDeleteSharedExpense :execrows
-- The caller may (ADR-128: checked before); they are who changed it last.
update shared_expenses set deleted_at = now(), updated_at = now(), updated_by = sqlc.arg(updated_by)
 where id = sqlc.arg(id) and deleted_at is null;

-- name: GetSharedTransaction :one
select id from transactions where budget_id = $1 and shared_expense_id = $2;

-- name: CreateSharedTransaction :one
insert into transactions (budget_id, date, payee_id, note, shared_expense_id, created_by, needs_review)
values (sqlc.arg(budget_id), sqlc.arg(date), sqlc.narg(payee_id), sqlc.arg(note), sqlc.arg(shared_expense_id),
        sqlc.arg(created_by), sqlc.arg(needs_review))
returning id;

-- name: UpdateSharedTransaction :exec
update transactions
   set date = sqlc.arg(date), payee_id = sqlc.narg(payee_id), note = sqlc.arg(note),
       needs_review = sqlc.arg(needs_review), updated_at = now()
 where budget_id = sqlc.arg(budget_id) and id = sqlc.arg(id);

-- name: ListEntryCleared :many
select account_id, (category_id is null)::boolean as uncategorized, cleared
  from entries
 where transaction_id = $1;

-- name: DeleteSharedTransaction :exec
delete from transactions where budget_id = $1 and shared_expense_id = $2;

-- name: CreatePlaceholderWithID :exec
-- A new friend of the 分帳 page, keyed by the id the client chose.
insert into users (id, display_name, created_by) values ($1, $2, $3);

-- name: ListClaimLinks :many
-- The open links the user made for their placeholders to claim (ADR-132).
select l.id, l.user_id, l.token_sealed, l.expires_at
  from links l
 where l.created_by = sqlc.arg(created_by) and l.purpose = 'claim'
   and l.used_at is null and l.revoked_at is null and l.expires_at > sqlc.arg(now)::timestamptz
 order by l.created_at desc, l.id;

-- name: CreateClaimLink :exec
insert into links (id, token_hash, token_sealed, purpose, user_id, note, created_by, expires_at, created_at)
values (sqlc.arg(id), sqlc.arg(token_hash), sqlc.arg(token_sealed), 'claim', sqlc.arg(user_id), '',
        sqlc.arg(created_by), sqlc.arg(expires_at), sqlc.arg(now));

-- name: RevokeClaimLink :execrows
update links set revoked_at = sqlc.arg(now)::timestamptz
 where id = sqlc.arg(id) and created_by = sqlc.arg(created_by) and purpose = 'claim'
   and used_at is null and revoked_at is null;

-- name: RevokeClaimLinksFor :exec
-- A placeholder has one open link: a new one replaces the last.
update links set revoked_at = sqlc.arg(now)::timestamptz
 where user_id = sqlc.arg(user_id) and purpose = 'claim' and used_at is null and revoked_at is null;

-- name: DeleteClaimLinks :exec
-- The links of a placeholder about to be deleted, which reference it.
delete from links where user_id = $1 and purpose = 'claim';

-- name: ListSplittingOpenings :many
-- The opening balances of the budget's friend and group accounts (ADR-105).
select t.id as transaction_id, e.id as entry_id, e.amount, a.id as account_id, a.friend_user_id, a.group_id
  from transactions t
  join entries e on e.transaction_id = t.id
  join accounts a on a.id = e.account_id
 where t.budget_id = $1 and t.is_opening and a.kind = 'friend';

-- name: SetOpeningAmount :exec
update entries set amount = sqlc.arg(amount) where budget_id = sqlc.arg(budget_id) and id = sqlc.arg(id);

-- name: MarkTransactionForReview :exec
update transactions set needs_review = true, updated_at = now() where budget_id = $1 and id = $2;

-- name: DeleteOpening :exec
delete from transactions where budget_id = $1 and id = $2 and is_opening;

-- name: ListAccountNames :many
select name from accounts where budget_id = $1;

-- name: GetUserDisplayName :one
select display_name from users where id = $1;

-- name: GetGroupName :one
select name from groups where id = $1;

-- name: ListSplittingUsers :many
-- Of the users, those who can log in and have a default budget: whose
-- budgets an expense recorded by someone else reaches (ADR-138).
select id from users
 where id = any(sqlc.arg(ids)::uuid[]) and username is not null and default_budget_id is not null;

-- name: GetSplittingAccount :one
-- The budget's account for a friend or for a group.
select id from accounts
 where budget_id = sqlc.arg(budget_id)
   and (friend_user_id = sqlc.narg(friend_id)::uuid or group_id = sqlc.narg(group_id)::uuid);

-- name: ListFriendRequests :many
-- Open requests between registered users involving the user (ADR-139).
select o.id as user_id, coalesce(o.username, '')::text as username, o.display_name,
       (fs.requested_by <> sqlc.arg(user_id)::uuid)::boolean as incoming, fs.created_at
  from friendships fs
  join users o on o.id = case when fs.user_a = sqlc.arg(user_id)::uuid then fs.user_b else fs.user_a end
 where (fs.user_a = sqlc.arg(user_id)::uuid or fs.user_b = sqlc.arg(user_id)::uuid) and fs.status = 'pending'
 order by fs.created_at desc, o.id;

-- name: FindRegisteredUser :one
-- An enabled user by their exact username (letter case aside, as logins).
select id from users where lower(username) = lower(sqlc.arg(username)::text) and disabled_at is null;

-- name: GetFriendship :one
select status, requested_by from friendships
 where user_a = least(sqlc.arg(user_id)::uuid, sqlc.arg(friend_id)::uuid)
   and user_b = greatest(sqlc.arg(user_id)::uuid, sqlc.arg(friend_id)::uuid);

-- name: RequestFriendship :exec
insert into friendships (user_a, user_b, status, requested_by)
values (least(sqlc.arg(user_id)::uuid, sqlc.arg(friend_id)::uuid),
        greatest(sqlc.arg(user_id)::uuid, sqlc.arg(friend_id)::uuid), 'pending', sqlc.arg(user_id)::uuid);

-- name: AcceptFriendship :execrows
-- Accepts the request the friend sent the user.
update friendships set status = 'accepted'
 where user_a = least(sqlc.arg(user_id)::uuid, sqlc.arg(friend_id)::uuid)
   and user_b = greatest(sqlc.arg(user_id)::uuid, sqlc.arg(friend_id)::uuid)
   and status = 'pending' and requested_by = sqlc.arg(friend_id)::uuid;

-- name: DeletePendingFriendship :execrows
-- Declines a request received, or withdraws one sent.
delete from friendships
 where user_a = least(sqlc.arg(user_id)::uuid, sqlc.arg(friend_id)::uuid)
   and user_b = greatest(sqlc.arg(user_id)::uuid, sqlc.arg(friend_id)::uuid)
   and status = 'pending';

-- name: GetFriendBudget :one
-- The budget the user's side of a friendship is recorded in (ADR-129), and
-- their role in it.
select b.id, b.currency, m.role
  from users u
  join friendships fs on fs.user_a = least(u.id, sqlc.arg(friend_id)::uuid)
                     and fs.user_b = greatest(u.id, sqlc.arg(friend_id)::uuid)
  join budgets b on b.id = coalesce(case when fs.user_a = u.id then fs.budget_a else fs.budget_b end, u.default_budget_id)
  join budget_members m on m.budget_id = b.id and m.user_id = u.id
 where u.id = sqlc.arg(user_id)::uuid;

-- name: GetGroupBudget :one
-- The budget the user's membership of a group is recorded in (ADR-129).
select b.id, b.currency, m.role
  from users u
  join group_members gm on gm.user_id = u.id and gm.group_id = sqlc.arg(group_id)::uuid and not gm.pending
  join budgets b on b.id = coalesce(gm.budget_id, u.default_budget_id)
  join budget_members m on m.budget_id = b.id and m.user_id = u.id
 where u.id = sqlc.arg(user_id)::uuid;

-- name: SetFriendBudget :exec
update friendships
   set budget_a = case when user_a = sqlc.arg(user_id)::uuid then sqlc.narg(budget_id)::uuid else budget_a end,
       budget_b = case when user_b = sqlc.arg(user_id)::uuid then sqlc.narg(budget_id)::uuid else budget_b end
 where user_a = least(sqlc.arg(user_id)::uuid, sqlc.arg(friend_id)::uuid)
   and user_b = greatest(sqlc.arg(user_id)::uuid, sqlc.arg(friend_id)::uuid);

-- name: SetGroupBudget :exec
update group_members set budget_id = sqlc.narg(budget_id)::uuid
 where group_id = sqlc.arg(group_id)::uuid and user_id = sqlc.arg(user_id)::uuid;

-- name: ListWritableBudgets :many
-- The budgets the user can record in, with their currency.
select b.id, b.currency
  from budgets b
  join budget_members m on m.budget_id = b.id and m.user_id = sqlc.arg(user_id)::uuid
 where m.role in ('owner', 'editor');

-- name: ListNetPositions :many
-- What all the shared expenses the user takes part in leave them (paid -
-- share), per friend (direct expenses) or group (ADR-129, ADR-138).
select x.group_id, x.friend_id::uuid as friend_id, x.currency::text as currency, sum(x.paid - x.share)::bigint as net
  from (
    select se.group_id, se.currency,
           coalesce((select s.user_id from shared_expense_shares s
                      where se.group_id is null and s.expense_id = se.id and s.user_id <> sqlc.arg(user_id)::uuid
                      order by s.user_id limit 1),
                    '00000000-0000-0000-0000-000000000000'::uuid) as friend_id,
           coalesce((select sum(p.amount) from shared_expense_payers p
                      where p.expense_id = se.id and p.user_id = sqlc.arg(user_id)::uuid), 0)::bigint as paid,
           coalesce((select sum(s.amount) from shared_expense_shares s
                      where s.expense_id = se.id and s.user_id = sqlc.arg(user_id)::uuid), 0)::bigint as share
      from shared_expenses se
     where se.deleted_at is null
       and (exists (select 1 from shared_expense_shares s where s.expense_id = se.id and s.user_id = sqlc.arg(user_id)::uuid)
            or exists (select 1 from shared_expense_payers p where p.expense_id = se.id and p.user_id = sqlc.arg(user_id)::uuid))
  ) x
 group by x.group_id, x.friend_id, x.currency;

-- name: ListPartyAccounts :many
-- The user's friend and group accounts in every budget they belong to, with
-- what their transactions other than opening balances come to, and the
-- opening balance's transaction and entry when there is one.
select a.id, a.budget_id, a.friend_user_id, a.group_id, (a.closed_at is not null)::boolean as closed,
       b.currency,
       coalesce((select sum(e.amount) from entries e join transactions t on t.id = e.transaction_id
                  where e.account_id = a.id and not t.is_opening), 0)::bigint as recorded,
       exists (select 1 from entries e join transactions t on t.id = e.transaction_id
                where e.account_id = a.id and not t.is_opening)::boolean as has_activity,
       -- The nil uuid when there is no opening balance.
       coalesce(o.transaction_id, '00000000-0000-0000-0000-000000000000'::uuid) as opening_tx,
       coalesce(o.id, '00000000-0000-0000-0000-000000000000'::uuid) as opening_entry,
       coalesce(o.amount, 0)::bigint as opening
  from accounts a
  join budgets b on b.id = a.budget_id
  join budget_members m on m.budget_id = a.budget_id and m.user_id = sqlc.arg(user_id)::uuid
  left join lateral (select e.transaction_id, e.id, e.amount
                       from entries e join transactions t on t.id = e.transaction_id
                      where e.account_id = a.id and t.is_opening
                      order by t.created_at limit 1) o on true
 where a.kind = 'friend'
 order by a.budget_id, a.id;

-- name: SetAccountClosed :exec
update accounts set closed_at = case when sqlc.arg(closed)::boolean then coalesce(closed_at, now()) end
 where budget_id = sqlc.arg(budget_id) and id = sqlc.arg(id);

-- name: DeleteSharedTransactionsExcept :exec
-- An expense's transactions in budgets other than those just written: of a
-- participant who left it, or written before a friend or group moved
-- (ADR-129).
delete from transactions
 where shared_expense_id = sqlc.arg(shared_expense_id)::uuid and not (budget_id = any(sqlc.arg(keep)::uuid[]));

-- name: DeleteAllSharedTransactions :exec
delete from transactions where shared_expense_id = $1;

-- name: GetSharedTransactionInfo :one
-- A participant's transaction of an expense: its id, note and payee.
select t.id, t.note, coalesce(p.name, '')::text as payee
  from transactions t
  left join payees p on p.budget_id = t.budget_id and p.id = t.payee_id
 where t.budget_id = $1 and t.shared_expense_id = $2;

-- name: ListExpenseDescriptions :many
-- What the expenses said before a save (a note or payee still saying it follows it).
select id, description, payee from shared_expenses where id = any(sqlc.arg(ids)::uuid[]);

-- name: ListCategoryPaths :many
-- The budget's categories with their path (名稱/名稱), for category hints
-- (ADR-039).
with recursive t as (
    select c.id, c.parent_id, c.name::text as path, c.kind, c.is_system, (c.archived_at is not null) as archived
      from categories c
     where c.budget_id = sqlc.arg(budget_id) and c.parent_id is null
    union all
    select c.id, c.parent_id, t.path || '/' || c.name, c.kind, c.is_system, (c.archived_at is not null)
      from categories c
      join t on c.parent_id = t.id
     where c.budget_id = sqlc.arg(budget_id)
)
select id, path::text as path, kind, is_system::boolean as is_system, archived::boolean as archived from t;

-- name: GetAccountDefaultCategory :one
select default_category_id from accounts where budget_id = $1 and id = $2;

-- name: GetCategoryMapping :one
select category_id from category_mappings where budget_id = $1 and user_id = $2 and hint = $3;

-- name: UpsertCategoryMapping :exec
insert into category_mappings (budget_id, user_id, hint, category_id) values ($1, $2, $3, $4)
on conflict (budget_id, user_id, hint) do update set category_id = excluded.category_id;

-- name: GetSuspenseAccount :one
-- The budget's account for payments whose account its owner has not said
-- yet (ADR-038).
select id from accounts where budget_id = $1 and kind = 'suspense' order by created_at limit 1;

-- name: CreateSuspenseAccount :one
insert into accounts (budget_id, name, kind, on_budget, sort_order)
values ($1, $2, 'suspense', true, coalesce((select max(sort_order) + 1 from accounts where budget_id = $1), 0))
returning id;

-- name: ListSharedHints :many
-- The category hints of the expenses the transactions were generated from.
select t.id, coalesce(se.category_hint, '')::text as hint
  from transactions t
  join shared_expenses se on se.id = t.shared_expense_id
 where t.id = any(sqlc.arg(ids)::uuid[]);

-- name: SetFriendAllow :exec
-- Whether the user lets the friend change the expenses the user recorded
-- (ADR-128).
update friendships
   set allow_a = case when user_a = sqlc.arg(user_id)::uuid then sqlc.arg(allow)::boolean else allow_a end,
       allow_b = case when user_b = sqlc.arg(user_id)::uuid then sqlc.arg(allow)::boolean else allow_b end
 where user_a = least(sqlc.arg(user_id)::uuid, sqlc.arg(friend_id)::uuid)
   and user_b = greatest(sqlc.arg(user_id)::uuid, sqlc.arg(friend_id)::uuid);

-- name: ListRegisteredIDs :many
-- Of the users, those who can log in.
select id from users where id = any(sqlc.arg(ids)::uuid[]) and username is not null;
