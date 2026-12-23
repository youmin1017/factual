-- name: ListRegisterTransactions :many
-- Transactions with an entry on the account, oldest first.
select t.id, t.date, t.payee_id, p.name as payee_name, t.note, t.needs_review, t.is_opening, t.shared_expense_id,
       t.anchor_balance, t.schedule_id, t.occurrence_date, t.day_order,
       coalesce((select array_agg(ti.number order by ti.number) from transaction_invoices ti where ti.transaction_id = t.id),
                '{}')::text[] as invoice_numbers
  from transactions t
  left join payees p on p.id = t.payee_id
 where t.budget_id = $1
   and exists (select 1 from entries e where e.transaction_id = t.id and e.account_id = $2)
 order by t.date, t.day_order nulls last, t.created_at, t.id;

-- name: ListRegisterEntries :many
-- Every entry of the transactions above, including those on other accounts.
select e.id, e.transaction_id, e.account_id, e.category_id, e.amount, e.memo, e.cleared, e.statement_id
  from entries e
 where e.budget_id = $1
   and e.transaction_id in (select x.transaction_id from entries x where x.account_id = $2)
 order by e.transaction_id, e.amount, e.id;

-- name: ListAccountRefs :many
-- Every account of the budget, for validating entries. Friend and suspense
-- accounts (byHand false) change only through splitting (ADR-106).
select id, on_budget, (closed_at is not null)::boolean as closed,
       (kind not in ('friend', 'suspense'))::boolean as by_hand,
       -- A balance is kept by hand (ADR-150) on these; loans align (ADR-098).
       (kind in ('cash', 'bank', 'credit_card', 'investment'))::boolean as anchorable
  from accounts
 where budget_id = $1;

-- name: ListTransactionShapes :many
-- What a transaction generated from a shared expense says, to tell a register
-- edit that only clears or recategorizes it from one that changes it.
select t.id, t.date, t.note, e.account_id, (e.category_id is not null)::boolean as categorized, e.amount,
       (a.kind = 'suspense')::boolean as suspense
  from transactions t
  join entries e on e.transaction_id = t.id
  join accounts a on a.id = e.account_id
 where t.id = any(sqlc.arg(ids)::uuid[]);

-- name: ListCategoryRefs :many
select id, is_system, system_key from categories where budget_id = $1;

-- name: GetTransactionOwners :many
-- The budget of each existing transaction among the ids.
select id, budget_id, is_opening, shared_expense_id, anchor_balance from transactions where id = any(sqlc.arg(ids)::uuid[]);

-- name: AccountBalanceThrough :one
-- The account's balance at the end of the day without one transaction: what
-- a balance adjustment picked as a category keeps with its amount (ADR-204).
select coalesce(sum(e.amount), 0)::bigint
  from entries e
  join transactions t on t.id = e.transaction_id
 where e.account_id = sqlc.arg(account_id) and t.date <= sqlc.arg(date)::date
   and t.id <> sqlc.arg(id);

-- name: SetTransactionAnchor :exec
-- The balance the transaction keeps (ADR-150); its amount follows on commit.
update transactions set anchor_balance = sqlc.narg(anchor_balance)
 where budget_id = sqlc.arg(budget_id) and id = sqlc.arg(id);

-- name: UpsertPayee :one
insert into payees (budget_id, name) values ($1, $2)
on conflict (budget_id, name) do update set name = excluded.name
returning id;

-- name: UpsertTransaction :exec
-- The caller has checked that an existing id belongs to this budget.
-- Without a day order it keeps its own, unless it moves to another day,
-- where it comes after those that were ordered (ADR-178). Its invoice
-- numbers are rows of their own (ADR-217).
insert into transactions (id, budget_id, date, payee_id, note, created_by, day_order)
values (sqlc.arg(id), sqlc.arg(budget_id), sqlc.arg(date), sqlc.narg(payee_id), sqlc.arg(note), sqlc.narg(created_by),
        sqlc.narg(day_order))
on conflict (id) do update
   set date = excluded.date, payee_id = excluded.payee_id, note = excluded.note,
       day_order = coalesce(excluded.day_order,
                            case when transactions.date = excluded.date then transactions.day_order end),
       -- Saving an edit is reviewing it (ADR-085).
       needs_review = false, updated_at = now()
 where transactions.budget_id = excluded.budget_id;

-- name: DeleteEntriesOf :exec
delete from entries where budget_id = $1 and transaction_id = $2;

