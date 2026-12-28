-- +goose Up
-- The last four digits of a card's number (ADR-245), by which a bank's
-- notification names the card; unknown when null.
alter table credit_cards add column last_four text check (last_four ~ '^[0-9]{4}$');

-- +goose Down
alter table credit_cards drop column last_four;
