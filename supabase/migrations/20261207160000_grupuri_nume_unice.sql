-- Numele familiilor și grupurilor sociale sunt unice în platformă: indexul HMAC `name_lookup`
-- (calculat de aplicație pe numele normalizat, fără spații, puncte, cratime sau underscore).
-- Codul GN001 semnalează un nume deja folosit.

alter table public.groups add column name_lookup text check (name_lookup is null or name_lookup ~ '^[0-9a-f]{64}$');
create unique index groups_name_lookup_unique on public.groups (name_lookup) where name_lookup is not null;

create function public.assert_group_name_available(p_name text, p_name_lookup text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_sealed_pair(p_name, p_name_lookup, true) then
    raise exception 'Nume invalid' using errcode = '22023';
  end if;
  if exists (select 1 from public.groups where name_lookup = p_name_lookup) then
    raise exception 'Există deja o familie sau un grup social cu acest nume' using errcode = 'GN001';
  end if;
end;
$$;
revoke execute on function public.assert_group_name_available(text, text) from public, anon, authenticated;

drop function public.create_family_group(text);
create function public.create_family_group(p_name text, p_name_lookup text)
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
  perform public.assert_group_name_available(p_name, p_name_lookup);
  insert into public.groups (kind, name, name_lookup, owner_id, status) values ('familie', p_name, p_name_lookup, v_actor, 'aprobat')
  returning id into v_group;
  insert into public.group_members (group_id, profile_id, group_kind, added_by, consented_at, approved_at, is_admin, delegate_all_admins)
  values (v_group, v_actor, 'familie', v_actor, now(), now(), true, false);
  return v_group;
end;
$$;

drop function public.request_social_group(text);
create function public.request_social_group(p_name text, p_name_lookup text)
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
  perform public.assert_group_name_available(p_name, p_name_lookup);
  insert into public.groups (kind, name, name_lookup, owner_id, status) values ('social', p_name, p_name_lookup, v_actor, 'in_asteptare')
  returning id into v_group;
  insert into public.group_members (group_id, profile_id, group_kind, added_by, consented_at, approved_at, is_admin, delegate_all_admins)
  values (v_group, v_actor, 'social', v_actor, now(), now(), true, false);
  return v_group;
end;
$$;

drop function public.request_family_group(text);
create function public.request_family_group(p_name text, p_name_lookup text)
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
  perform public.assert_group_name_available(p_name, p_name_lookup);
  insert into public.groups (kind, name, name_lookup, owner_id, status, is_enabled)
  values ('familie', p_name, p_name_lookup, v_actor.id, 'in_asteptare', true)
  returning id into v_group;
  insert into public.group_members (group_id, profile_id, group_kind, added_by, is_admin, consented_at, approved_at)
  values (v_group, v_actor.id, 'familie', v_actor.id, true, now(), now());
  return v_group;
end;
$$;

drop function public.group_management_create_group_with_member(public.group_kind, text, uuid, boolean, boolean);
drop function public.group_management_create_group(public.group_kind, text);
create function public.group_management_create_group(p_kind public.group_kind, p_name text, p_name_lookup text)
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
  if p_kind is null then raise exception 'Nume invalid' using errcode = '22023'; end if;
  perform public.assert_group_name_available(p_name, p_name_lookup);
  insert into public.groups (kind, name, name_lookup, owner_id, status, is_enabled)
  values (p_kind, p_name, p_name_lookup, v_actor, 'aprobat', true) returning id into v_group;
  return v_group;
end;
$$;

create function public.group_management_create_group_with_member(
  p_kind public.group_kind, p_name text, p_name_lookup text, p_profile uuid, p_is_admin boolean, p_move boolean
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_group uuid;
begin
  v_group := public.group_management_create_group(p_kind, p_name, p_name_lookup);
  if p_profile is not null then perform public.group_management_set_member(v_group, p_profile, true, p_is_admin, p_move); end if;
  return v_group;
end;
$$;

-- Cererea unui membru nou se face doar pentru un grup existent (numele grupurilor noi se verifică la creare).
create or replace function public.request_group_member(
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
  if not found or not v_actor.is_active or v_actor.role not in ('enorias', 'preot') or v_actor.is_developer then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_kind is null or p_group is null or p_group_name is not null
    or not public.is_sealed_pair(p_display_name, p_display_name_lookup, true)
    or not public.is_sealed_pair(p_email, p_email_lookup, false)
    or not public.is_sealed_pair(p_phone, p_phone_lookup, false)
    or (p_last_name is not null and not public.is_sealed_value(p_last_name))
    or (p_first_name is not null and not public.is_sealed_value(p_first_name)) then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  if not exists (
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
    requested_by, group_id, group_kind, display_name, display_name_lookup,
    last_name, first_name, email, email_lookup, phone, phone_lookup
  ) values (
    v_actor.id, p_group, p_kind, p_display_name, p_display_name_lookup,
    p_last_name, p_first_name, p_email, p_email_lookup, p_phone, p_phone_lookup
  ) returning id into v_request;
  return v_request;
end;
$$;

-- Completarea indexului pentru grupurile existente (din consola developer, cu cheia Workerului).
create function public.developer_groups_missing_name_lookup(p_limit integer)
returns table (group_id uuid, name text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.profiles p where p.id = (select public.current_profile_id()) and p.is_developer) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_limit is null or p_limit not between 1 and 500 then raise exception 'Limită invalidă' using errcode = '22023'; end if;
  return query select g.id, g.name from public.groups g where g.name_lookup is null order by g.created_at limit p_limit;
end;
$$;

create function public.developer_set_group_name_lookup(p_group uuid, p_name_lookup text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.profiles p where p.id = (select public.current_profile_id()) and p.is_developer) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_name_lookup is null or p_name_lookup !~ '^[0-9a-f]{64}$' then raise exception 'Index invalid' using errcode = '22023'; end if;
  if exists (select 1 from public.groups where name_lookup = p_name_lookup and id <> p_group) then
    raise exception 'Există deja o familie sau un grup social cu acest nume' using errcode = 'GN001';
  end if;
  update public.groups set name_lookup = p_name_lookup where id = p_group;
end;
$$;

revoke execute on function public.create_family_group(text, text), public.request_social_group(text, text),
  public.request_family_group(text, text), public.group_management_create_group(public.group_kind, text, text),
  public.group_management_create_group_with_member(public.group_kind, text, text, uuid, boolean, boolean),
  public.developer_groups_missing_name_lookup(integer), public.developer_set_group_name_lookup(uuid, text)
from public, anon, authenticated;
grant execute on function public.create_family_group(text, text), public.request_social_group(text, text),
  public.request_family_group(text, text), public.group_management_create_group(public.group_kind, text, text),
  public.group_management_create_group_with_member(public.group_kind, text, text, uuid, boolean, boolean),
  public.developer_groups_missing_name_lookup(integer), public.developer_set_group_name_lookup(uuid, text)
to authenticated;
