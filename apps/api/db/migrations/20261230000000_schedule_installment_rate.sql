-- +goose Up
-- The yearly rate an instalment plan charges (ADR-172), in ten-thousandths
-- of a percent as loans keep theirs (2.35% is 23500); 0 or null for one
-- without interest.
alter table schedules add column installment_rate integer
    check (installment_rate is null or installment_rate between 0 and 1000000);

-- +goose Down
alter table schedules drop column installment_rate;
