-- +goose Up
-- ADR-214: when each of a user's periods was last fetched, a period being
-- fetched when it is due rather than a year at a time.
create table invoice_periods (
    user_id    uuid not null references users (id) on delete cascade,
    period     text not null check (period ~ '^[0-9]{3}(02|04|06|08|10|12)$'),
    fetched_at timestamptz not null,
    primary key (user_id, period)
);
insert into invoice_periods (user_id, period, fetched_at)
select user_id, period, max(fetched_at) from invoices group by user_id, period;

-- ADR-215: a company (tax ID) may be recorded as several payees, its
-- brands; the latest used is the guess.
alter table invoice_seller_payees drop constraint invoice_seller_payees_pkey;
alter table invoice_seller_payees
    add column seller_name text not null default '',
    add column used_at timestamptz not null default now(),
    add primary key (budget_id, seller_tax_id, payee_id);
create index invoice_seller_payees_payee_idx on invoice_seller_payees (budget_id, payee_id);

-- ADR-217: a transaction carries any number of invoices, each number at
-- most once per budget.
create table transaction_invoices (
    budget_id      uuid not null,
    number         text not null check (number ~ '^[A-Z]{2}[0-9]{8}$'),
    transaction_id uuid not null,
    primary key (budget_id, number),
    foreign key (budget_id, transaction_id) references transactions (budget_id, id) on delete cascade
);
create index transaction_invoices_tx_idx on transaction_invoices (transaction_id);
insert into transaction_invoices (budget_id, number, transaction_id)
select budget_id, invoice_number, id from transactions where invoice_number is not null;
drop index transactions_invoice_idx;
alter table transactions drop column invoice_number;

-- +goose Down
alter table transactions
    add column invoice_number text check (invoice_number ~ '^[A-Z]{2}[0-9]{8}$');
update transactions t set invoice_number = (
    select min(number) from transaction_invoices ti where ti.transaction_id = t.id);
create unique index transactions_invoice_idx
    on transactions (budget_id, invoice_number) where invoice_number is not null;
drop table transaction_invoices;

drop index invoice_seller_payees_payee_idx;
delete from invoice_seller_payees s
 where exists (select 1 from invoice_seller_payees o
                where o.budget_id = s.budget_id and o.seller_tax_id = s.seller_tax_id
                  and (o.used_at, o.payee_id::text) > (s.used_at, s.payee_id::text));
alter table invoice_seller_payees drop constraint invoice_seller_payees_pkey;
alter table invoice_seller_payees drop column seller_name, drop column used_at,
    add primary key (budget_id, seller_tax_id);

drop table invoice_periods;
