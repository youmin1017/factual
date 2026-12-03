-- Setting a placeholder to the person it really is (M16, ADR-153): the
-- placeholder's rows become the target's, part by part, as the target's
-- side allows (friends for the direct expenses, a member for each group).

-- name: GetPlaceholder :one
select id, display_name, created_by, becomes
  from users
 where id = $1 and username is null;

-- name: GetUserKind :one
-- Whether a user can log in, and their name as the 設定為 cell says it.
select id, display_name, coalesce(username, '')::text as username, (username is null)::boolean as placeholder,
       created_by
  from users
 where id = $1;

-- name: SetPlaceholderBecomes :exec
update users set becomes = sqlc.narg(becomes)::uuid where id = sqlc.arg(id) and username is null;

-- name: ListPlaceholderTargets :many
-- What the creator's placeholders are set to.
select p.id, t.id as target_id, t.display_name, coalesce(t.username, '')::text as username,
       (t.username is null)::boolean as placeholder
  from users p
  join users t on t.id = p.becomes
 where p.created_by = $1 and p.username is null;

-- name: ListBecoming :many
-- The placeholders set to the user, with their creator.
select id, display_name, created_by::uuid as created_by
  from users
 where becomes = $1 and username is null and created_by is not null
 order by id;

-- name: ListPlaceholdersBecoming :many
-- The creator's placeholders set to the user.
select id from users
 where created_by = sqlc.arg(created_by)::uuid and becomes = sqlc.arg(target)::uuid and username is null
 order by id;

-- name: ListMemberGroups :many
-- The groups the user is in, invited ones included, with the group's name.
select gm.group_id, g.name, gm.pending, (g.archived_at is not null)::boolean as archived
  from group_members gm
  join groups g on g.id = gm.group_id
 where gm.user_id = $1
 order by g.name, gm.group_id;

-- name: GetGroupMembership :one
select pending from group_members where group_id = $1 and user_id = $2;

-- name: ListExpensesNamingBoth :many
-- Live expenses naming both users (as payers or in the split), which cannot
-- become one person's without changing the split that was typed.
select se.date, se.description
  from shared_expenses se
 where se.deleted_at is null
   and (exists (select 1 from shared_expense_payers p where p.expense_id = se.id and p.user_id = sqlc.arg(a)::uuid)
        or exists (select 1 from shared_expense_shares s where s.expense_id = se.id and s.user_id = sqlc.arg(a)::uuid))
   and (exists (select 1 from shared_expense_payers p where p.expense_id = se.id and p.user_id = sqlc.arg(b)::uuid)
        or exists (select 1 from shared_expense_shares s where s.expense_id = se.id and s.user_id = sqlc.arg(b)::uuid))
 order by se.date, se.created_at, se.id
 limit 5;

-- name: CopyPayers :exec
-- The payments of one user in the group's expenses (direct ones when the
-- group is null) given to another, added to theirs where both paid (only in
-- deleted expenses: live ones naming both are refused first).
insert into shared_expense_payers (expense_id, user_id, amount)
select p.expense_id, sqlc.arg(to_user)::uuid, p.amount
  from shared_expense_payers p
  join shared_expenses se on se.id = p.expense_id
 where p.user_id = sqlc.arg(from_user)::uuid and se.group_id is not distinct from sqlc.narg(group_id)::uuid
on conflict (expense_id, user_id) do update set amount = shared_expense_payers.amount + excluded.amount;

-- name: DeletePayersOf :exec
delete from shared_expense_payers p
 using shared_expenses se
 where se.id = p.expense_id and p.user_id = sqlc.arg(user_id)::uuid
   and se.group_id is not distinct from sqlc.narg(group_id)::uuid;

-- name: CopyShares :exec
-- As CopyPayers, for the shares (weights added too).
insert into shared_expense_shares (expense_id, user_id, amount, weight)
select s.expense_id, sqlc.arg(to_user)::uuid, s.amount, s.weight
  from shared_expense_shares s
  join shared_expenses se on se.id = s.expense_id
 where s.user_id = sqlc.arg(from_user)::uuid and se.group_id is not distinct from sqlc.narg(group_id)::uuid
on conflict (expense_id, user_id) do update
   set amount = shared_expense_shares.amount + excluded.amount,
       weight = case when shared_expense_shares.weight is null and excluded.weight is null then null
                     else coalesce(shared_expense_shares.weight, 0) + coalesce(excluded.weight, 0) end;

-- name: DeleteSharesOf :exec
delete from shared_expense_shares s
 using shared_expenses se
 where se.id = s.expense_id and s.user_id = sqlc.arg(user_id)::uuid
   and se.group_id is not distinct from sqlc.narg(group_id)::uuid;

