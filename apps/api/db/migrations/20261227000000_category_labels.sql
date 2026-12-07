-- +goose Up
-- Categories carry labels (ADR-164): short names that group categories
-- across the tree (車 over 油錢, 車貸, 車險...), summed on the budget page.
-- The API trims them, keeps each once and checks their length and
-- characters; the database only bounds how many.
alter table categories add column labels text[] not null default '{}'
    check (cardinality(labels) <= 8);

-- +goose Down
alter table categories drop column labels;
