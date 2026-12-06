-- +goose Up
-- A shared expense names its payee (ADR-162): whom the money went to, as a
-- transaction's payee, which every participant's transaction then carries;
-- the description says what it was and goes into the transaction's note.
-- Expenses saved before keep what they said as their description.
alter table shared_expenses add column payee text not null default ''
    check (char_length(payee) <= 64);

-- +goose Down
alter table shared_expenses drop column payee;
