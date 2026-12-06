-- Cotele alocate la crearea contului sunt valori initiale per grup.
alter table public.profiles
  add column family_member_quota integer not null default 0 check (family_member_quota between 0 and 50),
  add column social_member_quota integer not null default 0 check (social_member_quota between 0 and 50);

alter table public.group_members add column is_admin boolean not null default false;
update public.group_members m
set is_admin = true
from public.groups g
where g.id = m.group_id and g.owner_id = m.profile_id;

create or replace function public.group_is_admin(p_group uuid, p_profile uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.group_members m
    join public.profiles p on p.id = m.profile_id and p.is_active and p.role = 'enorias'
    where m.group_id = p_group and m.profile_id = p_profile and m.is_admin
      and m.consented_at is not null and m.approved_at is not null
  );
$$;

create or replace function public.group_is_active(p_group uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.groups g
    join public.group_members m on m.group_id = g.id and m.is_admin
      and m.consented_at is not null and m.approved_at is not null
    join public.profiles p on p.id = m.profile_id and p.is_active and p.role = 'enorias'
    where g.id = p_group and g.status = 'aprobat'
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
    join public.group_members m on m.group_id = g.id
    join public.profiles target on target.id = m.profile_id and target.is_active and target.role = 'enorias'
    where m.profile_id = p_profile and public.group_is_admin(g.id, p_actor)
      and m.consented_at is not null and m.approved_at is not null
      and public.group_is_active(g.id)
  );
$$;

create or replace function public.owned_active_group(p_group uuid)
returns public.groups
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_group public.groups;
  v_actor uuid := (select public.current_profile_id());
begin
  select * into v_group from public.groups where id = p_group;
  if not found or not public.group_is_active(p_group) or not public.group_is_admin(p_group, v_actor) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return v_group;
end;
$$;

create or replace function public.create_family_group(p_name text, p_requested_quota integer)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor public.profiles;
  v_group uuid;
