-- ============================================================
-- BITELOG: GROUP MANAGEMENT
-- ============================================================
-- Adds:
--   1. group_removals   a small "tombstone" per user per group, so a
--                       user who was removed / left / whose group was
--                       deleted can still see an empty "skeleton" of it
--                       (like WhatsApp) and delete it from their list.
--   2. A trigger that clears the tombstone if the user joins again.
--   3. Four RPCs (all security definer, all checked server-side):
--        remove_group_member(group, user)   owner only
--        delete_group(group)                owner only
--        leave_group(group)                 non-owner members
--        dismiss_removed_group(group)       the removed user, to
--                                           delete the skeleton
--
-- Nothing existing is modified. group_members keeps meaning
-- "current members only", so leaderboards, progress, notifications
-- and RLS policies keep working exactly as before.
-- ============================================================


-- ============================================================
-- 1. GROUP REMOVALS
-- ============================================================

create table public.group_removals (
    id uuid primary key default gen_random_uuid(),

    -- No foreign key on purpose: the group itself may be deleted
    -- while this record must survive.
    group_id uuid not null,

    user_id uuid not null
        references public.profiles(id)
        on delete cascade,

    -- Snapshot, because the user can no longer read the group row.
    group_name text not null,

    -- removed       the owner removed this user
    -- left          the user left on their own
    -- group_deleted the owner deleted the whole group
    reason text not null,

    removed_by uuid
        references public.profiles(id)
        on delete set null,

    removed_at timestamptz not null default now(),

    constraint group_removals_reason_valid
        check (reason in ('removed', 'left', 'group_deleted')),

    constraint group_removals_unique
        unique (group_id, user_id)
);

create index group_removals_user_idx
    on public.group_removals (user_id, removed_at desc);


-- ============================================================
-- 2. ROW LEVEL SECURITY + PERMISSIONS
-- ============================================================

alter table public.group_removals enable row level security;

-- Users can only see their own removal records.
-- All writes go through the RPCs below.
create policy "Users can view their own group removals"
on public.group_removals
for select
to authenticated
using (auth.uid() = user_id);

revoke all on table public.group_removals
from public, anon, authenticated;

grant select on table public.group_removals to authenticated;
grant all on table public.group_removals to service_role;


-- ============================================================
-- 3. CLEAR THE TOMBSTONE WHEN A USER JOINS THE GROUP AGAIN
-- ============================================================
-- Covers the case: owner removes someone, later invites them back,
-- they accept. The skeleton must disappear.

create or replace function public.clear_group_removal_on_join()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    delete from public.group_removals gr
    where gr.group_id = new.group_id
      and gr.user_id = new.user_id;

    return new;
end;
$$;

revoke all on function public.clear_group_removal_on_join()
from public, anon, authenticated;

drop trigger if exists group_members_clear_removal
on public.group_members;

create trigger group_members_clear_removal
after insert on public.group_members
for each row
execute function public.clear_group_removal_on_join();


-- ============================================================
-- 4. REMOVE A MEMBER (OWNER ONLY)
-- ============================================================

