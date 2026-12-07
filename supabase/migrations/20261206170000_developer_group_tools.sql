-- Instrumente developer pentru permisiunea de administrare a grupurilor, duhovnici și jurnal.

create function public.developer_group_access_list()
returns table (profile_id uuid)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.profiles p where p.id = (select public.current_profile_id()) and p.is_developer) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query
  select uf.user_id from public.user_functions uf where uf.function_key = 'grupuri.gestionare';
end;
$$;

create function public.group_management_priest_assignments()
returns table (profile_id uuid, priest_key text, priest_name text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.has_function('grupuri.gestionare') then raise exception 'Neautorizat' using errcode = '42501'; end if;
  return query
  select p.id, p.confession_priest_key, c.display_name
  from public.profiles p
  left join public.confession_priests c on c.priest_key = p.confession_priest_key
  where p.role = 'enorias' and not p.is_developer and (p.is_active or p.enrollment_pending)
  order by p.account_id;
end;
$$;

create function public.group_management_set_priest(p_profile uuid, p_priest_key text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_target public.profiles;
  v_cancelled integer;
begin
  if not public.has_function('grupuri.gestionare') then raise exception 'Neautorizat' using errcode = '42501'; end if;
  select * into v_target from public.profiles where id = p_profile and role = 'enorias' and not is_developer for update;
  if not found then raise exception 'Enoriaș inexistent' using errcode = '22023'; end if;
  if p_priest_key is null or not exists (select 1 from public.confession_priests where priest_key = p_priest_key) then
    raise exception 'Preot invalid' using errcode = '22023';
  end if;

  with removed as (
    delete from public.confession_bookings booking
    using public.confession_slots slot
    where booking.slot_id = slot.id and booking.profile_id = p_profile
      and slot.priest_key <> p_priest_key
      and slot.starts_at > (now() at time zone 'Europe/Bucharest')
    returning booking.id
  ) select count(*)::integer into v_cancelled from removed;

  update public.profiles set confession_priest_key = p_priest_key where id = p_profile;
  return coalesce(v_cancelled, 0);
end;
$$;

create function public.developer_user_admin_log_list(p_limit integer)
returns table (
  id bigint,
  created_at timestamptz,
  action text,
  actor_account_id bigint,
  actor_display_name text,
  target_account_id bigint,
  target_display_name text
)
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
  return query
  select l.id, l.created_at, l.action, l.actor_account_id, actor.display_name, l.target_account_id, target.display_name
  from public.user_admin_log l
  left join public.profiles actor on actor.id = l.actor_id
  left join public.profiles target on target.id = l.target_id
  order by l.created_at desc, l.id desc
  limit p_limit;
end;
$$;

create function public.developer_user_admin_log_delete(p_ids bigint[])
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_deleted integer;
begin
  if not exists (select 1 from public.profiles p where p.id = (select public.current_profile_id()) and p.is_developer) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_ids is null or cardinality(p_ids) not between 1 and 500 then
    raise exception 'Selectați între 1 și 500 de înregistrări' using errcode = '22023';
  end if;
  delete from public.user_admin_log where id = any(p_ids);
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke execute on function public.developer_group_access_list(), public.group_management_priest_assignments(),
  public.group_management_set_priest(uuid, text), public.developer_user_admin_log_list(integer),
  public.developer_user_admin_log_delete(bigint[])
from public, anon, authenticated;

grant execute on function public.developer_group_access_list(), public.group_management_priest_assignments(),
  public.group_management_set_priest(uuid, text), public.developer_user_admin_log_list(integer),
  public.developer_user_admin_log_delete(bigint[])
to authenticated;
