-- name: ListPayees :many
-- Payees with the category last used for each, how often each is used,
-- the kind the user gave it and the kind guessed (ADR-228): a person when
-- a settlement names it or it is the name of someone the budget splits
-- with (a friend, a member of one of its groups), else a business when
-- invoices taught a company for it ('' when nothing says).
select p.id, p.name, p.kind, lc.category_id as last_category_id,
       (select count(*) from transactions t where t.payee_id = p.id)::int as transaction_count,
       coalesce(case
          when exists (select 1
                         from transactions t
                         join shared_expenses se on se.id = t.shared_expense_id
                        where t.payee_id = p.id and se.kind = 'settlement')
            or exists (select 1
                         from accounts a
                         join users u on u.id = a.friend_user_id
                        where a.budget_id = p.budget_id
                          and lower(p.name) in (lower(btrim(u.display_name)), lower(btrim(a.name))))
            or exists (select 1
                         from accounts a
                         join group_members gm on gm.group_id = a.group_id
                         join users u on u.id = gm.user_id
                        where a.budget_id = p.budget_id and lower(p.name) = lower(btrim(u.display_name)))
          then 'person'
          when exists (select 1 from invoice_seller_payees s where s.budget_id = p.budget_id and s.payee_id = p.id)
          then 'business'
        end, '')::text as kind_guess
  from payees p
  left join lateral (
        select e.category_id
          from transactions t
          join entries e on e.transaction_id = t.id
         where t.payee_id = p.id and e.category_id is not null
         order by t.date desc, t.created_at desc
         limit 1) lc on true
 where p.budget_id = $1
 order by p.name;

-- name: RenamePayee :exec
update payees set name = sqlc.arg(name) where budget_id = sqlc.arg(budget_id) and id = sqlc.arg(id);

-- name: SetPayeeKind :exec
update payees set kind = sqlc.narg(kind) where budget_id = sqlc.arg(budget_id) and id = sqlc.arg(id);

-- name: MovePayeeTransactions :exec
update transactions set payee_id = sqlc.arg(target_id)
 where budget_id = sqlc.arg(budget_id) and payee_id = any(sqlc.arg(source_ids)::uuid[]);

-- name: MovePayeeSchedules :exec
update schedules set payee_id = sqlc.arg(target_id)
 where budget_id = sqlc.arg(budget_id) and payee_id = any(sqlc.arg(source_ids)::uuid[]);

-- name: DeletePayees :exec
delete from payees where budget_id = sqlc.arg(budget_id) and id = any(sqlc.arg(ids)::uuid[]);

-- name: PayeesInUse :many
-- Which of the payees a transaction or a schedule uses.
select p.id
  from payees p
 where p.budget_id = sqlc.arg(budget_id) and p.id = any(sqlc.arg(ids)::uuid[])
   and (exists (select 1 from transactions t where t.payee_id = p.id)
     or exists (select 1 from schedules s where s.payee_id = p.id));
