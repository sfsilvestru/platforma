-- Preoții fără privilegii pot cere membri noi; primul membru cu acces propriu adăugat de manager devine administrator.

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
  v_is_admin boolean;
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
    -- Un grup fără administrator îl primește pe primul membru cu acces propriu.
    v_is_admin := p_is_admin or (
      v_profile.auth_user_id is not null
      and not exists (select 1 from public.group_members m where m.group_id = p_group and m.profile_id <> p_profile and m.is_admin)
    );
    insert into public.group_members (
      group_id, profile_id, group_kind, added_by, is_admin, approved_at, consented_at, delegate_all_admins
    ) values (
      p_group, p_profile, v_kind, v_actor, v_is_admin, now(),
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
