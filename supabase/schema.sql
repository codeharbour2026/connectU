-- connectU v1 database setup
-- Run this whole file in Supabase Dashboard -> SQL Editor.
-- This creates the initial schema, RLS policies and invitation RPCs.

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default 'Student',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 70),
  description text check (description is null or char_length(description) <= 180),
  owner_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.group_members (
  group_id uuid not null references public.groups(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member' check (role in ('owner','member')),
  joined_at timestamptz not null default now(),
  primary key (group_id, user_id)
);

create table if not exists public.group_invites (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  token_hash bytea not null unique,
  created_by uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  used_by uuid references auth.users(id) on delete set null,
  check (expires_at > created_at)
);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 4000),
  created_at timestamptz not null default now()
);

create index if not exists group_members_user_id_idx on public.group_members(user_id);
create index if not exists messages_group_created_idx on public.messages(group_id, created_at);
create index if not exists group_invites_group_id_idx on public.group_invites(group_id);

-- Create a profile automatically when someone signs up.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, display_name)
  values (
    new.id,
    coalesce(nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''), 'Student')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created_connectu on auth.users;
create trigger on_auth_user_created_connectu
after insert on auth.users
for each row execute function public.handle_new_user();

-- Group creation is atomic: the creator is added as owner in the same transaction.
create or replace function public.create_group(p_name text, p_description text default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_group_id uuid;
begin
  if v_user is null then raise exception 'You must be signed in.'; end if;
  if p_name is null or char_length(trim(p_name)) not between 1 and 70 then
    raise exception 'Group name must be between 1 and 70 characters.';
  end if;
  insert into public.groups(name, description, owner_id)
  values (trim(p_name), nullif(trim(p_description), ''), v_user)
  returning id into v_group_id;
  insert into public.group_members(group_id, user_id, role)
  values (v_group_id, v_user, 'owner');
  return v_group_id;
end;
$$;

-- Generate a random, single-use invitation. Only the group owner can create one.
-- The raw key is returned once; only its SHA-256 hash is stored in the database.
create or replace function public.create_group_invite(p_group_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_code text;
begin
  if v_user is null then raise exception 'You must be signed in.'; end if;
  if not exists (
    select 1 from public.groups
    where id = p_group_id and owner_id = v_user
  ) then raise exception 'Only the group owner can create invitations.'; end if;

  v_code := 'CU-' || upper(encode(extensions.gen_random_bytes(12), 'hex'));
  insert into public.group_invites(group_id, token_hash, created_by, expires_at)
  values (
    p_group_id,
    extensions.digest(convert_to(v_code, 'UTF8'), 'sha256'),
    v_user,
    now() + interval '48 hours'
  );
  return v_code;
end;
$$;

-- Redeem an invitation exactly once. Row locking prevents two people using it
-- simultaneously; membership and used_at are committed atomically.
create or replace function public.redeem_group_invite(p_code text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_invite public.group_invites%rowtype;
begin
  if v_user is null then raise exception 'You must be signed in.'; end if;
  if p_code is null or char_length(trim(p_code)) < 10 then
    raise exception 'Enter a valid invitation key.';
  end if;

  select * into v_invite
  from public.group_invites
  where token_hash = extensions.digest(convert_to(upper(trim(p_code)), 'UTF8'), 'sha256')
  for update;

  if not found then raise exception 'That invitation key is invalid.'; end if;
  if v_invite.used_at is not null then raise exception 'That invitation key has already been used.'; end if;
  if v_invite.expires_at <= now() then raise exception 'That invitation key has expired.'; end if;
  if exists (
    select 1 from public.group_members
    where group_id = v_invite.group_id and user_id = v_user
  ) then raise exception 'You are already in this group.'; end if;

  insert into public.group_members(group_id, user_id, role)
  values (v_invite.group_id, v_user, 'member');

  update public.group_invites
  set used_at = now(), used_by = v_user
  where id = v_invite.id;

  return v_invite.group_id;
end;
$$;

-- Small SECURITY DEFINER predicates avoid recursive RLS when policies
-- need to inspect group_members or profiles. They only answer membership questions.
create or replace function public.is_group_member(p_group_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.group_members gm
    where gm.group_id = p_group_id and gm.user_id = (select auth.uid())
  );
$$;

create or replace function public.are_groupmates(p_profile_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    p_profile_id = (select auth.uid())
    or exists (
      select 1
      from public.group_members mine
      join public.group_members theirs on theirs.group_id = mine.group_id
      where mine.user_id = (select auth.uid())
        and theirs.user_id = p_profile_id
    );
$$;

revoke all on function public.is_group_member(uuid) from public, anon;
revoke all on function public.are_groupmates(uuid) from public, anon;
grant execute on function public.is_group_member(uuid) to authenticated;
grant execute on function public.are_groupmates(uuid) to authenticated;

-- Row Level Security: every exposed table is protected.
alter table public.profiles enable row level security;
alter table public.groups enable row level security;
alter table public.group_members enable row level security;
alter table public.group_invites enable row level security;
alter table public.messages enable row level security;

drop policy if exists "Profiles visible to self and groupmates" on public.profiles;
create policy "Profiles visible to self and groupmates"
on public.profiles for select to authenticated
using (public.are_groupmates(id));

drop policy if exists "Users update own profile" on public.profiles;
create policy "Users update own profile"
on public.profiles for update to authenticated
using (id = (select auth.uid()))
with check (id = (select auth.uid()));

drop policy if exists "Members can view their groups" on public.groups;
create policy "Members can view their groups"
on public.groups for select to authenticated
using (public.is_group_member(id));

drop policy if exists "Owners can update their groups" on public.groups;
create policy "Owners can update their groups"
on public.groups for update to authenticated
using (owner_id = (select auth.uid()))
with check (owner_id = (select auth.uid()));

drop policy if exists "Owners can delete their groups" on public.groups;
create policy "Owners can delete their groups"
on public.groups for delete to authenticated
using (owner_id = (select auth.uid()));

drop policy if exists "Members can view group membership" on public.group_members;
create policy "Members can view group membership"
on public.group_members for select to authenticated
using (public.is_group_member(group_id));

drop policy if exists "Owners can view their invitations" on public.group_invites;
create policy "Owners can view their invitations"
on public.group_invites for select to authenticated
using (
  exists (
    select 1 from public.groups g
    where g.id = group_invites.group_id and g.owner_id = (select auth.uid())
  )
);

drop policy if exists "Members can read group messages" on public.messages;
create policy "Members can read group messages"
on public.messages for select to authenticated
using (public.is_group_member(group_id));

drop policy if exists "Members can send messages as themselves" on public.messages;
create policy "Members can send messages as themselves"
on public.messages for insert to authenticated
with check (
  sender_id = (select auth.uid())
  and public.is_group_member(group_id)
);

-- Restrict RPC execution to signed-in users. These SECURITY DEFINER functions
-- validate auth.uid() internally and expose no general-purpose privileged access.
revoke all on function public.create_group(text, text) from public, anon;
revoke all on function public.create_group_invite(uuid) from public, anon;
revoke all on function public.redeem_group_invite(text) from public, anon;
grant execute on function public.create_group(text, text) to authenticated;
grant execute on function public.create_group_invite(uuid) to authenticated;
grant execute on function public.redeem_group_invite(text) to authenticated;

grant select on public.profiles, public.groups, public.group_members, public.group_invites, public.messages to authenticated;
grant update (display_name, updated_at) on public.profiles to authenticated;
grant update (name, description) on public.groups to authenticated;
grant insert (group_id, sender_id, body) on public.messages to authenticated;

-- Enable Realtime for group chat. The conditional avoids duplicate publication entries.
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'messages'
  ) then
    alter publication supabase_realtime add table public.messages;
  end if;
end $$;

-- Quick verification after running:
-- select tablename, rowsecurity
-- from pg_tables
-- where schemaname = 'public'
--   and tablename in ('profiles','groups','group_members','group_invites','messages')
-- order by tablename;
