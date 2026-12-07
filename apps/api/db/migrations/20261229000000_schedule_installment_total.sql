-- +goose Up
-- What an instalment schedule's purchase came to and in how many periods
-- (ADR-171), so the register shows the purchase's total, not only its
-- first period.
alter table schedules add column installment_total bigint,
                      add column installment_count smallint
    check (installment_count is null or installment_count between 2 and 120);

-- +goose Down
alter table schedules drop column installment_total, drop column installment_count;
