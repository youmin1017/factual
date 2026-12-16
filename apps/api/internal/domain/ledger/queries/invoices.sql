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

-- name: ListInvoiceSourcesWorking :many
-- Sources whose key is neither refused nor expired.
select user_id from invoice_sources
 where status = 'ok' and (expires_on is null or expires_on >= sqlc.arg(today)::date)
 order by synced_at nulls first;

-- name: ListInvoicePeriods :many
-- When each of the periods was last fetched (ADR-214); a period never
-- fetched has no row.
select period, fetched_at from invoice_periods
 where user_id = sqlc.arg(user_id) and period = any(sqlc.arg(periods)::text[]);

-- name: MarkInvoicePeriodFetched :exec
insert into invoice_periods (user_id, period, fetched_at)
values (sqlc.arg(user_id), sqlc.arg(period), sqlc.arg(at)::timestamptz)
on conflict (user_id, period) do update set fetched_at = excluded.fetched_at;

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
-- The caller's invoices by id or by number (the connector names them so).
select id, number, issued_on, amount, seller_tax_id, seller_name, seller_brand, carrier_id, items
  from invoices
 where user_id = sqlc.arg(user_id)
   and (id = any(sqlc.arg(ids)::uuid[]) or number = any(sqlc.arg(numbers)::text[]));

-- name: ListMyInvoicesByNumber :many
-- The caller's invoices with these numbers: what a transaction carrying
-- them has explained (ADR-217), its items (ADR-218), its seller (ADR-215).
select number, issued_at, amount, seller_tax_id, seller_name, items
  from invoices
 where user_id = sqlc.arg(user_id) and number = any(sqlc.arg(numbers)::text[])
 order by issued_at, number;

-- name: SetInvoiceDismissed :exec
update invoices set dismissed_at = case when sqlc.arg(dismissed)::boolean then now() end
 where user_id = sqlc.arg(user_id) and id = sqlc.arg(id);

-- name: ListInvoiceCarriers :many
-- The user's carriers and the account each pays from in the budget, with
-- how many invoices each has and the last one's day (ADR-216).
select c.id, c.type, c.name, ca.account_id,
       count(i.id)::bigint as invoices, coalesce(max(i.issued_on)::text, '')::text as last_on
  from invoice_carriers c
  left join invoice_carrier_accounts ca on ca.carrier_id = c.id and ca.budget_id = sqlc.arg(budget_id)
  left join invoices i on i.carrier_id = c.id
 where c.user_id = sqlc.arg(user_id)
 group by c.id, ca.account_id
 order by c.type, c.name;

-- name: SetCarrierAccount :exec
insert into invoice_carrier_accounts (carrier_id, budget_id, account_id)
values ($1, $2, $3)
on conflict (carrier_id, budget_id) do update set account_id = excluded.account_id;

-- name: ClearCarrierAccount :exec
delete from invoice_carrier_accounts where carrier_id = $1 and budget_id = $2;

-- name: ListSellerPayees :many
-- The payees each tax ID was recorded as, the latest first (ADR-215).
select s.seller_tax_id, s.payee_id, s.seller_name, p.name as payee
  from invoice_seller_payees s
  join payees p on p.id = s.payee_id
 where s.budget_id = $1
 order by s.seller_tax_id, s.used_at desc, p.name;

-- name: RememberSellerPayee :exec
insert into invoice_seller_payees (budget_id, seller_tax_id, payee_id, seller_name, used_at)
values (sqlc.arg(budget_id), sqlc.arg(seller_tax_id), sqlc.arg(payee_id), sqlc.arg(seller_name), now())
on conflict (budget_id, seller_tax_id, payee_id) do update
   set used_at = now(),
       seller_name = coalesce(nullif(excluded.seller_name, ''), invoice_seller_payees.seller_name);

-- name: MovePayeeSellers :exec
-- Merging payees keeps what was learned (ADR-211): the sources' companies
-- become the target's (their own rows go with them).
insert into invoice_seller_payees (budget_id, seller_tax_id, payee_id, seller_name, used_at)
select distinct on (src.seller_tax_id) src.budget_id, src.seller_tax_id, sqlc.arg(target_id)::uuid, src.seller_name, src.used_at
  from invoice_seller_payees src
 where src.budget_id = sqlc.arg(budget_id) and src.payee_id = any(sqlc.arg(source_ids)::uuid[])
 order by src.seller_tax_id, src.used_at desc
on conflict (budget_id, seller_tax_id, payee_id) do update
   set used_at = greatest(invoice_seller_payees.used_at, excluded.used_at),
       seller_name = coalesce(nullif(invoice_seller_payees.seller_name, ''), excluded.seller_name);

-- name: ListPayeeSellers :many
-- The companies learned for each payee (the 收付款對象 page, ADR-215).
select payee_id, seller_tax_id, seller_name
  from invoice_seller_payees
 where budget_id = $1
 order by payee_id, used_at desc, seller_tax_id;