begin
  select * into v_actor from public.profiles where id = (select public.current_profile_id()) for update;
  if not found or v_actor.role <> 'enorias' or v_actor.is_developer
    or not public.profile_has_function(v_actor.id, 'familie.administrare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if not public.is_sealed_value(p_name) or p_requested_quota is null or p_requested_quota not between 0 and 50 then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  if exists (select 1 from public.group_members where profile_id = v_actor.id and group_kind = 'familie') then
    raise exception 'Faceți deja parte dintr-o familie' using errcode = '23505';
  end if;

  insert into public.groups (kind, name, owner_id, status, member_quota_approved, member_quota_requested)
  values ('familie', p_name, v_actor.id, 'aprobat', v_actor.family_member_quota,
    greatest(p_requested_quota, v_actor.family_member_quota))
  returning id into v_group;
  insert into public.group_members (group_id, profile_id, group_kind, added_by, consented_at, approved_at, is_admin)
  values (v_group, v_actor.id, 'familie', v_actor.id, now(), now(), true);
  return v_group;
end;
$$;

create or replace function public.request_social_group(p_name text, p_requested_quota integer)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor public.profiles;
  v_group uuid;
begin
  select * into v_actor from public.profiles where id = (select public.current_profile_id()) for update;
  if not found or v_actor.role <> 'enorias' or v_actor.is_developer
    or not public.profile_has_function(v_actor.id, 'grupuri_sociale.solicitare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if not public.is_sealed_value(p_name) or p_requested_quota is null or p_requested_quota not between 0 and 50 then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  if (
    select count(*) from public.groups
    where owner_id = v_actor.id and kind = 'social' and status in ('in_asteptare', 'aprobat')
  ) >= 5 then
    raise exception 'Ați atins numărul maxim de grupuri sociale' using errcode = '23514';
  end if;

  insert into public.groups (kind, name, owner_id, status, member_quota_requested)
  values ('social', p_name, v_actor.id, 'in_asteptare', greatest(p_requested_quota, v_actor.social_member_quota))
  returning id into v_group;
  insert into public.group_members (group_id, profile_id, group_kind, added_by, consented_at, approved_at, is_admin)
  values (v_group, v_actor.id, 'social', v_actor.id, now(), now(), true);
  return v_group;
end;
$$;

create or replace function public.invite_existing_to_group(p_group uuid, p_account_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_group public.groups;
  v_actor uuid := (select public.current_profile_id());
  v_target public.profiles;
begin
  select * into v_group from public.groups where id = p_group for update;
  if not found or not public.group_is_active(p_group) or not public.group_is_admin(p_group, v_actor) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if (select count(*) from public.group_members m where m.group_id = p_group and m.profile_id <> v_group.owner_id)
    >= v_group.member_quota_approved then
    raise exception 'Cota aprobată de membri a fost atinsă' using errcode = '23514';
  end if;
  select * into v_target from public.profiles where account_id = p_account_id;
  if not found or not v_target.is_active or v_target.role <> 'enorias' or v_target.is_developer
    or v_target.id = v_group.owner_id then
    raise exception 'Cont invalid' using errcode = '22023';
  end if;

  insert into public.group_members (group_id, profile_id, group_kind, added_by, approved_at)
  values (p_group, v_target.id, v_group.kind, v_actor, case when v_group.kind = 'familie' then now() end);
end;
$$;

create or replace function public.create_group_member(
  p_group uuid,
  p_display_name text,
  p_display_name_lookup text,
  p_email text,
  p_email_lookup text,
  p_phone text,
  p_phone_lookup text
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
    or not public.is_sealed_pair(p_phone, p_phone_lookup, false) then
    raise exception 'Date personale necriptate sau invalide' using errcode = '22023';
  end if;
  if (select count(*) from public.group_members m where m.group_id = p_group and m.profile_id <> v_group.owner_id)
    >= v_group.member_quota_approved then
    raise exception 'Cota aprobată de membri a fost atinsă' using errcode = '23514';
  end if;
  perform public.assert_personal_data_sealed();

  insert into public.profiles (display_name, display_name_lookup, email, email_lookup, phone, phone_lookup, role)
  values (p_display_name, p_display_name_lookup, p_email, p_email_lookup, p_phone, p_phone_lookup, 'enorias')
  returning * into v_profile;
  insert into public.group_members (
    group_id, profile_id, group_kind, created_by_group, added_by, consented_at, approved_at
  )
  values (p_group, v_profile.id, v_group.kind, true, v_actor, now(), now());

  return query select v_profile.id, v_profile.account_id;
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
begin
  if exists (
    select 1 from public.group_members m
    where m.group_id = p_group and m.profile_id = v_actor and m.is_admin
      and not exists (
        select 1 from public.group_members other_admin
        where other_admin.group_id = p_group and other_admin.is_admin and other_admin.profile_id <> v_actor
          and other_admin.consented_at is not null and other_admin.approved_at is not null
      )
  ) then
    raise exception 'Atribuiți administrarea altui membru înainte de a părăsi grupul' using errcode = '22023';
  end if;
  delete from public.group_members where group_id = p_group and profile_id = v_actor;
  if not found then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
end;
$$;

create or replace function public.remove_group_member(p_group uuid, p_profile uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member public.group_members;
  v_has_access boolean;
  v_actor uuid := (select public.current_profile_id());
begin
  if not public.group_is_admin(p_group, v_actor) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  select m.* into v_member from public.group_members m where m.group_id = p_group and m.profile_id = p_profile;
  if not found or p_profile = v_actor then
    raise exception 'Membru inexistent' using errcode = '22023';
  end if;
  if v_member.is_admin then
    raise exception 'Revocați mai întâi dreptul de administrator' using errcode = '23514';
  end if;
  select auth_user_id is not null into v_has_access from public.profiles where id = p_profile;
  if v_member.created_by_group and not v_has_access then
    raise exception 'Membrul nu are acces propriu' using errcode = '23514';
  end if;
  delete from public.group_members where group_id = p_group and profile_id = p_profile;
end;
$$;

create or replace function public.my_groups()
returns table (
  group_id uuid,
  kind public.group_kind,
  name text,
  status public.group_status,
  is_owner boolean,
  is_active boolean,
  quota_approved integer,
  quota_requested integer,
  created_members bigint,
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
  if v_actor is null then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query
  select g.id, g.kind, g.name, g.status, m.is_admin, public.group_is_active(g.id),
    g.member_quota_approved, g.member_quota_requested,
    (select count(*) from public.group_members c where c.group_id = g.id and c.profile_id <> g.owner_id),
    case when m.consented_at is null then 'acord' when m.approved_at is null then 'aprobare' else 'activ' end,
    owner.display_name, owner.account_id
  from public.group_members m
  join public.groups g on g.id = m.group_id
  join public.profiles owner on owner.id = g.owner_id
  where m.profile_id = v_actor
  order by g.kind, g.created_at;
end;
$$;

create or replace function public.group_members_list(p_group uuid)
returns table (
  profile_id uuid,
  display_name text,
  account_id bigint,
  is_owner boolean,
  created_by_group boolean,
  has_own_access boolean,
  consented boolean,
  approved boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.group_is_admin(p_group, (select public.current_profile_id()))
    and not public.has_function('grupuri.aprobare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query
  select p.id, p.display_name, p.account_id, m.is_admin, m.created_by_group,
    p.auth_user_id is not null, m.consented_at is not null, m.approved_at is not null
  from public.group_members m
  join public.groups g on g.id = m.group_id
  join public.profiles p on p.id = m.profile_id
  where m.group_id = p_group
  order by m.is_admin desc, m.added_at;
end;
$$;

create or replace function public.represented_members()
returns table (
  profile_id uuid,
  display_name text,
  account_id bigint,
  has_own_access boolean,
  group_kind public.group_kind,
  group_name text
)
language sql
stable
security definer
set search_path = ''
as $$
  select distinct on (p.id) p.id, p.display_name, p.account_id, p.auth_user_id is not null, g.kind, g.name
  from public.groups g
  join public.group_members m on m.group_id = g.id
  join public.profiles p on p.id = m.profile_id
  where public.profile_represents((select public.current_profile_id()), p.id)
  order by p.id, g.kind;
$$;

create function public.set_group_member_admin(p_group uuid, p_profile uuid, p_admin boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member public.group_members;
begin
  perform public.owned_active_group(p_group);
  if p_admin is null then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  select * into v_member from public.group_members
  where group_id = p_group and profile_id = p_profile for update;
  if not found or v_member.consented_at is null or v_member.approved_at is null then
    raise exception 'Membrul trebuie să accepte invitația și să fie aprobat' using errcode = '22023';
  end if;
  if not p_admin and v_member.is_admin and (
    select count(*) from public.group_members m
    where m.group_id = p_group and m.is_admin and m.consented_at is not null and m.approved_at is not null
  ) <= 1 then
    raise exception 'Grupul trebuie să aibă cel puțin un administrator' using errcode = '23514';
  end if;
  update public.group_members set is_admin = p_admin where group_id = p_group and profile_id = p_profile;
end;
$$;

create function public.revoke_family_admin_from_group()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.function_key = 'familie.administrare' then
    update public.group_members set is_admin = false
    where profile_id = old.user_id and group_kind = 'familie';
  end if;
  return old;
end;
$$;

create trigger user_functions_revoke_family_admin
after delete on public.user_functions
for each row execute function public.revoke_family_admin_from_group();

revoke execute on function public.group_is_admin(uuid, uuid), public.set_group_member_admin(uuid, uuid, boolean),
  public.revoke_family_admin_from_group() from public, anon, authenticated;
grant execute on function public.set_group_member_admin(uuid, uuid, boolean) to authenticated;

drop function public.create_profile(text, text, text, text, text, text, text, text, public.user_role);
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
  p_family_member_quota integer,
  p_social_member_quota integer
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
  if not found or not public.profile_has_function(v_actor.id, 'utilizatori.creare_manuala') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_role <> 'enorias' and not v_actor.is_developer then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_family_member_quota is null or p_family_member_quota not between 0 and 50
    or p_social_member_quota is null or p_social_member_quota not between 0 and 50
    or (p_role <> 'enorias' and (p_family_member_quota > 0 or p_social_member_quota > 0)) then
    raise exception 'Cotă invalidă pentru rolul ales' using errcode = '22023';
  end if;
  if not public.is_sealed_pair(p_display_name, p_display_name_lookup, true)
    or not public.is_sealed_pair(p_email, p_email_lookup, false)
    or not public.is_sealed_pair(p_phone, p_phone_lookup, false)
    or (p_last_name is not null and not public.is_sealed_value(p_last_name))
    or (p_first_name is not null and not public.is_sealed_value(p_first_name)) then
    raise exception 'Date personale necriptate sau invalide' using errcode = '22023';
  end if;
  perform public.assert_personal_data_sealed();

  insert into public.profiles (
    display_name, display_name_lookup, last_name, first_name, email, email_lookup, phone, phone_lookup,
    role, enrolled_by, family_member_quota, social_member_quota
  )
  values (
    p_display_name, p_display_name_lookup, p_last_name, p_first_name, p_email, p_email_lookup, p_phone, p_phone_lookup,
    p_role, v_actor.id, p_family_member_quota, p_social_member_quota
  )
  returning * into v_profile;

  if p_family_member_quota > 0 then
    insert into public.user_functions (user_id, function_key, granted_by)
    values (v_profile.id, 'familie.administrare', v_actor.id)
    on conflict (user_id, function_key) do nothing;
  end if;
  perform public.log_user_admin('creare', v_actor.id, v_profile.id);
  return query select v_profile.id, v_profile.account_id;
end;
$$;

drop function public.create_enrollment(text, text, text, text, text, text, text, text, public.user_role);
create function public.create_enrollment(
  p_email text,
  p_email_lookup text,
  p_display_name text,
  p_display_name_lookup text,
  p_last_name text,
  p_first_name text,
  p_phone text,
  p_phone_lookup text,
  p_role public.user_role,
  p_family_member_quota integer,
  p_social_member_quota integer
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
  if not found or not public.profile_has_function(v_actor.id, 'utilizatori.invitare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_role <> 'enorias' and not v_actor.is_developer then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_family_member_quota is null or p_family_member_quota not between 0 and 50
    or p_social_member_quota is null or p_social_member_quota not between 0 and 50
    or (p_role <> 'enorias' and (p_family_member_quota > 0 or p_social_member_quota > 0)) then
    raise exception 'Cotă invalidă pentru rolul ales' using errcode = '22023';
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
    display_name, display_name_lookup, last_name, first_name, email, email_lookup, phone, phone_lookup, role,
    is_active, enrollment_pending, enrolled_by, family_member_quota, social_member_quota
  )
  values (
    p_display_name, p_display_name_lookup, p_last_name, p_first_name, p_email, p_email_lookup, p_phone, p_phone_lookup,
    p_role, false, true, v_actor.id, p_family_member_quota, p_social_member_quota
  )
  returning * into v_profile;

  if p_family_member_quota > 0 then
    insert into public.user_functions (user_id, function_key, granted_by)
    values (v_profile.id, 'familie.administrare', v_actor.id)
    on conflict (user_id, function_key) do nothing;
  end if;
  update public.invitations i set revoked_at = now()
  where i.profile_id is null and i.email_lookup = p_email_lookup and i.accepted_at is null and i.revoked_at is null;

  perform public.log_user_admin('inrolare', v_actor.id, v_profile.id);
  return query select v_profile.id, v_profile.account_id;
end;
$$;

revoke execute on function public.create_profile(text, text, text, text, text, text, text, text, public.user_role, integer, integer),
  public.create_enrollment(text, text, text, text, text, text, text, text, public.user_role, integer, integer)
from public, anon, authenticated;
grant execute on function public.create_profile(text, text, text, text, text, text, text, text, public.user_role, integer, integer),
  public.create_enrollment(text, text, text, text, text, text, text, text, public.user_role, integer, integer)
to authenticated;

create function public.invite_existing_to_group_by_lookup(p_group uuid, p_lookup_field text, p_lookup text)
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
    select p.account_id
    from public.profiles p
    where p.is_active and p.role = 'enorias' and not p.is_developer
      and ((p_lookup_field = 'display_name' and p.display_name_lookup = p_lookup)
        or (p_lookup_field = 'email' and p.email_lookup = p_lookup)
        or (p_lookup_field = 'phone' and p.phone_lookup = p_lookup))
    order by p.account_id
    limit 2
  ) found;
  if v_matches <> 1 then
    raise exception 'Identificator inexistent sau ambiguu' using errcode = '22023';
  end if;
  perform public.invite_existing_to_group(p_group, v_account_id);
end;
$$;

revoke execute on function public.invite_existing_to_group_by_lookup(uuid, text, text) from public, anon, authenticated;
grant execute on function public.invite_existing_to_group_by_lookup(uuid, text, text) to authenticated;

create or replace function public.family_admins_list()
returns table (profile_id uuid, display_name text, account_id bigint, granted_at timestamptz, has_family boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.has_function('familie.acordare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query
  select p.id, p.display_name, p.account_id, uf.granted_at,
    exists (
      select 1 from public.group_members m
      join public.groups g on g.id = m.group_id
      where m.profile_id = p.id and m.is_admin and g.kind = 'familie'
    )
  from public.user_functions uf
  join public.profiles p on p.id = uf.user_id
  where uf.function_key = 'familie.administrare'
  order by uf.granted_at desc;
end;
$$;

create or replace function public.group_notification_settings()
returns table (group_id uuid, forward_notifications boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
begin
  if v_actor is null then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query
  select g.id, g.forward_notifications
  from public.groups g
  where public.group_is_admin(g.id, v_actor);
end;
$$;

create or replace function public.push_recipients(p_profile uuid)
returns table (recipient uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id from public.profiles p where p.id = p_profile and p.is_active
  union
  select distinct admin.profile_id
  from public.group_members m
  join public.groups g on g.id = m.group_id
  join public.group_members admin on admin.group_id = g.id and admin.is_admin
    and admin.profile_id <> p_profile and admin.consented_at is not null and admin.approved_at is not null
  join public.profiles owner on owner.id = admin.profile_id and owner.is_active
  where m.profile_id = p_profile and g.forward_notifications
    and m.consented_at is not null and m.approved_at is not null
    and public.group_is_active(g.id);
$$;

create or replace function public.confession_bookable_members(p_priest_key text)
returns table (profile_id uuid, display_name text)
language sql
stable
security definer
set search_path = ''
as $$
  select member.id, member.display_name
  from (
    select distinct on (p.id) p.id, p.display_name, p.account_id
    from public.groups g
    join public.group_members m on m.group_id = g.id
    join public.profiles p on p.id = m.profile_id
    where public.has_function('spovedanie.programare')
      and public.profile_represents((select public.current_profile_id()), p.id)
      and public.profile_has_function(p.id, 'spovedanie.programare')
      and (p.confession_priest_key is null or p.confession_priest_key = p_priest_key)
    order by p.id
  ) member
  order by member.account_id;
$$;

create or replace function public.catechesis_enrollable_people()
returns table (
  profile_id uuid,
  display_name text,
  group_id uuid,
  group_kind public.group_kind,
  group_name text,
  enrolled_programs uuid[]
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.catechesis_require_viewer();
begin
  return query
  select p.id, p.display_name, null::uuid, null::public.group_kind, null::text,
    coalesce((select array_agg(e.program_id) from public.catechesis_enrollments e where e.profile_id = p.id), '{}')
  from public.profiles p
  where p.id = v_actor and p.role = 'enorias'
  union all
  select p.id, p.display_name, g.id, g.kind, g.name,
    coalesce((select array_agg(e.program_id) from public.catechesis_enrollments e where e.profile_id = p.id), '{}')
  from public.groups g
  join public.group_members m on m.group_id = g.id and m.consented_at is not null and m.approved_at is not null
  join public.profiles p on p.id = m.profile_id and p.is_active and p.role = 'enorias'
  where public.group_is_admin(g.id, v_actor) and m.profile_id <> v_actor
    and public.group_is_active(g.id)
    and public.profile_has_function(p.id, 'cateheza_copii.vizualizare');
end;
$$;

create or replace function public.enroll_catechesis(p_program uuid, p_profile uuid, p_group uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.catechesis_require_viewer();
  v_open boolean;
  v_id uuid;
begin
  select c.enrollment_open into v_open from public.catechesis_programs c where c.id = p_program for share;
  if not found or p_profile is null then
    raise exception 'Program inexistent' using errcode = '22023';
  end if;

  if p_profile = v_actor then
    if p_group is not null or not exists (
      select 1 from public.profiles p where p.id = v_actor and p.role = 'enorias'
    ) then
      raise exception 'Neautorizat' using errcode = '42501';
    end if;
  elsif p_group is null or not exists (
    select 1
    from public.groups g
    join public.group_members m on m.group_id = g.id and m.profile_id = p_profile
      and m.consented_at is not null and m.approved_at is not null
    join public.profiles p on p.id = m.profile_id and p.is_active and p.role = 'enorias'
    where g.id = p_group and public.group_is_admin(g.id, v_actor) and public.group_is_active(g.id)
      and public.profile_has_function(p.id, 'cateheza_copii.vizualizare')
  ) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;

  if not v_open then
    raise exception 'Nu se mai fac înscrieri' using errcode = '23514';
  end if;

  insert into public.catechesis_enrollments (program_id, profile_id, group_id, enrolled_by)
  values (p_program, p_profile, p_group, v_actor)
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.cancel_catechesis_enrollment(p_enrollment uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_enrollment public.catechesis_enrollments;
begin
  if v_actor is null then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  select * into v_enrollment from public.catechesis_enrollments e where e.id = p_enrollment;
  if not found then
    raise exception 'Înscriere inexistentă' using errcode = '22023';
  end if;
  if not (
    v_enrollment.profile_id = v_actor
    or public.has_function('cateheza_copii.gestionare')
    or public.profile_represents(v_actor, v_enrollment.profile_id)
    or public.group_is_admin(v_enrollment.group_id, v_actor)
  ) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  delete from public.catechesis_enrollments e where e.id = p_enrollment;
end;
$$;

create or replace function public.my_catechesis()
returns table (
  enrollment_id uuid,
  program_id uuid,
  title text,
  coordinator text,
  profile_id uuid,
  display_name text,
  is_self boolean,
  can_cancel boolean,
  next_starts_at timestamp,
  next_ends_at timestamp,
  next_location text,
  next_topic text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.catechesis_require_viewer();
  v_now timestamp := (now() at time zone 'Europe/Bucharest');
begin
  return query
  select e.id, c.id, c.title, c.coordinator, p.id, p.display_name, p.id = v_actor,
    coalesce(p.id = v_actor or public.group_is_admin(g.id, v_actor)
      or public.profile_represents(v_actor, p.id), false),
    n.starts_at, n.ends_at, n.location, n.topic
  from public.catechesis_enrollments e
  join public.catechesis_programs c on c.id = e.program_id
  join public.profiles p on p.id = e.profile_id
  left join public.groups g on g.id = e.group_id
  left join lateral (
    select mt.starts_at, mt.ends_at, mt.location, mt.topic
    from public.catechesis_meetings mt
    where mt.program_id = c.id and mt.published_at is not null and mt.ends_at > v_now
    order by mt.starts_at
    limit 1
  ) n on true
  where exists (select 1 from public.catechesis_audience(e.id) a where a.profile_id = v_actor)
  order by c.age_min, c.title;
end;
$$;

alter function public.personal_data_export(uuid) rename to personal_data_export_owner_flag;

create function public.personal_data_export(p_profile uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_data jsonb;
  v_groups jsonb;
begin
  v_data := public.personal_data_export_owner_flag(p_profile);
  select coalesce(jsonb_agg(jsonb_build_object(
    'tip', g.kind,
    'nume', g.name,
    'stare', g.status,
    'administrator_grup', public.group_is_admin(g.id, p_profile),
    'creat_de_grup', m.created_by_group,
    'adaugat_la', m.added_at,
    'acord_la', m.consented_at,
    'aprobat_la', m.approved_at
  ) order by m.added_at), '[]'::jsonb)
  into v_groups
  from public.group_members m
  join public.groups g on g.id = m.group_id
  where m.profile_id = p_profile;

  return jsonb_set(v_data, '{grupuri}', v_groups, true);
end;
$$;

revoke execute on function public.personal_data_export_owner_flag(uuid), public.personal_data_export(uuid)
from public, anon, authenticated;
grant execute on function public.personal_data_export(uuid) to authenticated;

create or replace function public.delete_profile_account(p_profile uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor public.profiles;
  v_target public.profiles;
  v_group uuid;
  v_successor uuid;
begin
  select * into v_actor from public.profiles where id = (select public.current_profile_id());
  if not found or not public.profile_has_function(v_actor.id, 'utilizatori.stergere') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  select * into v_target from public.profiles where id = p_profile for update;
  if not found or v_target.is_developer or v_target.id = v_actor.id then
    raise exception 'Cont invalid' using errcode = '22023';
  end if;
  if not v_actor.is_developer and (
    v_target.role <> 'enorias'
    or not exists (select 1 from public.account_deletion_requests where profile_id = p_profile)
  ) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;

  for v_group in select g.id from public.groups g where g.owner_id = p_profile for update loop
    select m.profile_id into v_successor
    from public.group_members m
    join public.profiles p on p.id = m.profile_id and p.is_active and p.role = 'enorias'
    where m.group_id = v_group and m.profile_id <> p_profile and m.is_admin
      and m.consented_at is not null and m.approved_at is not null
    order by m.added_at
    limit 1;

    if found then
      update public.groups set owner_id = v_successor where id = v_group;
    elsif exists (
      select 1
      from public.group_members m
      join public.profiles member on member.id = m.profile_id and member.auth_user_id is null
      where m.group_id = v_group and m.profile_id <> p_profile and m.created_by_group
    ) then
      raise exception 'Contul administrează membri fără acces propriu' using errcode = '23514';
    end if;
  end loop;

  perform public.log_user_admin('stergere', v_actor.id, p_profile);
  delete from public.invitations
  where accepted_profile = p_profile or (v_target.email_lookup is not null and email_lookup = v_target.email_lookup);
  delete from public.profiles where id = p_profile;
  return v_target.auth_user_id;
end;
$$;
