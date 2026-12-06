-- Administrarea globala a grupurilor, cererile de membri si eliminarea cotelor.
insert into public.app_functions (key, kind, admin_implicit)
values ('grupuri.gestionare', 'administrare', false);

alter table public.groups add column is_enabled boolean not null default true;
alter table public.group_members add column delegate_all_admins boolean not null default false;
update public.group_members m
set delegate_all_admins = true
from public.profiles p
where p.id = m.profile_id and p.auth_user_id is null;

create table public.group_membership_conflicts (
  id bigint generated always as identity primary key,
  profile_id uuid not null,
  group_kind public.group_kind not null,
  kept_group_id uuid not null,
  removed_group_id uuid not null,
  recorded_at timestamptz not null default now(),
  resolved_at timestamptz
);

create table public.group_schedule_delegations (
  group_id uuid not null references public.groups (id) on delete cascade,
  member_profile_id uuid not null references public.profiles (id) on delete cascade,
  administrator_profile_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (group_id, member_profile_id, administrator_profile_id)
);

create table public.group_member_requests (
  id uuid primary key default gen_random_uuid(),
  requested_by uuid not null references public.profiles (id) on delete cascade,
  group_id uuid references public.groups (id) on delete set null,
  group_kind public.group_kind not null,
  group_name text,
  display_name text not null,
  display_name_lookup text not null check (display_name_lookup ~ '^[0-9a-f]{64}$'),
  last_name text,
  first_name text,
  email text,
  email_lookup text check (email_lookup is null or email_lookup ~ '^[0-9a-f]{64}$'),
  phone text,
  phone_lookup text check (phone_lookup is null or phone_lookup ~ '^[0-9a-f]{64}$'),
  status text not null default 'in_asteptare' check (status in ('in_asteptare', 'acceptata', 'respinsa')),
  created_profile_id uuid references public.profiles (id) on delete set null,
  decided_by uuid references public.profiles (id) on delete set null,
  requested_at timestamptz not null default now(),
  decided_at timestamptz,
  check (public.is_sealed_pair(display_name, display_name_lookup, true)),
  check (public.is_sealed_value(group_name) or group_name is null),
  check (public.is_sealed_value(last_name) or last_name is null),
  check (public.is_sealed_value(first_name) or first_name is null),
  check (public.is_sealed_pair(email, email_lookup, false)),
  check (public.is_sealed_pair(phone, phone_lookup, false))
);

create index group_member_requests_pending_idx on public.group_member_requests (requested_at)
  where status = 'in_asteptare';
create unique index group_member_requests_email_pending_idx on public.group_member_requests (email_lookup)
  where status = 'in_asteptare' and email_lookup is not null;

alter table public.group_schedule_delegations enable row level security;
alter table public.group_member_requests enable row level security;
revoke all on public.group_schedule_delegations, public.group_member_requests from anon, authenticated;

-- Keep the oldest social membership and retain a review record for each removed duplicate.
with ranked as (
  select m.profile_id, m.group_id, m.group_kind,
    first_value(m.group_id) over (partition by m.profile_id, m.group_kind order by m.added_at, m.group_id) as kept_group_id,
    row_number() over (partition by m.profile_id, m.group_kind order by m.added_at, m.group_id) as position
  from public.group_members m
  where m.group_kind = 'social'
)
insert into public.group_membership_conflicts (profile_id, group_kind, kept_group_id, removed_group_id)
select profile_id, group_kind, kept_group_id, group_id from ranked where position > 1;

with ranked as (
  select m.profile_id, m.group_id,
    first_value(m.group_id) over (partition by m.profile_id, m.group_kind order by m.added_at, m.group_id) as kept_group_id,
    row_number() over (partition by m.profile_id, m.group_kind order by m.added_at, m.group_id) as position,
    bool_or(m.is_admin) over (partition by m.profile_id, m.group_kind) as has_admin
  from public.group_members m
  where m.group_kind = 'social'
)
update public.group_members m set is_admin = ranked.has_admin
from ranked where ranked.position = 1 and ranked.group_id = m.group_id and ranked.profile_id = m.profile_id;

with ranked as (
  select m.profile_id, m.group_id,
    row_number() over (partition by m.profile_id, m.group_kind order by m.added_at, m.group_id) as position
  from public.group_members m
  where m.group_kind = 'social'
)
delete from public.group_members m using ranked
where ranked.position > 1 and ranked.profile_id = m.profile_id and ranked.group_id = m.group_id;

create unique index group_members_single_social on public.group_members (profile_id) where group_kind = 'social';

-- Replace quota-dependent RPCs before dropping their columns.
drop function public.create_profile(text, text, text, text, text, text, text, text, public.user_role, integer, integer);
create function public.create_profile(
  p_display_name text,
  p_display_name_lookup text,
  p_last_name text,
  p_first_name text,
  p_email text,
  p_email_lookup text,
  p_phone text,
  p_phone_lookup text,
  p_role public.user_role,
  p_without_access boolean
)
returns table (profile_id uuid, account_id bigint)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor public.profiles;
  v_profile public.profiles;
