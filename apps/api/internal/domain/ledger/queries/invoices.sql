-- E-invoices (M22): each user's invoices fetched from 發票存摺 (ADR-210)
-- and what a budget learned for matching them (ADR-211, ADR-212).

-- name: GetInvoiceSource :one
select user_id, key_sealed, key_hint, expires_on, status, error, synced_at, reminded_on
  from invoice_sources where user_id = $1;

-- name: SaveInvoiceSource :exec
-- A new key starts afresh: working, no error, not reminded of.
insert into invoice_sources (user_id, key_sealed, key_hint, expires_on)
values (sqlc.arg(user_id), sqlc.arg(key_sealed), sqlc.arg(key_hint), sqlc.narg(expires_on))
on conflict (user_id) do update
   set key_sealed = excluded.key_sealed, key_hint = excluded.key_hint, expires_on = excluded.expires_on,
       status = 'ok', error = '', reminded_on = null, updated_at = now();

-- name: SetInvoiceSourceExpiry :execrows
update invoice_sources set expires_on = sqlc.narg(expires_on), reminded_on = null, updated_at = now()
 where user_id = sqlc.arg(user_id);

-- name: DeleteInvoiceSource :exec
delete from invoice_sources where user_id = $1;

-- name: MarkInvoiceSourceSynced :exec
update invoice_sources set synced_at = sqlc.arg(at)::timestamptz, status = 'ok', error = ''
 where user_id = sqlc.arg(user_id);

-- name: MarkInvoiceSourceFailed :exec
update invoice_sources set error = sqlc.arg(error) where user_id = sqlc.arg(user_id);

-- name: MarkInvoiceSourceRefused :execrows
-- Only the first refusal changes it, so it is told once.
update invoice_sources set status = 'invalid', error = sqlc.arg(error)
 where user_id = sqlc.arg(user_id) and status = 'ok';

-- name: ListInvoiceSourcesDue :many
-- Working sources not fetched since the time given.
select user_id from invoice_sources
 where status = 'ok' and (expires_on is null or expires_on >= sqlc.arg(today)::date)
   and (synced_at is null or synced_at < sqlc.arg(before)::timestamptz)
 order by synced_at nulls first;

-- name: ListInvoiceSourcesExpiring :many
-- Keys expiring by the day given and not yet reminded of.
select user_id, expires_on::date as expires_on from invoice_sources
 where status = 'ok' and expires_on is not null
   and expires_on >= sqlc.arg(today)::date and expires_on <= sqlc.arg(until)::date
   and reminded_on is distinct from expires_on;

-- name: MarkInvoiceSourceReminded :exec
update invoice_sources set reminded_on = expires_on where user_id = $1;

-- name: CountInvoices :one
select count(*)::bigint from invoices where user_id = $1;

-- name: UpsertInvoiceCarrier :one
insert into invoice_carriers (user_id, type, barcode_hash, name)
values ($1, $2, $3, $4)
on conflict (user_id, type, barcode_hash) do update set name = excluded.name
returning id;

-- name: UpsertInvoice :exec
-- What the user did with it (dismissed_at) stays.
insert into invoices (user_id, number, period, issued_at, issued_on, amount, currency, prize,
                      seller_tax_id, seller_name, seller_brand, carrier_id, items)
values (sqlc.arg(user_id), sqlc.arg(number), sqlc.arg(period), sqlc.arg(issued_at), sqlc.arg(issued_on),
        sqlc.arg(amount), sqlc.arg(currency), sqlc.arg(prize), sqlc.arg(seller_tax_id), sqlc.arg(seller_name),
        sqlc.arg(seller_brand), sqlc.narg(carrier_id), sqlc.arg(items))
on conflict (user_id, number) do update
   set period = excluded.period, issued_at = excluded.issued_at, issued_on = excluded.issued_on,
       amount = excluded.amount, currency = excluded.currency, prize = excluded.prize,
       seller_tax_id = excluded.seller_tax_id, seller_name = excluded.seller_name,
       seller_brand = excluded.seller_brand, carrier_id = excluded.carrier_id, items = excluded.items,
       fetched_at = now();

-- name: DeleteInvoicesNotIn :execrows
-- A complete period's invoices it no longer lists were voided.
delete from invoices
 where user_id = sqlc.arg(user_id) and period = sqlc.arg(period)
   and not (number = any(sqlc.arg(numbers)::text[]));

-- name: CountPeriodInvoices :one
select count(*)::bigint from invoices where user_id = $1 and period = $2;

-- name: ListInvoices :many
select id, number, period, issued_at, issued_on, amount, currency, prize, seller_tax_id, seller_name,
       seller_brand, carrier_id, items, dismissed_at
  from invoices
 where user_id = $1 and period = $2
 order by issued_at desc, number desc;

-- name: GetInvoicesByID :many
select id, number, issued_on, amount, seller_tax_id, seller_name, seller_brand, carrier_id, items
  from invoices
 where user_id = sqlc.arg(user_id) and id = any(sqlc.arg(ids)::uuid[]);

-- name: SetInvoiceDismissed :exec
update invoices set dismissed_at = case when sqlc.arg(dismissed)::boolean then now() end
 where user_id = sqlc.arg(user_id) and id = sqlc.arg(id);