-- name: ListFriendAccountsOf :many
-- The accounts for a friend in the budgets the user belongs to.
select a.id, a.budget_id
  from accounts a
  join budget_members m on m.budget_id = a.budget_id and m.user_id = sqlc.arg(user_id)::uuid
 where a.friend_user_id = sqlc.arg(friend_id)::uuid
 order by a.budget_id, a.id;

-- name: SetAccountFriend :exec
update accounts set friend_user_id = sqlc.arg(friend_id)::uuid
 where budget_id = sqlc.arg(budget_id) and id = sqlc.arg(id);

-- name: ListAccountOpenings :many
-- The opening balances with an entry on the account.
select distinct t.id
  from transactions t
  join entries e on e.transaction_id = t.id
 where e.budget_id = sqlc.arg(budget_id) and e.account_id = sqlc.arg(account_id) and t.is_opening;

-- name: MoveAccountEntries :exec
update entries set account_id = sqlc.arg(to_account)::uuid
 where budget_id = sqlc.arg(budget_id) and account_id = sqlc.arg(from_account)::uuid;

-- name: MoveScheduleEntriesAccount :exec
update schedule_entries set account_id = sqlc.arg(to_account)::uuid
 where budget_id = sqlc.arg(budget_id) and account_id = sqlc.arg(from_account)::uuid;

-- name: MoveGoalsLinkedAccount :exec
update goals set linked_account_id = sqlc.arg(to_account)::uuid
 where budget_id = sqlc.arg(budget_id) and linked_account_id = sqlc.arg(from_account)::uuid;

-- name: MoveGroupMember :exec
-- A placeholder's place in a group taken by another placeholder that is not
-- in it.
update group_members set user_id = sqlc.arg(to_user)::uuid
 where group_id = sqlc.arg(group_id) and user_id = sqlc.arg(from_user)::uuid;

-- name: InviteToGroup :exec
-- A registered user asked into a group to take a placeholder's place.
insert into group_members (group_id, user_id, role, pending)
values (sqlc.arg(group_id), sqlc.arg(user_id), 'member', true)
on conflict (group_id, user_id) do nothing;

-- name: JoinArchivedGroup :exec
-- A registered user taking a placeholder's place in an archived group, whose
-- invites are not listed: a member at once (every balance there is zero).
insert into group_members (group_id, user_id, role, pending)
values (sqlc.arg(group_id), sqlc.arg(user_id), 'member', false)
on conflict (group_id, user_id) do update set pending = false;

-- name: WithdrawGroupInvite :exec
delete from group_members where group_id = $1 and user_id = $2 and pending;

-- name: DeleteGroupMember :exec
delete from group_members where group_id = $1 and user_id = $2;

-- name: DeleteMergedPlaceholder :exec
-- A placeholder whose every part moved.
delete from users where id = $1 and username is null;

-- name: CountPlaceholderParts :one
-- A placeholder's live direct expenses (with its creator): how many, and
-- what they leave it (paid less shares).
select (select count(*) from shared_expenses se
         where se.group_id is null and se.deleted_at is null
           and exists (select 1 from shared_expense_shares s where s.expense_id = se.id and s.user_id = sqlc.arg(id)::uuid)
       )::integer as direct,
       (coalesce((select sum(p.amount) from shared_expense_payers p join shared_expenses se on se.id = p.expense_id
                   where se.group_id is null and se.deleted_at is null and p.user_id = sqlc.arg(id)::uuid), 0)
        - coalesce((select sum(s.amount) from shared_expense_shares s join shared_expenses se on se.id = s.expense_id
                     where se.group_id is null and se.deleted_at is null and s.user_id = sqlc.arg(id)::uuid), 0)
       )::bigint as direct_net;

-- name: GetGroupPart :one
-- What a member has in a group: the number of its live expenses naming
-- them, and what they paid less their shares.
select (select count(*) from shared_expenses se
         where se.group_id = sqlc.arg(group_id)::uuid and se.deleted_at is null
           and (exists (select 1 from shared_expense_shares s where s.expense_id = se.id and s.user_id = sqlc.arg(user_id)::uuid)
                or exists (select 1 from shared_expense_payers p where p.expense_id = se.id and p.user_id = sqlc.arg(user_id)::uuid))
       )::integer as expenses,
       (coalesce((select sum(p.amount) from shared_expense_payers p join shared_expenses se on se.id = p.expense_id
                   where se.group_id = sqlc.arg(group_id)::uuid and se.deleted_at is null
                     and p.user_id = sqlc.arg(user_id)::uuid), 0)
        - coalesce((select sum(s.amount) from shared_expense_shares s join shared_expenses se on se.id = s.expense_id
                     where se.group_id = sqlc.arg(group_id)::uuid and se.deleted_at is null
                       and s.user_id = sqlc.arg(user_id)::uuid), 0)
       )::bigint as net;