-- name: ForgetPayeeSeller :execrows
delete from invoice_seller_payees
 where budget_id = sqlc.arg(budget_id) and payee_id = sqlc.arg(payee_id) and seller_tax_id = sqlc.arg(seller_tax_id);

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
-- The budget's purchases between two days: not an opening balance or an
-- adjustment, with a categorized entry or one on a friend's account, what
-- they paid from the budget's own accounts and the invoices they carry.
-- Their category is the one that spent most (the nil id for none).
-- What a shared expense's transaction pays from the suspense account is
-- what the owner paid and has not said from where (unconfirmed, ADR-223).
select t.id, t.date, t.payee_id, coalesce(p.name, '')::text as payee, t.note,
       sum(-e.amount) filter (where e.amount < 0 and a.kind <> 'friend')::bigint as paid,
       (array_agg(e.account_id order by e.amount) filter (where e.amount < 0 and a.kind <> 'friend')
       )[1]::uuid as account_id,
       coalesce((array_agg(e.category_id order by e.amount) filter (where e.category_id is not null))[1],
                '00000000-0000-0000-0000-000000000000')::uuid as category_id,
       coalesce(bool_or(a.kind = 'suspense' and e.amount < 0), false)::boolean as unconfirmed,
       coalesce((select array_agg(ti.number order by ti.number) from transaction_invoices ti where ti.transaction_id = t.id),
                '{}')::text[] as numbers
  from transactions t
  join entries e on e.transaction_id = t.id
  join accounts a on a.id = e.account_id
  left join payees p on p.id = t.payee_id
 where t.budget_id = sqlc.arg(budget_id) and t.date between sqlc.arg(from_date)::date and sqlc.arg(to_date)::date
   and t.anchor_balance is null and not t.is_opening
   and exists (select 1
                 from entries e2
                 join accounts a2 on a2.id = e2.account_id
                 left join categories c on c.id = e2.category_id
                where e2.transaction_id = t.id
                  and ((e2.category_id is not null and c.system_key is null) or a2.kind = 'friend'))
 group by t.id, p.name
having coalesce(sum(-e.amount) filter (where e.amount < 0 and a.kind <> 'friend'), 0) > 0;

-- name: ListInvoiceRecorded :many
-- The budget's transactions that carry any of the numbers, as a candidate
-- is shown, with all the numbers each carries and the category that spent
-- most (the nil id for none).
select ti.number, t.id, t.date, t.payee_id, coalesce(p.name, '')::text as payee, t.note,
       coalesce(sum(-e.amount) filter (where e.amount < 0 and a.kind <> 'friend'), 0)::bigint as paid,
       (array_agg(e.account_id order by e.amount))[1]::uuid as account_id,
       coalesce((array_agg(e.category_id order by e.amount) filter (where e.category_id is not null))[1],
                '00000000-0000-0000-0000-000000000000')::uuid as category_id,
       coalesce(bool_or(a.kind = 'suspense' and e.amount < 0), false)::boolean as unconfirmed,
       coalesce((select array_agg(x.number order by x.number) from transaction_invoices x where x.transaction_id = t.id),
                '{}')::text[] as numbers
  from transaction_invoices ti
  join transactions t on t.id = ti.transaction_id
  join entries e on e.transaction_id = t.id
  join accounts a on a.id = e.account_id
  left join payees p on p.id = t.payee_id
 where ti.budget_id = sqlc.arg(budget_id) and ti.number = any(sqlc.arg(numbers)::text[])
 group by ti.number, t.id, p.name;

-- name: ListInvoiceHoldersElsewhere :many
-- The caller's other budgets that recorded any of the numbers.
select ti.number, b.name
  from transaction_invoices ti
  join budgets b on b.id = ti.budget_id
  join budget_members m on m.budget_id = ti.budget_id and m.user_id = sqlc.arg(user_id)
 where ti.budget_id <> sqlc.arg(budget_id) and ti.number = any(sqlc.arg(numbers)::text[])
 order by b.created_at;

-- name: GetLinkTarget :one
-- A transaction an invoice is linked to: whether it may be, and what of it
-- linking may change (ADR-215, ADR-218).
select id, payee_id, note, (anchor_balance is not null or is_opening)::boolean as kept_balance
  from transactions where budget_id = $1 and id = $2;

-- name: LinkInvoiceNumber :exec
-- The number goes on the transaction, coming off another that had it.
insert into transaction_invoices (budget_id, number, transaction_id)
values (sqlc.arg(budget_id), sqlc.arg(number), sqlc.arg(transaction_id))
on conflict (budget_id, number) do update set transaction_id = excluded.transaction_id;

-- name: NamePaymentAccount :execrows
-- The account that paid a transaction still paying from the budget's
-- suspense account (ADR-140, ADR-223): its payment moves there, as naming
-- it in the register does.
update entries e
   set account_id = sqlc.arg(account_id)
  from accounts a
 where e.budget_id = sqlc.arg(budget_id) and e.transaction_id = sqlc.arg(transaction_id)
   and a.id = e.account_id and a.kind = 'suspense' and e.category_id is null;

-- name: UnlinkInvoiceNumber :exec
delete from transaction_invoices where budget_id = $1 and number = $2;

-- name: ListTransactionNumbers :many
select number from transaction_invoices where budget_id = $1 and transaction_id = $2 order by number;

-- name: SetTransactionPayee :exec
update transactions set payee_id = sqlc.narg(payee_id), updated_at = now()
 where budget_id = sqlc.arg(budget_id) and id = sqlc.arg(id);

-- name: SetTransactionNote :exec
update transactions set note = sqlc.arg(note), updated_at = now()
 where budget_id = sqlc.arg(budget_id) and id = sqlc.arg(id);
