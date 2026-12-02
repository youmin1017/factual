-- +goose Up
-- An account's balance on a day, as the user knows it (ADR-150). A
-- transaction with `anchor_balance` has one entry, on one account, whose
-- amount is derived: what makes the account's balance `anchor_balance` at
-- its place in time. An opening balance (`is_opening`) holds the balance at
-- the start of its day, so transactions entered later with earlier dates are
-- already in it; an adjustment (餘額調整) holds the balance at the end of its
-- day. The amounts are kept in step when the transaction is committed, by
-- whatever path wrote it.
alter table transactions add column anchor_balance bigint;

-- +goose StatementBegin
create function sync_account_anchors(acct uuid) returns void
language plpgsql as $$
declare
    a      record;
    placed bigint := 0;  -- what the account's earlier anchors add
    others bigint;       -- what its other transactions add before this anchor
    want   bigint;
begin
    for a in
        select e.id as entry_id, e.amount, t.date, t.is_opening, t.anchor_balance
          from entries e
          join transactions t on t.id = e.transaction_id
         where e.account_id = acct and t.anchor_balance is not null
         order by t.date, t.is_opening desc, t.created_at, t.id
    loop
        select coalesce(sum(e.amount), 0) into others
          from entries e
          join transactions t on t.id = e.transaction_id
         where e.account_id = acct and t.anchor_balance is null
           and (t.date < a.date or (t.date = a.date and not a.is_opening));
        want := a.anchor_balance - others - placed;
        if a.amount <> want then
            update entries set amount = want where id = a.entry_id;
        end if;
        placed := placed + want;
    end loop;
end $$;
-- +goose StatementEnd

-- +goose StatementBegin
create function sync_anchors_of_entry() returns trigger
language plpgsql as $$
begin
    if tg_op in ('UPDATE', 'DELETE') then
        perform sync_account_anchors(old.account_id);
    end if;
    if tg_op = 'INSERT' or (tg_op = 'UPDATE' and new.account_id <> old.account_id) then
        perform sync_account_anchors(new.account_id);
    end if;
    return null;
end $$;
-- +goose StatementEnd

create constraint trigger entries_anchors
    after insert or delete or update of amount, account_id, transaction_id on entries
    deferrable initially deferred
    for each row execute function sync_anchors_of_entry();

-- +goose StatementBegin
create function sync_anchors_of_transaction() returns trigger
language plpgsql as $$
declare
    acct uuid;
begin
    for acct in select distinct account_id from entries where transaction_id = new.id loop
        perform sync_account_anchors(acct);
    end loop;
    return null;
end $$;
-- +goose StatementEnd

create constraint trigger transactions_anchors
    after update of date, anchor_balance, is_opening on transactions
    deferrable initially deferred
    for each row
    when (old.date is distinct from new.date
          or old.anchor_balance is distinct from new.anchor_balance
          or old.is_opening is distinct from new.is_opening)
    execute function sync_anchors_of_transaction();

-- An account's latest opening balance (a new card's latest bill is an
-- earlier one) holds the balance it was opened with: every opening balance
-- of it up to that day. Loans keep their own alignment (ADR-098); friend
-- and group accounts their own openings (ADR-138).
update transactions t
   set anchor_balance = m.balance
  from (select distinct on (e.account_id) t2.id,
               (select sum(e2.amount)
                  from entries e2
                  join transactions o on o.id = e2.transaction_id
                 where e2.account_id = e.account_id and o.is_opening and o.date <= t2.date) as balance
          from transactions t2
          join entries e on e.transaction_id = t2.id
          join accounts a on a.id = e.account_id
         where t2.is_opening and a.kind in ('cash', 'bank', 'credit_card', 'investment')
           and (select count(*) from entries x where x.transaction_id = t2.id) = 1
         order by e.account_id, t2.date desc, t2.created_at desc, t2.id desc) m
 where t.id = m.id;

select sync_account_anchors(e.account_id)
  from (select distinct e.account_id
          from entries e
          join transactions t on t.id = e.transaction_id
         where t.anchor_balance is not null) e;

-- +goose Down
drop trigger if exists transactions_anchors on transactions;
drop trigger if exists entries_anchors on entries;
drop function if exists sync_anchors_of_transaction();
drop function if exists sync_anchors_of_entry();
drop function if exists sync_account_anchors(uuid);
alter table transactions drop column if exists anchor_balance;
