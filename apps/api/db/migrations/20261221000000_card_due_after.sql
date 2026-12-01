-- +goose Up
-- A card's 繳款截止日 is either a day of the month or a number of days after
-- its statement day (結帳日 + N 天), as each bank sets it (ADR-148).
alter table credit_cards add column due_after_statement boolean not null default false;
alter table credit_cards drop constraint credit_cards_due_day_check;
alter table credit_cards add constraint credit_cards_due_day_check
    check (due_day between 1 and case when due_after_statement then 60 else 31 end);

-- +goose Down
delete from credit_cards where due_after_statement and due_day > 31;
alter table credit_cards drop constraint credit_cards_due_day_check;
alter table credit_cards add constraint credit_cards_due_day_check check (due_day between 1 and 31);
alter table credit_cards drop column due_after_statement;
