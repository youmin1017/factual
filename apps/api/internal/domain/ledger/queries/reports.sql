-- name: ReportSpan :one
-- The days the reports have something to say about: from the first record
-- (what an account recorded before its opening balance counts on the
-- opening's day, ADR-199) to the last, today at the latest. Allocations
-- count for the report that shows them.
with openings as (
    select oe.account_id, max(ot.date) as date
      from entries oe
      join transactions ot on ot.id = oe.transaction_id
     where oe.budget_id = sqlc.arg(budget_id) and ot.is_opening and ot.anchor_balance is not null
     group by oe.account_id
), days as (
    select greatest(t.date, o.date) as date
      from entries e
      join transactions t on t.id = e.transaction_id
      left join openings o on o.account_id = e.account_id
     where e.budget_id = sqlc.arg(budget_id)
    union all
    select al.month as date
      from allocations al
     where al.budget_id = sqlc.arg(budget_id) and al.amount <> 0 and sqlc.arg(allocations)::boolean
)
select coalesce(min(d.date), sqlc.arg(today)::date)::date as first_day,
       greatest(max(d.date), sqlc.arg(today)::date)::date as last_day
  from days d;

-- name: SumReport :many
-- What the categories moved per period, by category, payee or account, as
-- the budget counts entries (ADR-199), opening balances left out: they are
-- not income. The filter means what the register's query does (`matcher` in
-- src/lib/query.ts): the entry counted holds the category, the account and
-- the amount together, a `not` list keeps out transactions with any such
-- entry. Texts are LIKE patterns in lower case; each of `words` is one with
-- `+` (must be found) or `-` (must not) in front. The id is the zero UUID
-- for transactions without a payee.
with recursive paths as (
    select c.id, c.name as path
      from categories c
     where c.budget_id = sqlc.arg(budget_id) and c.parent_id is null
    union all
    select c.id, p.path || '/' || c.name
      from categories c
      join paths p on p.id = c.parent_id
)
select coalesce(case sqlc.arg(by)::text
                     when 'payee' then t.payee_id
                     when 'account' then e.account_id
                     else e.category_id end,
                '00000000-0000-0000-0000-000000000000')::uuid as id,
       c.kind,
       date_trunc(sqlc.arg(step)::text, e.date::timestamp)::date as period,
       sum(e.amount)::bigint as amount
  from budget_entries e
  join transactions t on t.id = e.transaction_id
  join categories c on c.id = e.category_id
  left join payees py on py.id = t.payee_id
 where e.budget_id = sqlc.arg(budget_id)
   and c.system_key is distinct from 'opening_balance'
   and e.date between sqlc.arg(from_day)::date and sqlc.arg(to_day)::date
   and (sqlc.narg(categories)::uuid[] is null or e.category_id = any(sqlc.narg(categories)::uuid[]))
   and (sqlc.narg(accounts)::uuid[] is null or e.account_id = any(sqlc.narg(accounts)::uuid[]))
   and (cardinality(sqlc.arg(amount_min)::bigint[]) = 0 or exists (
        select 1 from generate_subscripts(sqlc.arg(amount_min)::bigint[], 1) i
         where case when (sqlc.arg(amount_signed)::boolean[])[i] then e.amount else abs(e.amount) end
               between (sqlc.arg(amount_min)::bigint[])[i] and (sqlc.arg(amount_max)::bigint[])[i]))
   and (cardinality(sqlc.arg(payees)::text[]) = 0 or lower(py.name) like any(sqlc.arg(payees)::text[]))
   and not coalesce(lower(py.name) like any(sqlc.arg(not_payees)::text[]), false)
   and (cardinality(sqlc.arg(notes)::text[]) = 0 or lower(t.note) like any(sqlc.arg(notes)::text[])
        or exists (select 1 from entries x where x.transaction_id = t.id and lower(x.memo) like any(sqlc.arg(notes)::text[])))
   and not (lower(t.note) like any(sqlc.arg(not_notes)::text[])
        or exists (select 1 from entries x where x.transaction_id = t.id and lower(x.memo) like any(sqlc.arg(not_notes)::text[])))
   and not exists (
        select 1 from entries x
         where x.transaction_id = t.id
           and (x.category_id = any(sqlc.arg(not_categories)::uuid[])
                or x.account_id = any(sqlc.arg(not_accounts)::uuid[])
                or exists (
                   select 1 from generate_subscripts(sqlc.arg(not_amount_min)::bigint[], 1) i
                    where case when (sqlc.arg(not_amount_signed)::boolean[])[i] then x.amount else abs(x.amount) end
                          between (sqlc.arg(not_amount_min)::bigint[])[i] and (sqlc.arg(not_amount_max)::bigint[])[i])))
   and not exists (
        select 1 from unnest(sqlc.arg(words)::text[]) w
         where (coalesce(lower(py.name) like substr(w, 2), false)
                or lower(t.note) like substr(w, 2)
                or exists (select 1 from transaction_invoices ti
                            where ti.transaction_id = t.id and lower(ti.number) like substr(w, 2))
                or exists (select 1 from entries x
                             join accounts a on a.id = x.account_id
                             left join paths xp on xp.id = x.category_id
                            where x.transaction_id = t.id
                              and (lower(x.memo) like substr(w, 2) or lower(a.name) like substr(w, 2)
                                   or coalesce(lower(xp.path) like substr(w, 2), false))))
               = (left(w, 1) = '-'))
 group by 1, 2, 3;

-- name: SumReportAllocations :many
-- What each envelope was allocated per period.
select al.category_id, date_trunc(sqlc.arg(step)::text, al.month::timestamp)::date as period, sum(al.amount)::bigint as amount
  from allocations al
 where al.budget_id = sqlc.arg(budget_id)
   and al.month between sqlc.arg(from_day)::date and sqlc.arg(to_day)::date
 group by 1, 2;

-- name: SumReportBalances :many
-- What each account's balance changed by per period, everything up to the
-- last day; summed up they are the balances at each period's end. An
-- account's records before its opening balance come with the opening
-- (ADR-199): until then nothing is known of its balance.
with openings as (
    select oe.account_id, max(ot.date) as date
      from entries oe
      join transactions ot on ot.id = oe.transaction_id
     where oe.budget_id = sqlc.arg(budget_id) and ot.is_opening and ot.anchor_balance is not null
     group by oe.account_id
)
select e.account_id,
       date_trunc(sqlc.arg(step)::text, greatest(t.date, o.date)::timestamp)::date as period,
       sum(e.amount)::bigint as amount
  from entries e
  join transactions t on t.id = e.transaction_id
  left join openings o on o.account_id = e.account_id
 where e.budget_id = sqlc.arg(budget_id)
   and greatest(t.date, o.date) <= sqlc.arg(to_day)::date
 group by 1, 2;