create or replace function public.remove_group_member(
    p_group_id uuid,
    p_user_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user_id uuid;
    v_group_name text;
    v_created_by uuid;
begin
    v_user_id := auth.uid();

    if v_user_id is null then
        raise exception 'You must be signed in to remove a member';
    end if;

    select g.name, g.created_by
    into v_group_name, v_created_by
    from public.groups g
    where g.id = p_group_id;

    if not found then
        raise exception 'Group not found';
    end if;

    if v_created_by <> v_user_id then
        raise exception 'Only the group owner can remove members';
    end if;

    if p_user_id is null or p_user_id = v_user_id then
        raise exception 'You cannot remove yourself. Delete the group instead';
    end if;

    delete from public.group_members gm
    where gm.group_id = p_group_id
      and gm.user_id = p_user_id;

    if not found then
        raise exception 'That person is not a member of this group';
    end if;

    -- Leave a tombstone so the removed user sees the skeleton.
    insert into public.group_removals (
        group_id,
        user_id,
        group_name,
        reason,
        removed_by
    )
    values (
        p_group_id,
        p_user_id,
        v_group_name,
        'removed',
        v_user_id
    )
    on conflict (group_id, user_id) do update
    set group_name = excluded.group_name,
        reason = excluded.reason,
        removed_by = excluded.removed_by,
        removed_at = now();

    -- Invitations the removed person sent are no longer valid.
    update public.group_invitations gi
    set status = 'cancelled',
        responded_at = now()
    where gi.group_id = p_group_id
      and gi.inviter_user_id = p_user_id
      and gi.status = 'pending';
end;
$$;


-- ============================================================
-- 5. DELETE THE WHOLE GROUP (OWNER ONLY)
-- ============================================================

create or replace function public.delete_group(p_group_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user_id uuid;
    v_group_name text;
    v_created_by uuid;
begin
    v_user_id := auth.uid();

    if v_user_id is null then
        raise exception 'You must be signed in to delete a group';
    end if;

    select g.name, g.created_by
    into v_group_name, v_created_by
    from public.groups g
    where g.id = p_group_id;

    if not found then
        raise exception 'Group not found';
    end if;

    if v_created_by <> v_user_id then
        raise exception 'Only the group owner can delete this group';
    end if;

    -- Every other member keeps a skeleton saying the group was deleted,
    -- so it does not just vanish from their list without explanation.
    insert into public.group_removals (
        group_id,
        user_id,
        group_name,
        reason,
        removed_by
    )
    select
        gm.group_id,
        gm.user_id,
        v_group_name,
        'group_deleted',
        v_user_id
    from public.group_members gm
    where gm.group_id = p_group_id
      and gm.user_id <> v_user_id
    on conflict (group_id, user_id) do update
    set group_name = excluded.group_name,
        reason = excluded.reason,
        removed_by = excluded.removed_by,
        removed_at = now();

    -- Cascades to group_members and group_invitations.
    delete from public.groups g
    where g.id = p_group_id;
end;
$$;


-- ============================================================
-- 6. LEAVE A GROUP (NON-OWNER MEMBERS)
-- ============================================================

create or replace function public.leave_group(p_group_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user_id uuid;
    v_group_name text;
    v_created_by uuid;
begin
    v_user_id := auth.uid();

    if v_user_id is null then
        raise exception 'You must be signed in to leave a group';
    end if;

    select g.name, g.created_by
    into v_group_name, v_created_by
    from public.groups g
    where g.id = p_group_id;

    if not found then
        raise exception 'Group not found';
    end if;

    if v_created_by = v_user_id then
        raise exception 'Group owners cannot leave. Delete the group instead';
    end if;

    delete from public.group_members gm
    where gm.group_id = p_group_id
      and gm.user_id = v_user_id;

    if not found then
        raise exception 'You are not a member of this group';
    end if;

    insert into public.group_removals (
        group_id,
        user_id,
        group_name,
        reason,
        removed_by
    )
    values (
        p_group_id,
        v_user_id,
        v_group_name,
        'left',
        v_user_id
    )
    on conflict (group_id, user_id) do update
    set group_name = excluded.group_name,
        reason = excluded.reason,
        removed_by = excluded.removed_by,
        removed_at = now();

    update public.group_invitations gi
    set status = 'cancelled',
        responded_at = now()
    where gi.group_id = p_group_id
      and gi.inviter_user_id = v_user_id
      and gi.status = 'pending';
end;
$$;


-- ============================================================
-- 7. DELETE THE SKELETON FROM MY LIST
-- ============================================================

create or replace function public.dismiss_removed_group(p_group_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
    if auth.uid() is null then
        return;
    end if;

    delete from public.group_removals gr
    where gr.group_id = p_group_id
      and gr.user_id = auth.uid();
end;
$$;


-- ============================================================
-- 8. FUNCTION PERMISSIONS
-- ============================================================

revoke all on function
    public.remove_group_member(uuid, uuid),
    public.delete_group(uuid),
    public.leave_group(uuid),
    public.dismiss_removed_group(uuid)
from public, anon, authenticated;

grant execute on function public.remove_group_member(uuid, uuid)
    to authenticated;

grant execute on function public.delete_group(uuid)
    to authenticated;

grant execute on function public.leave_group(uuid)
    to authenticated;

grant execute on function public.dismiss_removed_group(uuid)
    to authenticated;


-- ============================================================
-- END OF GROUP MANAGEMENT
-- ============================================================
