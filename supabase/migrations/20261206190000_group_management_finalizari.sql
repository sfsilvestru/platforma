-- Finalizează tranziția de grupuri fără a modifica migrările deja aplicate.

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
  if not public.has_function('grupuri_sociale.solicitare') or not public.is_sealed_value(p_name)
    or not exists (
      select 1 from public.profiles p where p.id = v_actor and p.is_active
        and p.role in ('enorias', 'preot') and not p.is_developer
    ) then
    raise exception 'Neautorizat sau cerere invalidă' using errcode = '42501';
  end if;
  if exists (select 1 from public.group_members where profile_id = v_actor and group_kind = 'social') then
    raise exception 'Puteți face parte dintr-un singur grup social' using errcode = '23505';
  end if;
  insert into public.groups (kind, name, owner_id, status) values ('social', p_name, v_actor, 'in_asteptare')
  returning id into v_group;
  insert into public.group_members (group_id, profile_id, group_kind, added_by, consented_at, approved_at, is_admin, delegate_all_admins)
  values (v_group, v_actor, 'social', v_actor, now(), now(), true, false);
  return v_group;
end;
$$;

create function public.request_family_group(p_name text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor public.profiles;
  v_group uuid;
begin
  select * into v_actor from public.profiles where id = (select public.current_profile_id());
  if not found or not v_actor.is_active or v_actor.role not in ('enorias', 'preot') or v_actor.is_developer
    or not public.is_sealed_value(p_name) then
    raise exception 'Neautorizat sau cerere invalidă' using errcode = '42501';
  end if;
  if exists (select 1 from public.group_members where profile_id = v_actor.id and group_kind = 'familie') then
    raise exception 'Faceți deja parte dintr-o familie' using errcode = '23505';
  end if;
  insert into public.groups (kind, name, owner_id, status, is_enabled)
  values ('familie', p_name, v_actor.id, 'in_asteptare', true)
  returning id into v_group;
  insert into public.group_members (group_id, profile_id, group_kind, added_by, is_admin, consented_at, approved_at)
  values (v_group, v_actor.id, 'familie', v_actor.id, true, now(), now());
  return v_group;
end;
$$;

create or replace function public.group_is_admin(p_group uuid, p_profile uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.group_members m
    join public.profiles p on p.id = m.profile_id and p.is_active and p.role in ('enorias', 'preot')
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
    select 1 from public.groups g
    join public.group_members m on m.group_id = g.id and m.is_admin
      and m.consented_at is not null and m.approved_at is not null
    join public.profiles p on p.id = m.profile_id and p.is_active and p.role in ('enorias', 'preot')
    where g.id = p_group and g.status = 'aprobat' and g.is_enabled
  );
$$;

create or replace function public.group_management_snapshot()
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
      where g.status = 'in_asteptare'
    ), '[]'::jsonb),
    'users', coalesce((
      select jsonb_agg(jsonb_build_object(
        'profile_id', p.id, 'account_id', p.account_id, 'display_name', p.display_name,
        'email', p.email, 'has_own_access', p.auth_user_id is not null,
        'family_group_id', (select m.group_id from public.group_members m where m.profile_id = p.id and m.group_kind = 'familie' limit 1),
        'social_group_id', (select m.group_id from public.group_members m where m.profile_id = p.id and m.group_kind = 'social' limit 1),
        'orphaned', p.auth_user_id is null and not exists (
          select 1 from public.group_members m join public.groups g on g.id = m.group_id
          where m.profile_id = p.id and m.consented_at is not null and m.approved_at is not null and public.group_is_active(g.id)
        )
      ) order by p.account_id)
      from public.profiles p where p.role in ('enorias', 'preot') and not p.is_developer and (p.is_active or p.enrollment_pending)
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
revoke execute on function public.group_management_snapshot() from public, anon, authenticated;
grant execute on function public.group_management_snapshot() to authenticated;

create or replace function public.group_management_decide_group(p_group uuid, p_approve boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_group public.groups;
begin
  if not public.has_function('grupuri.gestionare') or p_approve is null then raise exception 'Neautorizat' using errcode = '42501'; end if;
  select * into v_group from public.groups where id = p_group and status = 'in_asteptare' for update;
  if not found or v_group.owner_id = v_actor then raise exception 'Cererea nu mai este în așteptare' using errcode = '22023'; end if;
  if p_approve then
    update public.groups set status = 'aprobat', decided_by = v_actor, decided_at = now() where id = p_group;
  else
    update public.groups set status = 'respins', decided_by = v_actor, decided_at = now() where id = p_group;
    delete from public.group_members where group_id = p_group and profile_id = v_group.owner_id;
  end if;
end;
$$;

create or replace function public.set_group_member_admin(p_group uuid, p_profile uuid, p_admin boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member public.group_members;
  v_has_access boolean;
begin
  perform public.owned_active_group(p_group);
  select * into v_member from public.group_members where group_id = p_group and profile_id = p_profile for update;
  if not found or v_member.consented_at is null or v_member.approved_at is null or p_admin is null then
    raise exception 'Membrul trebuie să accepte invitația' using errcode = '22023';
  end if;
  select p.auth_user_id is not null into v_has_access from public.profiles p where p.id = p_profile;
  if p_admin and not v_has_access then raise exception 'Utilizatorul trebuie să aibă acces propriu pentru a fi administrator' using errcode = '23514'; end if;
  if not p_admin and v_member.is_admin and (
    select count(*) from public.group_members m where m.group_id = p_group and m.is_admin
      and m.consented_at is not null and m.approved_at is not null
  ) <= 1 then delete from public.groups where id = p_group; return; end if;
  update public.group_members set is_admin = p_admin where group_id = p_group and profile_id = p_profile;
end;
$$;

create or replace function public.group_management_set_member(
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
begin
  if not public.has_function('grupuri.gestionare') then raise exception 'Neautorizat' using errcode = '42501'; end if;
  if p_in_group is null or p_is_admin is null or p_move is null then raise exception 'Cerere invalidă' using errcode = '22023'; end if;
  select kind into v_kind from public.groups where id = p_group for update;
  if not found then raise exception 'Grup inexistent' using errcode = '22023'; end if;
  select * into v_profile from public.profiles where id = p_profile and role in ('enorias', 'preot') and not is_developer and is_active;
  if not found then raise exception 'Utilizator inexistent' using errcode = '22023'; end if;
  if p_is_admin and v_profile.auth_user_id is null then
    raise exception 'Utilizatorul trebuie să aibă acces propriu pentru a fi administrator' using errcode = '23514';
  end if;
  if p_in_group then
    for v_old in
      select m.* from public.group_members m
      where m.profile_id = p_profile and m.group_id <> p_group and (m.group_kind = v_kind or p_move)
      order by (m.group_kind = v_kind) desc, m.added_at
    loop
      if v_old.group_kind = v_kind and not p_move then raise exception 'Enoriașul este deja într-un alt grup de acest tip' using errcode = '23505'; end if;
      if v_old.is_admin then
        select m.profile_id into v_successor from public.group_members m
        join public.profiles p on p.id = m.profile_id and p.is_active and p.role in ('enorias', 'preot')
        where m.group_id = v_old.group_id and m.profile_id <> p_profile and m.is_admin
          and m.consented_at is not null and m.approved_at is not null order by m.added_at limit 1;
        if found then update public.groups set owner_id = v_successor where id = v_old.group_id and owner_id = p_profile;
        else delete from public.groups where id = v_old.group_id; continue; end if;
      end if;
      delete from public.group_members where group_id = v_old.group_id and profile_id = p_profile;
    end loop;
    select * into v_old from public.group_members m where m.group_id = p_group and m.profile_id = p_profile for update;
    if found and v_old.is_admin and not p_is_admin and (
      select count(*) from public.group_members m where m.group_id = p_group and m.profile_id <> p_profile
        and m.is_admin and m.consented_at is not null and m.approved_at is not null
    ) = 0 then delete from public.groups where id = p_group; return; end if;
    insert into public.group_members (
      group_id, profile_id, group_kind, added_by, is_admin, approved_at, consented_at, delegate_all_admins
    ) values (
      p_group, p_profile, v_kind, v_actor, p_is_admin, now(),
      case when v_profile.auth_user_id is null then now() end, v_profile.auth_user_id is null
    ) on conflict (group_id, profile_id) do update set is_admin = excluded.is_admin;
  else
    select * into v_old from public.group_members m where m.group_id = p_group and m.profile_id = p_profile for update;
    if not found then raise exception 'Utilizatorul nu este în acest grup' using errcode = '22023'; end if;
    if v_old.is_admin then
      select m.profile_id into v_successor from public.group_members m
      join public.profiles p on p.id = m.profile_id and p.is_active and p.role in ('enorias', 'preot')
      where m.group_id = p_group and m.profile_id <> p_profile and m.is_admin
        and m.consented_at is not null and m.approved_at is not null order by m.added_at limit 1;
      if found then update public.groups set owner_id = v_successor where id = p_group and owner_id = p_profile;
      else delete from public.groups where id = p_group; return; end if;
    end if;
    delete from public.group_members where group_id = p_group and profile_id = p_profile;
  end if;
end;
$$;

create or replace function public.group_management_create_group_with_member(
  p_kind public.group_kind, p_name text, p_profile uuid, p_is_admin boolean, p_move boolean
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_group uuid;
begin
  v_group := public.group_management_create_group(p_kind, p_name);
  if p_profile is not null then perform public.group_management_set_member(v_group, p_profile, true, p_is_admin, p_move); end if;
  return v_group;
end;
$$;

revoke execute on function public.request_family_group(text),
  public.group_management_create_group_with_member(public.group_kind, text, uuid, boolean, boolean),
  public.group_is_admin(uuid, uuid), public.group_is_active(uuid)
from public, anon, authenticated;
grant execute on function public.request_family_group(text),
  public.group_management_create_group_with_member(public.group_kind, text, uuid, boolean, boolean)
to authenticated;
grant execute on function public.set_group_member_admin(uuid, uuid, boolean) to authenticated;

create function public.group_confession_calendar_members()
returns table (
  member_profile_id uuid,
  member_display_name text,
  member_account_id bigint,
  group_id uuid,
  group_name text,
  group_kind public.group_kind,
  priest_key text,
  priest_name text
)
language sql
stable
security definer
set search_path = ''
as $$
  select distinct on (member.id, priest.priest_key)
    member.id, member.display_name, member.account_id, g.id, g.name, g.kind,
    priest.priest_key, priest.display_name
  from public.groups g
  join public.group_members m on m.group_id = g.id
  join public.profiles member on member.id = m.profile_id
  join public.confession_priests priest on priest.priest_key = member.confession_priest_key
  where public.profile_represents((select public.current_profile_id()), member.id)
    and public.profile_has_function(member.id, 'spovedanie.programare')
    and public.group_is_active(g.id)
  order by member.id, priest.priest_key, g.kind;
$$;

revoke execute on function public.group_confession_calendar_members() from public, anon, authenticated;
grant execute on function public.group_confession_calendar_members() to authenticated;