begin
  select * into v_actor from public.profiles where id = (select public.current_profile_id());
  if not found or not (
    public.profile_has_function(v_actor.id, 'utilizatori.creare_manuala')
    or public.profile_has_function(v_actor.id, 'grupuri.gestionare')
  ) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_role <> 'enorias' and not v_actor.is_developer then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_without_access is null or not public.is_sealed_pair(p_display_name, p_display_name_lookup, true)
    or not public.is_sealed_pair(p_email, p_email_lookup, false)
    or not public.is_sealed_pair(p_phone, p_phone_lookup, false)
    or (p_last_name is not null and not public.is_sealed_value(p_last_name))
    or (p_first_name is not null and not public.is_sealed_value(p_first_name)) then
    raise exception 'Date personale necriptate sau invalide' using errcode = '22023';
  end if;
  perform public.assert_personal_data_sealed();
  insert into public.profiles (
    display_name, display_name_lookup, last_name, first_name, email, email_lookup, phone, phone_lookup,
    role, enrolled_by, is_active
  ) values (
    p_display_name, p_display_name_lookup, p_last_name, p_first_name, p_email, p_email_lookup, p_phone, p_phone_lookup,
    p_role, v_actor.id, true
  ) returning * into v_profile;
  perform public.log_user_admin('creare', v_actor.id, v_profile.id);
  return query select v_profile.id, v_profile.account_id;
end;
$$;

-- Keep the standard enrollment RPC without quota fields.
drop function public.create_enrollment(text, text, text, text, text, text, text, text, public.user_role, integer, integer);
create function public.create_enrollment(
  p_email text,
  p_email_lookup text,
  p_display_name text,
  p_display_name_lookup text,
  p_last_name text,
  p_first_name text,
  p_phone text,
  p_phone_lookup text,
  p_role public.user_role
)
returns table (profile_id uuid, account_id bigint)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor public.profiles;
  v_profile public.profiles;
begin
  select * into v_actor from public.profiles where id = (select public.current_profile_id());
  if not found or not (
    public.profile_has_function(v_actor.id, 'utilizatori.invitare')
    or public.profile_has_function(v_actor.id, 'grupuri.gestionare')
  ) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_role <> 'enorias' and not v_actor.is_developer then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if not public.is_sealed_pair(p_email, p_email_lookup, true)
    or not public.is_sealed_pair(p_display_name, p_display_name_lookup, false)
    or not public.is_sealed_pair(p_phone, p_phone_lookup, false)
    or (p_last_name is not null and not public.is_sealed_value(p_last_name))
    or (p_first_name is not null and not public.is_sealed_value(p_first_name)) then
    raise exception 'Date personale necriptate sau invalide' using errcode = '22023';
  end if;
  perform public.assert_personal_data_sealed();
  insert into public.profiles (
    display_name, display_name_lookup, last_name, first_name, email, email_lookup, phone, phone_lookup,
    role, is_active, enrollment_pending, enrolled_by
  ) values (
    p_display_name, p_display_name_lookup, p_last_name, p_first_name, p_email, p_email_lookup, p_phone, p_phone_lookup,
    p_role, false, true, v_actor.id
  ) returning * into v_profile;
  update public.invitations i set revoked_at = now()
  where i.profile_id is null and i.email_lookup = p_email_lookup and i.accepted_at is null and i.revoked_at is null;
  perform public.log_user_admin('inrolare', v_actor.id, v_profile.id);
  return query select v_profile.id, v_profile.account_id;
end;
$$;

