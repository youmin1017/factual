-- +goose Up
-- A card purchase split into instalments names the transaction its schedule
-- came from (ADR-171), so the register shows it as split and does not split
-- it twice. No foreign key: the transaction may not be saved yet when the
-- schedule is made (it is saved by the register's :w).
alter table schedules add column installment_of uuid;

-- +goose Down
alter table schedules drop column installment_of;
