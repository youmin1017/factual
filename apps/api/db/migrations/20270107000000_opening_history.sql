-- +goose Up
-- ADR-199: what an account recorded before its opening balance is history.
-- The opening balance already holds it (ADR-150 absorbs it into the
-- opening's amount), so it no longer comes out of its envelope: in every
-- budget figure such an entry counts as part of the opening balance, in its
-- category and on its day. The entries keep their own categories; only the
-- budget reads them this way, through `budget_entries`.
--
-- ADR-200: a balance adjustment (a kept balance that is not the opening)
-- has a system category of its own, 餘額調整, instead of sharing 期初餘額.

insert into categories (budget_id, parent_id, name, kind, pooled, is_system, system_key, sort_order)
select b.id, null,
       case when exists (select 1 from categories c
                          where c.budget_id = b.id and c.parent_id is null and c.name = '餘額調整')
            then '餘額調整（系統）' else '餘額調整' end,
       'income', false, true, 'balance_adjustment',
       coalesce((select max(c.sort_order) + 1 from categories c
                  where c.budget_id = b.id and c.parent_id is null), 0)
  from budgets b
 where not exists (select 1 from categories c
                    where c.budget_id = b.id and c.system_key = 'balance_adjustment');

update entries e
   set category_id = adj.id
  from transactions t, categories op, categories adj
 where t.id = e.transaction_id
   and t.anchor_balance is not null and not t.is_opening
   and op.id = e.category_id and op.system_key = 'opening_balance'
   and adj.budget_id = e.budget_id and adj.system_key = 'balance_adjustment';

-- Every entry as the budget counts it: one dated before its account's
-- opening balance (the latest opening that keeps a balance) is in the
-- opening-balance category, on the opening's day.
create view budget_entries as
with openings as (
    select oe.account_id, max(ot.date) as date
      from entries oe
      join transactions ot on ot.id = oe.transaction_id
     where ot.is_opening and ot.anchor_balance is not null
     group by oe.account_id
)
select e.id,
       e.budget_id,
       e.account_id,
       e.transaction_id,
       e.amount,
       (case when e.category_id is not null and t.date < o.date
             then coalesce(oc.id, e.category_id)
             else e.category_id end)::uuid as category_id,
       (case when e.category_id is not null and t.date < o.date
             then o.date
             else t.date end)::date as date
  from entries e
  join transactions t on t.id = e.transaction_id
  left join openings o on o.account_id = e.account_id
  left join categories oc on oc.budget_id = e.budget_id and oc.system_key = 'opening_balance';

-- 資金池 = 所有收入類別的分錄 − 所有已撥出的分配(以 budget_entries 計)。
create or replace view budget_pool as
select b.id as budget_id,
       ( coalesce((select sum(e.amount)
                     from budget_entries e
                     join categories c on c.id = e.category_id
                    where e.budget_id = b.id and c.kind = 'income'), 0)
       - coalesce((select sum(al.amount) from allocations al where al.budget_id = b.id), 0)
       )::bigint as pool
  from budgets b;

-- 每個類別每個月的實際收支(負數 = 支出),以 budget_entries 計。
create or replace view category_month_activity as
select e.budget_id,
       e.category_id,
       date_trunc('month', e.date)::date as month,
       sum(e.amount)::bigint as activity
  from budget_entries e
 where e.category_id is not null
 group by e.budget_id, e.category_id, date_trunc('month', e.date);

-- +goose Down
create or replace view category_month_activity as
select e.budget_id,
       e.category_id,
       date_trunc('month', t.date)::date as month,
       sum(e.amount)::bigint as activity
  from entries e
  join transactions t on t.id = e.transaction_id
 where e.category_id is not null
 group by e.budget_id, e.category_id, date_trunc('month', t.date);

create or replace view budget_pool as
select b.id as budget_id,
       ( coalesce((select sum(e.amount)
                     from entries e
                     join categories c on c.id = e.category_id
                    where e.budget_id = b.id and c.kind = 'income'), 0)
       - coalesce((select sum(al.amount) from allocations al where al.budget_id = b.id), 0)
       )::bigint as pool
  from budgets b;

drop view if exists budget_entries;

update entries e
   set category_id = op.id
  from categories adj, categories op
 where adj.id = e.category_id and adj.system_key = 'balance_adjustment'
   and op.budget_id = e.budget_id and op.system_key = 'opening_balance';

delete from categories where system_key = 'balance_adjustment';
