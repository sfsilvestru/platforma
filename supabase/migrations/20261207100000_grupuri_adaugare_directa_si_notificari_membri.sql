-- Membrii adăugați de cei cu `grupuri.gestionare` intră direct (fără acceptare);
-- notificările membrilor se aleg de fiecare administrator, pentru fiecare membru.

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
    insert into public.group_members as gm (
      group_id, profile_id, group_kind, added_by, is_admin, approved_at, consented_at, delegate_all_admins
    ) values (
      p_group, p_profile, v_kind, v_actor, v_is_admin, now(), now(), v_profile.auth_user_id is null
    ) on conflict (group_id, profile_id) do update
      set is_admin = excluded.is_admin,
        consented_at = coalesce(gm.consented_at, excluded.consented_at),
        approved_at = coalesce(gm.approved_at, excluded.approved_at);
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

create or replace function public.group_management_decide_request(p_request uuid, p_approve boolean)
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
    v_group, v_profile.id, v_request.group_kind, true, v_actor, now(), now(), v_request.email_lookup is null
  );
  update public.group_member_requests set status = 'acceptata', created_profile_id = v_profile.id,
    decided_by = v_actor, decided_at = now() where id = p_request;
  return v_profile.id;
end;
$$;

-- Apartenențele deja adăugate de un manager nu mai așteaptă acceptarea.
update public.group_members m set consented_at = now()
where m.consented_at is null and m.approved_at is not null and m.added_by is not null
  and public.profile_has_function(m.added_by, 'grupuri.gestionare');

create table public.group_notification_forwards (
  group_id uuid not null references public.groups(id) on delete cascade,
  administrator_profile_id uuid not null references public.profiles(id) on delete cascade,
  member_profile_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (group_id, administrator_profile_id, member_profile_id),
  check (administrator_profile_id <> member_profile_id)
);
create index group_notification_forwards_member on public.group_notification_forwards (member_profile_id);
alter table public.group_notification_forwards enable row level security;
revoke all on public.group_notification_forwards from public, anon, authenticated;

-- Opțiunea veche (pe grup, pentru toți administratorii) devine câte o alegere pentru fiecare membru.
insert into public.group_notification_forwards (group_id, administrator_profile_id, member_profile_id)
select g.id, admin.profile_id, member.profile_id
from public.groups g
join public.group_members admin on admin.group_id = g.id and admin.is_admin
  and admin.consented_at is not null and admin.approved_at is not null
join public.group_members member on member.group_id = g.id and member.profile_id <> admin.profile_id
  and member.consented_at is not null and member.approved_at is not null
where g.forward_notifications
on conflict do nothing;

create function public.cleanup_group_notification_forwards()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    delete from public.group_notification_forwards f
    where f.group_id = old.group_id and (f.administrator_profile_id = old.profile_id or f.member_profile_id = old.profile_id);
  elsif old.is_admin and not new.is_admin then
    delete from public.group_notification_forwards f
    where f.group_id = old.group_id and f.administrator_profile_id = old.profile_id;
  end if;
  return null;
end;
$$;
revoke execute on function public.cleanup_group_notification_forwards() from public, anon, authenticated;

create trigger group_members_cleanup_notification_forwards
after delete or update of is_admin on public.group_members
for each row execute function public.cleanup_group_notification_forwards();

create or replace function public.push_recipients(p_profile uuid)
returns table (recipient uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id from public.profiles p where p.id = p_profile and p.is_active
  union
  select f.administrator_profile_id
  from public.group_notification_forwards f
  join public.group_members m on m.group_id = f.group_id and m.profile_id = f.member_profile_id
    and m.consented_at is not null and m.approved_at is not null
  join public.profiles admin on admin.id = f.administrator_profile_id and admin.is_active
  where f.member_profile_id = p_profile
    and public.group_is_admin(f.group_id, f.administrator_profile_id)
    and public.group_is_active(f.group_id);
$$;

create function public.group_member_notification_settings()
returns table (group_id uuid, member_profile_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select f.group_id, f.member_profile_id
  from public.group_notification_forwards f
  where f.administrator_profile_id = (select public.current_profile_id());
$$;

create function public.set_group_member_notifications(p_group uuid, p_member uuid, p_enabled boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
begin
  perform public.owned_active_group(p_group);
  if p_enabled is null or p_member is null or p_member = v_actor or not exists (
    select 1 from public.group_members m
    where m.group_id = p_group and m.profile_id = p_member and m.consented_at is not null and m.approved_at is not null
  ) then
    raise exception 'Membru invalid' using errcode = '22023';
  end if;
  if p_enabled then
    insert into public.group_notification_forwards (group_id, administrator_profile_id, member_profile_id)
    values (p_group, v_actor, p_member) on conflict do nothing;
  else
    delete from public.group_notification_forwards f
    where f.group_id = p_group and f.administrator_profile_id = v_actor and f.member_profile_id = p_member;
  end if;
end;
$$;

revoke execute on function public.group_member_notification_settings(), public.set_group_member_notifications(uuid, uuid, boolean)
from public, anon, authenticated;
grant execute on function public.group_member_notification_settings(), public.set_group_member_notifications(uuid, uuid, boolean)
to authenticated;

drop function public.set_group_forward_notifications(uuid, boolean);
drop function public.group_notification_settings();
alter table public.groups drop column forward_notifications;
