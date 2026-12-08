-- +goose Up
-- Where a transaction stands among those of its day (ADR-178): lower is
-- earlier, set when the register moves transactions within a day; null
-- for one never moved, which comes after those that were, in the order
-- they were made.
alter table transactions add column day_order integer
    check (day_order is null or day_order >= 0);

-- +goose Down
alter table transactions drop column day_order;
