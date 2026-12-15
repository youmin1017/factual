-- +goose Up
-- ADR-228: whether a payee is a person (someone splitting with the user,
-- named on settlements) or a business (a shop, a company, an office), as
-- the user says on the 收付款對象 page; null until they do, the page then
-- showing what the server guesses.
create type payee_kind as enum ('person', 'business');
alter table payees add column kind payee_kind;

-- +goose Down
alter table payees drop column kind;
drop type payee_kind;