create or replace function public.create_family_group(p_name text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_group uuid;
begin
  if not public.has_function('familie.administrare') or not public.is_sealed_value(p_name) then
    raise exception 'Neautorizat sau cerere invalidă' using errcode = '42501';
  end if;
  if exists (select 1 from public.group_members where profile_id = v_actor and group_kind = 'familie') then
    raise exception 'Faceți deja parte dintr-o familie' using errcode = '23505';
  end if;
  insert into public.groups (kind, name, owner_id, status) values ('familie', p_name, v_actor, 'aprobat')
  returning id into v_group;
  insert into public.group_members (group_id, profile_id, group_kind, added_by, consented_at, approved_at, is_admin, delegate_all_admins)
  values (v_group, v_actor, 'familie', v_actor, now(), now(), true, false);
  return v_group;
end;
$$;

create or replace function public.request_social_group(p_name text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_group uuid;
begin
  if not public.has_function('grupuri_sociale.solicitare') or not public.is_sealed_value(p_name) then
    raise exception 'Neautorizat sau cerere invalidă' using errcode = '42501';
  end if;
  if exists (select 1 from public.group_members where profile_id = v_actor and group_kind = 'social') then
    raise exception 'Puteți face parte dintr-un singur grup social' using errcode = '23505';
  end if;
  if (select count(*) from public.groups where owner_id = v_actor and kind = 'social' and status in ('in_asteptare', 'aprobat')) >= 5 then
    raise exception 'Ați atins numărul maxim de grupuri sociale active sau în așteptare' using errcode = '23514';
  end if;
  insert into public.groups (kind, name, owner_id, status) values ('social', p_name, v_actor, 'in_asteptare')
  returning id into v_group;
  insert into public.group_members (group_id, profile_id, group_kind, added_by, consented_at, approved_at, is_admin, delegate_all_admins)
  values (v_group, v_actor, 'social', v_actor, now(), now(), true, false);
  return v_group;
end;
$$;

drop function public.request_group_quota(uuid, integer);
drop index if exists public.group_members_single_social;

alter table public.groups drop column member_quota_approved, drop column member_quota_requested;
alter table public.profiles drop column family_member_quota, drop column social_member_quota;

create or replace function public.group_is_active(p_group uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.groups g
    join public.group_members m on m.group_id = g.id and m.is_admin
      and m.consented_at is not null and m.approved_at is not null
    join public.profiles p on p.id = m.profile_id and p.is_active and p.role = 'enorias'
    where g.id = p_group and g.status = 'aprobat' and g.is_enabled
  );
$$;

create or replace function public.profile_represents(p_actor uuid, p_profile uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(p_actor <> p_profile, false) and exists (
    select 1
    from public.groups g
    join public.group_members m on m.group_id = g.id and m.profile_id = p_profile
    join public.profiles target on target.id = m.profile_id and target.is_active and target.role = 'enorias'
    where public.group_is_admin(g.id, p_actor) and m.consented_at is not null and m.approved_at is not null
      and public.group_is_active(g.id)
      and (m.delegate_all_admins or exists (
        select 1 from public.group_schedule_delegations d
        where d.group_id = g.id and d.member_profile_id = p_profile and d.administrator_profile_id = p_actor
      ))
  );
$$;

create or replace function public.create_group_member(
  p_group uuid,
  p_display_name text,
  p_display_name_lookup text,
  p_email text,
  p_email_lookup text,
  p_phone text,
  p_phone_lookup text,
  p_delegate_all_admins boolean
)
returns table (profile_id uuid, account_id bigint)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_group public.groups;
  v_actor uuid := (select public.current_profile_id());
  v_profile public.profiles;
begin
  select * into v_group from public.groups where id = p_group for update;
  if not found or not public.group_is_active(p_group) or not public.group_is_admin(p_group, v_actor) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if not public.is_sealed_pair(p_display_name, p_display_name_lookup, true)
    or not public.is_sealed_pair(p_email, p_email_lookup, false)
    or not public.is_sealed_pair(p_phone, p_phone_lookup, false)
    or p_delegate_all_admins is null then
    raise exception 'Date personale necriptate sau invalide' using errcode = '22023';
  end if;
  perform public.assert_personal_data_sealed();
  insert into public.profiles (display_name, display_name_lookup, email, email_lookup, phone, phone_lookup, role)
  values (p_display_name, p_display_name_lookup, p_email, p_email_lookup, p_phone, p_phone_lookup, 'enorias')
  returning * into v_profile;
  insert into public.group_members (
    group_id, profile_id, group_kind, created_by_group, added_by, consented_at, approved_at, delegate_all_admins
  ) values (
    p_group, v_profile.id, v_group.kind, true, v_actor,
    case when p_email is null then now() end, now(), p_delegate_all_admins
  );
  return query select v_profile.id, v_profile.account_id;
end;
$$;

create or replace function public.invite_existing_to_group(p_group uuid, p_account_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_group public.groups := public.owned_active_group(p_group);
  v_actor uuid := (select public.current_profile_id());
  v_target public.profiles;
begin
  select * into v_target from public.profiles where account_id = p_account_id;
  if not found or not v_target.is_active or v_target.role <> 'enorias' or v_target.is_developer or v_target.id = v_actor then
    raise exception 'Cont invalid' using errcode = '22023';
  end if;
  if exists (select 1 from public.group_members where group_id = p_group and profile_id = v_target.id) then
    raise exception 'Membrul este deja în grup' using errcode = '23505';
  end if;
  if exists (select 1 from public.group_members where profile_id = v_target.id and group_kind = v_group.kind) then
    raise exception 'Membrul este deja într-un grup de acest tip' using errcode = '23505';
  end if;
  insert into public.group_members (group_id, profile_id, group_kind, added_by, approved_at)
  values (p_group, v_target.id, v_group.kind, v_actor, case when v_group.kind = 'familie' then now() end);
end;
$$;

create or replace function public.invite_existing_to_group_by_lookup(p_group uuid, p_lookup_field text, p_lookup text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_account_id bigint;
  v_matches bigint;
begin
  if not public.group_is_active(p_group) or not public.group_is_admin(p_group, v_actor) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_lookup_field not in ('display_name', 'email', 'phone') or p_lookup !~ '^[0-9a-f]{64}$' then
    raise exception 'Identificator invalid' using errcode = '22023';
  end if;
  select count(*), min(found.account_id) into v_matches, v_account_id
  from (
    select p.account_id from public.profiles p
    where p.is_active and p.role = 'enorias' and not p.is_developer
      and ((p_lookup_field = 'display_name' and p.display_name_lookup = p_lookup)
        or (p_lookup_field = 'email' and p.email_lookup = p_lookup)
        or (p_lookup_field = 'phone' and p.phone_lookup = p_lookup))
    order by p.account_id limit 2
  ) found;
  if v_matches <> 1 then raise exception 'Identificator inexistent sau ambiguu' using errcode = '22023'; end if;
  perform public.invite_existing_to_group(p_group, v_account_id);
end;
$$;

drop function public.group_approvals();
create function public.group_approvals()
returns table (
  item_type text,
  group_id uuid,
  group_kind public.group_kind,
  group_name text,
  owner_display_name text,
  owner_account_id bigint,
  member_id uuid,
  member_display_name text,
  member_account_id bigint,
  requested_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.has_function('grupuri.aprobare') then raise exception 'Neautorizat' using errcode = '42501'; end if;
  return query
  select 'grup'::text, g.id, g.kind, g.name, owner.display_name, owner.account_id,
    null::uuid, null::text, null::bigint, g.created_at
  from public.groups g join public.profiles owner on owner.id = g.owner_id
  where g.status = 'in_asteptare'
  union all
  select 'membru'::text, g.id, g.kind, g.name, owner.display_name, owner.account_id,
    p.id, p.display_name, p.account_id, m.added_at
  from public.group_members m join public.groups g on g.id = m.group_id and g.status = 'aprobat'
  join public.profiles owner on owner.id = g.owner_id join public.profiles p on p.id = m.profile_id
  where m.approved_at is null
  order by 10;
end;
$$;
revoke execute on function public.group_approvals() from public, anon, authenticated;
grant execute on function public.group_approvals() to authenticated;

create or replace function public.decide_group_request(p_group uuid, p_approve boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
begin
  if not public.has_function('grupuri.aprobare') or p_approve is null then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  update public.groups set status = case when p_approve then 'aprobat'::public.group_status else 'respins'::public.group_status end,
    decided_by = v_actor, decided_at = now()
  where id = p_group and status = 'in_asteptare' and owner_id <> v_actor;
  if not found then raise exception 'Cererea nu mai este în așteptare' using errcode = '22023'; end if;
  if not p_approve then
    delete from public.group_members where group_id = p_group
      and profile_id = (select g.owner_id from public.groups g where g.id = p_group);
  end if;
end;
$$;

drop function public.my_groups();
create function public.my_groups()
returns table (
  group_id uuid,
  kind public.group_kind,
  name text,
  status public.group_status,
  is_owner boolean,
  is_active boolean,
  member_count bigint,
  member_state text,
  owner_display_name text,
  owner_account_id bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
begin
  if v_actor is null then raise exception 'Neautorizat' using errcode = '42501'; end if;
  return query
  select g.id, g.kind, g.name, g.status, m.is_admin, public.group_is_active(g.id),
    (select count(*) from public.group_members c where c.group_id = g.id),
    case when m.consented_at is null then 'acord' when m.approved_at is null then 'aprobare' else 'activ' end,
    owner.display_name, owner.account_id
  from public.group_members m
  join public.groups g on g.id = m.group_id
  join public.profiles owner on owner.id = g.owner_id
  where m.profile_id = v_actor
  order by g.kind, g.created_at;
end;
$$;
revoke execute on function public.my_groups() from public, anon, authenticated;
grant execute on function public.my_groups() to authenticated;

create or replace function public.set_group_member_admin(p_group uuid, p_profile uuid, p_admin boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member public.group_members;
begin
  perform public.owned_active_group(p_group);
  select * into v_member from public.group_members where group_id = p_group and profile_id = p_profile for update;
  if not found or v_member.consented_at is null or v_member.approved_at is null or p_admin is null then
    raise exception 'Membrul trebuie să accepte invitația' using errcode = '22023';
  end if;
  if not p_admin and v_member.is_admin and (
    select count(*) from public.group_members m where m.group_id = p_group and m.is_admin
      and m.consented_at is not null and m.approved_at is not null
  ) <= 1 then
    delete from public.groups where id = p_group;
    return;
  end if;
  update public.group_members set is_admin = p_admin where group_id = p_group and profile_id = p_profile;
end;
$$;

create or replace function public.remove_group_member(p_group uuid, p_profile uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_successor uuid;
  v_member public.group_members;
begin
  if not public.group_is_admin(p_group, v_actor) then raise exception 'Neautorizat' using errcode = '42501'; end if;
  select * into v_member from public.group_members where group_id = p_group and profile_id = p_profile for update;
  if not found or p_profile = v_actor then raise exception 'Membru inexistent' using errcode = '22023'; end if;
  if v_member.is_admin then
    select m.profile_id into v_successor from public.group_members m
    join public.profiles p on p.id = m.profile_id and p.is_active and p.role = 'enorias'
    where m.group_id = p_group and m.profile_id <> p_profile and m.is_admin
      and m.consented_at is not null and m.approved_at is not null order by m.added_at limit 1;
    if not found then
      delete from public.groups where id = p_group;
      return;
    end if;
    update public.groups set owner_id = v_successor where id = p_group and owner_id = p_profile;
  end if;
  delete from public.group_members where group_id = p_group and profile_id = p_profile;
end;
$$;

create or replace function public.leave_group(p_group uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_is_admin boolean;
  v_successor uuid;
begin
  select m.is_admin into v_is_admin from public.group_members m where m.group_id = p_group and m.profile_id = v_actor;
  if not found then raise exception 'Cerere invalidă' using errcode = '22023'; end if;
  if v_is_admin then
    select m.profile_id into v_successor from public.group_members m
    join public.profiles p on p.id = m.profile_id and p.is_active and p.role = 'enorias'
    where m.group_id = p_group and m.profile_id <> v_actor and m.is_admin
      and m.consented_at is not null and m.approved_at is not null order by m.added_at limit 1;
    if not found then
      delete from public.groups where id = p_group;
      return;
    end if;
    update public.groups set owner_id = v_successor where id = p_group and owner_id = v_actor;
  end if;
  delete from public.group_members where group_id = p_group and profile_id = v_actor;
end;
$$;

create function public.request_group_member(
  p_kind public.group_kind,
  p_group uuid,
  p_group_name text,
  p_display_name text,
  p_display_name_lookup text,
  p_last_name text,
  p_first_name text,
  p_email text,
  p_email_lookup text,
  p_phone text,
  p_phone_lookup text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor public.profiles;
  v_request uuid;
begin
  select * into v_actor from public.profiles where id = (select public.current_profile_id());
  if not found or not v_actor.is_active or v_actor.role <> 'enorias' or v_actor.is_developer then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_kind is null or not public.is_sealed_pair(p_display_name, p_display_name_lookup, true)
    or not public.is_sealed_pair(p_email, p_email_lookup, false)
    or not public.is_sealed_pair(p_phone, p_phone_lookup, false)
    or (p_group_name is not null and not public.is_sealed_value(p_group_name))
    or (p_last_name is not null and not public.is_sealed_value(p_last_name))
    or (p_first_name is not null and not public.is_sealed_value(p_first_name)) then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  if p_group is null then
    if p_group_name is null or exists (select 1 from public.group_members where profile_id = v_actor.id and group_kind = p_kind) then
      raise exception 'Nu puteți cere un grup nou în această situație' using errcode = '23514';
    end if;
  elsif not exists (
    select 1 from public.groups g join public.group_members m on m.group_id = g.id
    where g.id = p_group and g.kind = p_kind and public.group_is_active(g.id)
      and m.profile_id = v_actor.id and m.consented_at is not null and m.approved_at is not null
  ) then
    raise exception 'Nu faceți parte din grupul solicitat' using errcode = '42501';
  end if;
  if p_email_lookup is not null and (
    exists (select 1 from public.profiles where email_lookup = p_email_lookup)
    or exists (select 1 from public.group_member_requests where status = 'in_asteptare' and email_lookup = p_email_lookup)
    or (v_actor.email_lookup = p_email_lookup)
  ) then
    raise exception 'E-mailul trebuie să fie unic și diferit de e-mailul propriu' using errcode = '23505';
  end if;
  perform public.assert_personal_data_sealed();
  insert into public.group_member_requests (
    requested_by, group_id, group_kind, group_name, display_name, display_name_lookup,
    last_name, first_name, email, email_lookup, phone, phone_lookup
  ) values (
    v_actor.id, p_group, p_kind, p_group_name, p_display_name, p_display_name_lookup,
    p_last_name, p_first_name, p_email, p_email_lookup, p_phone, p_phone_lookup
  ) returning id into v_request;
  return v_request;
end;
$$;

create function public.group_management_snapshot()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  if not public.has_function('grupuri.gestionare') then raise exception 'Neautorizat' using errcode = '42501'; end if;
  select jsonb_build_object(
    'groups', coalesce((
      select jsonb_agg(jsonb_build_object(
        'group_id', g.id, 'kind', g.kind, 'name', g.name, 'status', g.status,
        'is_enabled', g.is_enabled, 'owner_id', g.owner_id,
        'members', coalesce((
          select jsonb_agg(jsonb_build_object(
            'profile_id', p.id, 'account_id', p.account_id, 'display_name', p.display_name,
            'has_own_access', p.auth_user_id is not null, 'is_admin', m.is_admin,
            'created_by_group', m.created_by_group, 'consented', m.consented_at is not null,
            'approved', m.approved_at is not null, 'delegate_all_admins', m.delegate_all_admins
          ) order by m.is_admin desc, m.added_at)
          from public.group_members m join public.profiles p on p.id = m.profile_id where m.group_id = g.id
        ), '[]'::jsonb)
      ) order by g.kind, g.created_at)
      from public.groups g
    ), '[]'::jsonb),
    'group_requests', coalesce((
      select jsonb_agg(jsonb_build_object(
        'group_id', g.id, 'kind', g.kind, 'name', g.name, 'owner_id', owner.id,
        'owner_name', owner.display_name, 'owner_account_id', owner.account_id, 'requested_at', g.created_at
      ) order by g.created_at)
      from public.groups g join public.profiles owner on owner.id = g.owner_id
      where g.kind = 'social' and g.status = 'in_asteptare'
    ), '[]'::jsonb),
    'users', coalesce((
      select jsonb_agg(jsonb_build_object(
        'profile_id', p.id, 'account_id', p.account_id, 'display_name', p.display_name,
        'email', p.email,
        'has_own_access', p.auth_user_id is not null,
        'family_group_id', (select m.group_id from public.group_members m where m.profile_id = p.id and m.group_kind = 'familie' limit 1),
        'social_group_id', (select m.group_id from public.group_members m where m.profile_id = p.id and m.group_kind = 'social' limit 1),
        'orphaned', p.auth_user_id is null and not exists (
          select 1 from public.group_members m join public.groups g on g.id = m.group_id
          where m.profile_id = p.id and m.consented_at is not null and m.approved_at is not null and public.group_is_active(g.id)
        )
      ) order by p.account_id)
      from public.profiles p where p.role = 'enorias' and not p.is_developer and (p.is_active or p.enrollment_pending)
    ), '[]'::jsonb),
    'requests', coalesce((
      select jsonb_agg(jsonb_build_object(
        'request_id', r.id, 'requested_by', r.requested_by, 'requester_name', requester.display_name,
        'requester_account_id', requester.account_id, 'group_id', r.group_id, 'group_kind', r.group_kind,
        'group_name', r.group_name, 'display_name', r.display_name, 'last_name', r.last_name,
        'first_name', r.first_name, 'email', r.email, 'phone', r.phone, 'requested_at', r.requested_at,
        'status', r.status, 'created_profile_id', r.created_profile_id
      ) order by r.requested_at)
      from public.group_member_requests r join public.profiles requester on requester.id = r.requested_by
      where r.status = 'in_asteptare' or (r.status = 'acceptata' and r.created_profile_id is not null
        and exists (select 1 from public.profiles pending where pending.id = r.created_profile_id and pending.enrollment_pending))
    ), '[]'::jsonb),
    'conflicts', coalesce((
      select jsonb_agg(jsonb_build_object(
        'profile_id', c.profile_id, 'kept_group_id', c.kept_group_id,
        'removed_group_id', c.removed_group_id, 'recorded_at', c.recorded_at
      ) order by c.recorded_at)
      from public.group_membership_conflicts c where c.resolved_at is null
    ), '[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$$;

create function public.group_management_create_group(p_kind public.group_kind, p_name text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_group uuid;
begin
  if not public.has_function('grupuri.gestionare') then raise exception 'Neautorizat' using errcode = '42501'; end if;
  if p_kind is null or not public.is_sealed_value(p_name) then raise exception 'Nume invalid' using errcode = '22023'; end if;
  insert into public.groups (kind, name, owner_id, status, is_enabled)
  values (p_kind, p_name, v_actor, 'aprobat', true) returning id into v_group;
  return v_group;
end;
$$;

create function public.group_management_set_enabled(p_group uuid, p_enabled boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.has_function('grupuri.gestionare') or p_enabled is null then raise exception 'Neautorizat' using errcode = '42501'; end if;
  update public.groups set is_enabled = p_enabled where id = p_group;
  if not found then raise exception 'Grup inexistent' using errcode = '22023'; end if;
end;
$$;

create function public.group_management_delete_group(p_group uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.has_function('grupuri.gestionare') then raise exception 'Neautorizat' using errcode = '42501'; end if;
  delete from public.groups where id = p_group;
  if not found then raise exception 'Grup inexistent' using errcode = '22023'; end if;
end;
$$;

create function public.group_management_decide_group(p_group uuid, p_approve boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_group public.groups;
begin
  if not public.has_function('grupuri.gestionare') or p_approve is null then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  select * into v_group from public.groups where id = p_group and kind = 'social' and status = 'in_asteptare' for update;
  if not found then raise exception 'Cererea nu mai este în așteptare' using errcode = '22023'; end if;
  if p_approve then
    update public.groups set status = 'aprobat', decided_by = v_actor, decided_at = now() where id = p_group;
  else
    update public.groups set status = 'respins', decided_by = v_actor, decided_at = now() where id = p_group;
    delete from public.group_members where group_id = p_group and profile_id = v_group.owner_id;
  end if;
end;
$$;

create function public.group_management_set_member(
  p_group uuid, p_profile uuid, p_in_group boolean, p_is_admin boolean, p_move boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_kind public.group_kind;
  v_profile public.profiles;
  v_old public.group_members;
  v_successor uuid;
  v_has_admin boolean;
begin
  if not public.has_function('grupuri.gestionare') then raise exception 'Neautorizat' using errcode = '42501'; end if;
  if p_in_group is null or p_is_admin is null or p_move is null then raise exception 'Cerere invalidă' using errcode = '22023'; end if;
  select kind into v_kind from public.groups where id = p_group for update;
  if not found then raise exception 'Grup inexistent' using errcode = '22023'; end if;
  select * into v_profile from public.profiles where id = p_profile and role = 'enorias' and not is_developer and is_active;
  if not found then raise exception 'Enoriaș inexistent' using errcode = '22023'; end if;

  if p_in_group then
    for v_old in
      select m.* from public.group_members m
      where m.profile_id = p_profile and m.group_id <> p_group
        and (m.group_kind = v_kind or p_move)
      order by (m.group_kind = v_kind) desc, m.added_at
    loop
      if v_old.group_kind = v_kind and not p_move then
        raise exception 'Enoriașul este deja într-un alt grup de acest tip' using errcode = '23505';
      end if;
      if v_old.is_admin then
        select m.profile_id into v_successor from public.group_members m
        join public.profiles p on p.id = m.profile_id and p.is_active and p.role = 'enorias'
        where m.group_id = v_old.group_id and m.profile_id <> p_profile and m.is_admin
          and m.consented_at is not null and m.approved_at is not null order by m.added_at limit 1;
        if found then
          update public.groups set owner_id = v_successor where id = v_old.group_id and owner_id = p_profile;
        else
          delete from public.groups where id = v_old.group_id;
          continue;
        end if;
      end if;
      delete from public.group_members where group_id = v_old.group_id and profile_id = p_profile;
    end loop;

    select * into v_old from public.group_members m where m.group_id = p_group and m.profile_id = p_profile for update;
    if found and v_old.is_admin and not p_is_admin and (
      select count(*) from public.group_members m where m.group_id = p_group and m.profile_id <> p_profile
        and m.is_admin and m.consented_at is not null and m.approved_at is not null
    ) = 0 then
      delete from public.groups where id = p_group;
      return;
    end if;

    select exists(select 1 from public.group_members where group_id = p_group and is_admin and consented_at is not null and approved_at is not null)
    into v_has_admin;
    if not v_has_admin and not p_is_admin then raise exception 'Primul membru al grupului trebuie să fie administrator' using errcode = '23514'; end if;
    select * into v_old from public.group_members m where m.group_id = p_group and m.profile_id = p_profile for update;
    if found and v_old.is_admin and not p_is_admin and (
      select count(*) from public.group_members m
      where m.group_id = p_group and m.profile_id <> p_profile and m.is_admin
        and m.consented_at is not null and m.approved_at is not null
    ) = 0 then
      delete from public.groups where id = p_group;
      return;
    end if;
    insert into public.group_members (
      group_id, profile_id, group_kind, added_by, is_admin, approved_at, consented_at, delegate_all_admins
    ) values (
      p_group, p_profile, v_kind, v_actor, p_is_admin, now(),
      case when v_profile.auth_user_id is null then now() end,
      v_profile.auth_user_id is null
    ) on conflict (group_id, profile_id) do update set is_admin = excluded.is_admin;
  else
    select * into v_old from public.group_members m where m.group_id = p_group and m.profile_id = p_profile for update;
    if not found then raise exception 'Enoriașul nu este în acest grup' using errcode = '22023'; end if;
    if v_old.is_admin then
      select m.profile_id into v_successor from public.group_members m
      join public.profiles p on p.id = m.profile_id and p.is_active and p.role = 'enorias'
      where m.group_id = p_group and m.profile_id <> p_profile and m.is_admin
        and m.consented_at is not null and m.approved_at is not null order by m.added_at limit 1;
      if found then
        update public.groups set owner_id = v_successor where id = p_group and owner_id = p_profile;
      else
        delete from public.groups where id = p_group;
        return;
      end if;
    end if;
    delete from public.group_members where group_id = p_group and profile_id = p_profile;
  end if;
end;
$$;

create function public.group_management_decide_request(p_request uuid, p_approve boolean)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_request public.group_member_requests;
  v_group uuid;
  v_profile public.profiles;
begin
  if not public.has_function('grupuri.gestionare') or p_approve is null then raise exception 'Neautorizat' using errcode = '42501'; end if;
  select * into v_request from public.group_member_requests where id = p_request and status = 'in_asteptare' for update;
  if not found then raise exception 'Cererea nu mai este în așteptare' using errcode = '22023'; end if;
  if not public.is_sealed_pair(v_request.display_name, v_request.display_name_lookup, true)
    or not public.is_sealed_pair(v_request.email, v_request.email_lookup, false)
    or not public.is_sealed_pair(v_request.phone, v_request.phone_lookup, false) then
    raise exception 'Date personale invalide' using errcode = '22023';
  end if;
  if not p_approve then
    update public.group_member_requests set status = 'respinsa', decided_by = v_actor, decided_at = now() where id = p_request;
    return null;
  end if;

  v_group := v_request.group_id;
  if v_group is null then
    if exists (select 1 from public.group_members where profile_id = v_request.requested_by and group_kind = v_request.group_kind) then
      raise exception 'Solicitantul este deja într-un grup de acest tip' using errcode = '23505';
    end if;
    insert into public.groups (kind, name, owner_id, status, is_enabled)
    values (v_request.group_kind, v_request.group_name, v_request.requested_by, 'aprobat', true)
    returning id into v_group;
    insert into public.group_members (
      group_id, profile_id, group_kind, added_by, is_admin, consented_at, approved_at
    ) values (v_group, v_request.requested_by, v_request.group_kind, v_actor, true, now(), now());
  end if;

  if v_request.email_lookup is not null then
    insert into public.profiles (
      display_name, display_name_lookup, last_name, first_name, email, email_lookup, phone, phone_lookup,
      role, is_active, enrollment_pending, enrolled_by
    ) values (
      v_request.display_name, v_request.display_name_lookup, v_request.last_name, v_request.first_name,
      v_request.email, v_request.email_lookup, v_request.phone, v_request.phone_lookup,
      'enorias', false, true, v_actor
    ) returning * into v_profile;
  else
    insert into public.profiles (
      display_name, display_name_lookup, last_name, first_name, email, email_lookup, phone, phone_lookup, role, is_active
    ) values (
      v_request.display_name, v_request.display_name_lookup, v_request.last_name, v_request.first_name,
      null, null, v_request.phone, v_request.phone_lookup, 'enorias', true
    ) returning * into v_profile;
  end if;
  perform public.log_user_admin(case when v_request.email_lookup is null then 'creare' else 'inrolare' end, v_actor, v_profile.id);
  insert into public.group_members (
    group_id, profile_id, group_kind, created_by_group, added_by, consented_at, approved_at, delegate_all_admins
  ) values (
    v_group, v_profile.id, v_request.group_kind, true, v_actor,
    case when v_request.email_lookup is null then now() end, now(), v_request.email_lookup is null
  );
  update public.group_member_requests set status = 'acceptata', created_profile_id = v_profile.id,
    decided_by = v_actor, decided_at = now() where id = p_request;
  return v_profile.id;
end;
$$;

create function public.group_management_send_invitation(p_profile uuid, p_token_hash text, p_valid_days integer)
returns table (invitation_id uuid, email text, expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_target public.profiles;
  v_invitation public.invitations;
begin
  if not public.has_function('grupuri.gestionare') then raise exception 'Neautorizat' using errcode = '42501'; end if;
  select * into v_target from public.profiles where id = p_profile for update;
  if not found or v_target.suspended_at is not null or v_target.auth_user_id is not null
    or not public.is_sealed_pair(v_target.email, v_target.email_lookup, true)
    or p_valid_days is null or p_valid_days not between 1 and 30 then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  if not v_target.enrollment_pending then
    update public.profiles set is_active = false, enrollment_pending = true, enrolled_by = v_actor
    where id = p_profile;
    select * into v_target from public.profiles where id = p_profile;
  end if;
  perform public.purge_stale_invitations();
  update public.invitations i set revoked_at = now()
  where i.profile_id = p_profile and i.accepted_at is null and i.revoked_at is null;
  insert into public.invitations (email, email_lookup, token_hash, role, invited_by, expires_at, profile_id)
  values (v_target.email, v_target.email_lookup, p_token_hash, v_target.role, v_actor, now() + make_interval(days => p_valid_days), p_profile)
  returning * into v_invitation;
  perform public.log_user_admin('invitatie', v_actor, p_profile);
  return query select v_invitation.id, v_invitation.email, v_invitation.expires_at;
end;
$$;

create function public.my_group_people()
returns table (
  group_id uuid, group_kind public.group_kind, group_name text, group_status public.group_status, group_active boolean,
  profile_id uuid, display_name text, account_id bigint, has_own_access boolean,
  is_admin boolean, consented boolean, approved boolean, delegate_all_admins boolean,
  can_schedule_me boolean, is_me boolean, delegated_admins uuid[]
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
begin
  if v_actor is null then raise exception 'Neautorizat' using errcode = '42501'; end if;
  return query
  select g.id, g.kind, g.name, g.status, public.group_is_active(g.id), p.id, p.display_name, p.account_id,
    p.auth_user_id is not null, m.is_admin, m.consented_at is not null, m.approved_at is not null,
    m.delegate_all_admins,
    case when p.id = v_actor then false else public.profile_represents(v_actor, p.id) end,
    p.id = v_actor,
    coalesce((select array_agg(d.administrator_profile_id) from public.group_schedule_delegations d
      where d.group_id = g.id and d.member_profile_id = v_actor), '{}')
  from public.groups g
  join public.group_members mine on mine.group_id = g.id and mine.profile_id = v_actor
  join public.group_members m on m.group_id = g.id and (
    m.profile_id = v_actor or (mine.consented_at is not null and mine.approved_at is not null)
  )
  join public.profiles p on p.id = m.profile_id
  order by g.kind, g.created_at, m.is_admin desc, m.added_at;
end;
$$;

create function public.set_group_delegate_all(p_group uuid, p_member uuid, p_enabled boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.owned_active_group(p_group);
  if p_enabled is null then raise exception 'Valoare invalidă' using errcode = '22023'; end if;
  update public.group_members m set delegate_all_admins = p_enabled
  from public.profiles p
  where m.group_id = p_group and m.profile_id = p_member and p.id = m.profile_id and p.auth_user_id is null;
  if not found then raise exception 'Membru fără acces propriu inexistent' using errcode = '22023'; end if;
end;
$$;

create function public.set_group_schedule_delegation(p_group uuid, p_administrator uuid, p_enabled boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
begin
  if p_enabled is null or not exists (
    select 1 from public.group_members m where m.group_id = p_group and m.profile_id = v_actor
      and m.consented_at is not null and m.approved_at is not null and not m.delegate_all_admins
  ) or not public.group_is_admin(p_group, p_administrator) then
    raise exception 'Neautorizat sau cerere invalidă' using errcode = '42501';
  end if;
  if p_enabled then
    insert into public.group_schedule_delegations (group_id, member_profile_id, administrator_profile_id)
    values (p_group, v_actor, p_administrator) on conflict do nothing;
  else
    delete from public.group_schedule_delegations
    where group_id = p_group and member_profile_id = v_actor and administrator_profile_id = p_administrator;
  end if;
end;
$$;

revoke execute on function public.group_management_snapshot(), public.group_management_create_group(public.group_kind, text),
  public.group_management_set_enabled(uuid, boolean), public.group_management_delete_group(uuid),
  public.group_management_decide_group(uuid, boolean),
  public.group_management_set_member(uuid, uuid, boolean, boolean, boolean),
  public.group_management_decide_request(uuid, boolean), public.group_management_send_invitation(uuid, text, integer),
  public.request_group_member(public.group_kind, uuid, text, text, text, text, text, text, text, text, text),
  public.my_group_people(), public.set_group_schedule_delegation(uuid, uuid, boolean), public.set_group_delegate_all(uuid, uuid, boolean)
from public, anon, authenticated;

grant execute on function public.group_management_snapshot(), public.group_management_create_group(public.group_kind, text),
  public.group_management_set_enabled(uuid, boolean), public.group_management_delete_group(uuid),
  public.group_management_decide_group(uuid, boolean),
  public.group_management_set_member(uuid, uuid, boolean, boolean, boolean),
  public.group_management_decide_request(uuid, boolean), public.group_management_send_invitation(uuid, text, integer)
to authenticated;

grant execute on function public.request_group_member(public.group_kind, uuid, text, text, text, text, text, text, text, text, text),
  public.my_group_people(), public.set_group_schedule_delegation(uuid, uuid, boolean), public.set_group_delegate_all(uuid, uuid, boolean)
to authenticated;

grant execute on function public.create_profile(text, text, text, text, text, text, text, text, public.user_role, boolean),
  public.create_enrollment(text, text, text, text, text, text, text, text, public.user_role)
to authenticated;