-- name: ListInvoiceCarriers :many
-- The user's carriers and the account each pays from in the budget.
select c.id, c.type, c.name, ca.account_id
  from invoice_carriers c
  left join invoice_carrier_accounts ca on ca.carrier_id = c.id and ca.budget_id = sqlc.arg(budget_id)
 where c.user_id = sqlc.arg(user_id)
 order by c.type, c.name;

-- name: SetCarrierAccount :exec
insert into invoice_carrier_accounts (carrier_id, budget_id, account_id)
values ($1, $2, $3)
on conflict (carrier_id, budget_id) do update set account_id = excluded.account_id;

-- name: ClearCarrierAccount :exec
delete from invoice_carrier_accounts where carrier_id = $1 and budget_id = $2;

-- name: ListSellerPayees :many
select seller_tax_id, payee_id from invoice_seller_payees where budget_id = $1;

-- name: RememberSellerPayee :exec
insert into invoice_seller_payees (budget_id, seller_tax_id, payee_id)
values ($1, $2, $3)
on conflict (budget_id, seller_tax_id) do update set payee_id = excluded.payee_id;

-- name: MovePayeeSellers :exec
-- Merging payees keeps what was learned (ADR-211).
update invoice_seller_payees set payee_id = sqlc.arg(target_id)
 where budget_id = sqlc.arg(budget_id) and payee_id = any(sqlc.arg(source_ids)::uuid[]);

-- name: ListPayeeLastAccounts :many
-- The account each payee last paid from, among the budget's own accounts.
select distinct on (t.payee_id) t.payee_id::uuid as payee_id, e.account_id
  from transactions t
  join entries e on e.transaction_id = t.id
  join accounts a on a.id = e.account_id
 where t.budget_id = $1 and t.payee_id is not null and e.amount < 0
   and a.kind not in ('friend', 'suspense') and a.closed_at is null
 order by t.payee_id, t.date desc, t.created_at desc, e.amount;

-- name: ListInvoiceCandidates :many
-- The budget's purchases between two days without an invoice number: not an
-- opening balance or an adjustment, with a categorized entry or one on a
-- friend's account, and what they paid from the budget's own accounts.
select t.id, t.date, t.payee_id, coalesce(p.name, '')::text as payee, t.note,
       sum(-e.amount) filter (where e.amount < 0 and a.kind not in ('friend', 'suspense'))::bigint as paid,
       (array_agg(e.account_id order by e.amount) filter (where e.amount < 0 and a.kind not in ('friend', 'suspense'))
       )[1]::uuid as account_id
  from transactions t
  join entries e on e.transaction_id = t.id
  join accounts a on a.id = e.account_id
  left join payees p on p.id = t.payee_id
 where t.budget_id = sqlc.arg(budget_id) and t.date between sqlc.arg(from_date)::date and sqlc.arg(to_date)::date
   and t.invoice_number is null and t.anchor_balance is null and not t.is_opening
   and exists (select 1
                 from entries e2
                 join accounts a2 on a2.id = e2.account_id
                 left join categories c on c.id = e2.category_id
                where e2.transaction_id = t.id
                  and ((e2.category_id is not null and c.system_key is null) or a2.kind = 'friend'))
 group by t.id, p.name
having coalesce(sum(-e.amount) filter (where e.amount < 0 and a.kind not in ('friend', 'suspense')), 0) > 0;

-- name: ListInvoiceRecorded :many
-- The budget's transactions that carry any of the numbers, as a candidate is shown.
select t.id, t.date, t.payee_id, coalesce(p.name, '')::text as payee, t.note, t.invoice_number::text as number,
       coalesce(sum(-e.amount) filter (where e.amount < 0 and a.kind not in ('friend', 'suspense')), 0)::bigint as paid,
       (array_agg(e.account_id order by e.amount))[1]::uuid as account_id
  from transactions t
  join entries e on e.transaction_id = t.id
  join accounts a on a.id = e.account_id
  left join payees p on p.id = t.payee_id
 where t.budget_id = sqlc.arg(budget_id) and t.invoice_number = any(sqlc.arg(numbers)::text[])
 group by t.id, p.name;

-- name: ListInvoiceHoldersElsewhere :many
-- The caller's other budgets that recorded any of the numbers.
select t.invoice_number::text as number, b.name
  from transactions t
  join budgets b on b.id = t.budget_id
  join budget_members m on m.budget_id = t.budget_id and m.user_id = sqlc.arg(user_id)
 where t.budget_id <> sqlc.arg(budget_id) and t.invoice_number = any(sqlc.arg(numbers)::text[])
 order by b.created_at;

-- name: GetTransactionInvoice :one
select id, invoice_number, payee_id, (anchor_balance is not null or is_opening)::boolean as kept_balance
  from transactions where budget_id = $1 and id = $2;

-- name: SetTransactionInvoice :exec
update transactions set invoice_number = sqlc.narg(invoice_number), updated_at = now()
 where budget_id = sqlc.arg(budget_id) and id = sqlc.arg(id);

-- name: ClearInvoiceNumber :exec
update transactions set invoice_number = null, updated_at = now()
 where budget_id = $1 and invoice_number = $2;