-- name: DeleteTransaction :many
-- What it answers is the schedule and occurrence that posted the transaction
-- (none when typed by hand), so an occurrence posted before its date comes
-- back (ADR-208); no row when there was no such transaction.
delete from transactions where budget_id = $1 and id = $2
returning schedule_id, occurrence_date;

-- name: ListScopeTransactions :many
-- Transactions with an entry on an account in the scope (on_budget null:
-- every account), oldest first.
select t.id, t.date, t.payee_id, p.name as payee_name, t.note, t.needs_review, t.is_opening, t.shared_expense_id,
       t.anchor_balance, t.schedule_id, t.occurrence_date, t.day_order,
       coalesce((select array_agg(ti.number order by ti.number) from transaction_invoices ti where ti.transaction_id = t.id),
                '{}')::text[] as invoice_numbers
  from transactions t
  left join payees p on p.id = t.payee_id
 where t.budget_id = sqlc.arg(budget_id)
   and exists (select 1
                 from entries e
                 join accounts a on a.id = e.account_id
                where e.transaction_id = t.id
                  and (sqlc.narg(on_budget)::boolean is null or a.on_budget = sqlc.narg(on_budget)::boolean))
 order by t.date, t.day_order nulls last, t.created_at, t.id;

-- name: ListScopeEntries :many
select e.id, e.transaction_id, e.account_id, e.category_id, e.amount, e.memo, e.cleared, e.statement_id
  from entries e
 where e.budget_id = sqlc.arg(budget_id)
   and e.transaction_id in (
        select x.transaction_id
          from entries x
          join accounts a on a.id = x.account_id
         where x.budget_id = sqlc.arg(budget_id)
           and (sqlc.narg(on_budget)::boolean is null or a.on_budget = sqlc.narg(on_budget)::boolean))
 order by e.transaction_id, e.amount, e.id;

-- name: SetTransactionOccurrence :execrows
-- Links a transaction to the schedule occurrence it posts (an edited 預定
-- row, ADR-085), unless it already belongs to one.
update transactions set schedule_id = $2, occurrence_date = $3
 where id = $1 and schedule_id is null;

-- name: MarkReviewed :execrows
-- One whose payment waits for its account (the suspense account, ADR-038)
-- is not confirmed until the account is named (ADR-239).
update transactions t
   set needs_review = false, updated_at = now()
 where t.budget_id = sqlc.arg(budget_id) and t.id = any(sqlc.arg(ids)::uuid[]) and t.needs_review
   and not exists (
        select 1
          from entries e
          join accounts a on a.id = e.account_id
         where e.transaction_id = t.id and a.kind = 'suspense');

-- name: KeepPaymentWaiting :exec
-- Saving reviews a transaction, but not one whose payment still waits for
-- its account (ADR-239).
update transactions t
   set needs_review = true
 where t.budget_id = sqlc.arg(budget_id) and t.id = sqlc.arg(id)
   and exists (
        select 1
          from entries e
          join accounts a on a.id = e.account_id
         where e.transaction_id = t.id and a.kind = 'suspense');

-- name: SetDayOrder :exec
-- Where a transaction stands within its day (ADR-178); nothing else of it
-- changes, not even whether it needs review.
update transactions set day_order = sqlc.narg(day_order)
 where budget_id = sqlc.arg(budget_id) and id = sqlc.arg(id);

-- name: ListInvoiceHolders :many
-- The budget's transactions that carry any of the numbers (ADR-217).
select transaction_id as id, number as invoice_number
  from transaction_invoices
 where budget_id = $1 and number = any(sqlc.arg(numbers)::text[]);

-- name: ClearInvoiceNumbers :exec
-- Before a batch writes numbers, those of the transactions it sets them on
-- are taken off first, so a number moving between them is never twice.
delete from transaction_invoices where budget_id = $1 and transaction_id = any(sqlc.arg(ids)::uuid[]);

-- name: AddTransactionInvoices :exec
insert into transaction_invoices (budget_id, transaction_id, number)
select sqlc.arg(budget_id)::uuid, sqlc.arg(transaction_id)::uuid, unnest(sqlc.arg(numbers)::text[]);

-- name: ListNumbersOf :many
-- The invoice numbers the transactions carry.
select transaction_id, number from transaction_invoices
 where budget_id = $1 and transaction_id = any(sqlc.arg(ids)::uuid[]);
