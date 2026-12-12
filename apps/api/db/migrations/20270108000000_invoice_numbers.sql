-- +goose Up
-- ADR-209: a transaction carries the number of the e-invoice (統一發票) it
-- paid for: two capital letters and eight digits, at most once per budget.
alter table transactions
    add column invoice_number text check (invoice_number ~ '^[A-Z]{2}[0-9]{8}$');
create unique index transactions_invoice_idx
    on transactions (budget_id, invoice_number) where invoice_number is not null;

-- +goose Down
drop index transactions_invoice_idx;
alter table transactions drop column invoice_number;
