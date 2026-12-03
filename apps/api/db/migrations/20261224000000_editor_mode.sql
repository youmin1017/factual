-- +goose Up
-- How the grids are edited (ADR-154): Vim keys, standard (pointer, touch and
-- ordinary keys), or auto (Vim with a fine pointer, standard on touch screens).
alter table users add column editor_mode text not null default 'auto'
    check (editor_mode in ('auto', 'vim', 'standard'));

-- +goose Down
alter table users drop column editor_mode;
