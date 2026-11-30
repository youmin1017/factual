-- +goose Up
-- Pre-approved emails (ADR-133): someone signing in with a provider whose
-- emails are trusted, with a verified email on this list, gets an account
-- at once; the entry is then used up.
alter table oidc_providers add column trust_email boolean not null default false;
create table approved_emails (
    id         uuid primary key,
    email      text not null check (email <> ''),
    note       text not null default '',
    created_by uuid not null references users (id) on delete cascade,
    created_at timestamptz not null default now(),
    used_at    timestamptz,
    used_by    uuid references users (id) on delete set null
);
create unique index approved_emails_open_key on approved_emails (lower(email)) where used_at is null;

-- +goose Down
drop table approved_emails;
alter table oidc_providers drop column trust_email;
