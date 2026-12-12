-- +goose Up
-- ADR-210: each user's e-invoices, fetched by the API from the 發票存摺
-- app's MCP server with a key of the user's own, and (ADR-211, ADR-212)
-- what each budget learned for matching them to its transactions.

-- The user's key: sealed with FACTUAL_ENCRYPTION_KEY, never answered.
create table invoice_sources (
    user_id     uuid primary key references users (id) on delete cascade,
    key_sealed  text not null,
    key_hint    text not null,                 -- its last four characters, to recognise it
    expires_on  date,                          -- as the app said when it was made
    status      text not null default 'ok' check (status in ('ok', 'invalid')),
    error       text not null default '',      -- why the last fetch failed
    synced_at   timestamptz,                   -- the last complete fetch
    reminded_on date,                          -- the expiry reminder was sent for this date
    created_at  timestamptz not null default now(),
    updated_at  timestamptz not null default now()
);

-- A carrier is its type and code (kept as the code's SHA-256); its name in
-- the app is only shown.
create table invoice_carriers (
    id           uuid primary key default gen_random_uuid(),
    user_id      uuid not null references users (id) on delete cascade,
    type         text not null,
    barcode_hash bytea not null,
    name         text not null default '',
    unique (user_id, type, barcode_hash)
);

create table invoices (
    id            uuid primary key default gen_random_uuid(),
    user_id       uuid not null references users (id) on delete cascade,
    number        text not null check (number ~ '^[A-Z]{2}[0-9]{8}$'),
    period        text not null check (period ~ '^[0-9]{3}(02|04|06|08|10|12)$'),
    issued_at     timestamptz not null,
    issued_on     date not null,               -- the day in Taiwan
    amount        bigint not null,             -- TWD
    currency      text not null default 'TWD',
    prize         bigint not null default 0,   -- what it won
    seller_tax_id text not null default '',
    seller_name   text not null default '',
    seller_brand  text not null default '',
    carrier_id    uuid references invoice_carriers (id) on delete set null,
    items         jsonb not null default '[]',
    dismissed_at  timestamptz,                 -- the user will not record it
    fetched_at    timestamptz not null default now(),
    unique (user_id, number)
);
create index invoices_period_idx on invoices (user_id, period, issued_at desc);

-- The account a carrier that is a means of payment (a 悠遊卡) pays from,
-- per budget.
create table invoice_carrier_accounts (
    carrier_id uuid not null references invoice_carriers (id) on delete cascade,
    budget_id  uuid not null references budgets (id) on delete cascade,
    account_id uuid not null,
    primary key (carrier_id, budget_id),
    foreign key (budget_id, account_id) references accounts (budget_id, id) on delete cascade
);

-- The payee a budget records a seller as, learned from invoices recorded.
create table invoice_seller_payees (
    budget_id     uuid not null references budgets (id) on delete cascade,
    seller_tax_id text not null check (seller_tax_id <> ''),
    payee_id      uuid not null,
    primary key (budget_id, seller_tax_id),
    foreign key (budget_id, payee_id) references payees (budget_id, id) on delete cascade
);

-- +goose Down
drop table invoice_seller_payees;
drop table invoice_carrier_accounts;
drop table invoices;
drop table invoice_carriers;
drop table invoice_sources;
