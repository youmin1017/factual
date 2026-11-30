-- +goose Up
-- What others did that concerns a user (M15), kept so they can read it again
-- later: the events of GET /events, newest 200 per user.
create table notifications (
    id         uuid primary key default gen_random_uuid(),
    user_id    uuid not null references users (id) on delete cascade,
    kind       text not null,
    text       text not null,
    created_at timestamptz not null default now(),
    read_at    timestamptz
);
create index notifications_user_idx on notifications (user_id, created_at desc);

-- +goose Down
drop table notifications;
