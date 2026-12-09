-- +goose Up
-- People start in groups (ADR-193): a placeholder added to a group is a
-- member there, not a friend of its creator's, until they split with them
-- directly. Until now every placeholder was a friend; those whose
-- friendship holds nothing (in a group, without a direct expense, even a
-- deleted one, an entry or schedule line in a friend account, a goal kept
-- there or a share link) become only group members: their empty friend
-- accounts and the friendship go.
create temporary table group_only on commit drop as
select p.id as placeholder, p.created_by as creator
  from users p
  join friendships f on f.status = 'accepted'
                    and f.user_a = least(p.id, p.created_by) and f.user_b = greatest(p.id, p.created_by)
 where p.username is null and p.created_by is not null
   and exists (select 1 from group_members gm where gm.user_id = p.id and gm.left_at is null)
   and not exists (select 1 from shared_expense_shares s join shared_expenses se on se.id = s.expense_id
                    where se.group_id is null and s.user_id = p.id)
   and not exists (select 1 from shared_expense_payers x join shared_expenses se on se.id = x.expense_id
                    where se.group_id is null and x.user_id = p.id)
   and not exists (select 1 from accounts a join entries e on e.account_id = a.id where a.friend_user_id = p.id)
   and not exists (select 1 from accounts a join schedule_entries e on e.account_id = a.id where a.friend_user_id = p.id)
   and not exists (select 1 from accounts a join goals g on g.linked_account_id = a.id where a.friend_user_id = p.id)
   and not exists (select 1 from share_links l where l.friend_id = p.id);

delete from accounts a
 using group_only g
 where a.friend_user_id = g.placeholder and a.kind = 'friend';

delete from friendships f
 using group_only g
 where f.user_a = least(g.placeholder, g.creator) and f.user_b = greatest(g.placeholder, g.creator);

-- +goose Down
-- The friendships and accounts are not made again: a person only in groups
-- is still a member there, and becomes a friend by being made one.
select 1;
