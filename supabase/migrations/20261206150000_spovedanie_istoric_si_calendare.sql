insert into public.app_functions (key, kind) values ('dezvoltator.spovedanie', 'dezvoltare');

create function public.require_developer_confession_management()
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.confession_require_developer();
  if not public.has_function('dezvoltator.spovedanie') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
end;
$$;
revoke execute on function public.require_developer_confession_management() from public, anon, authenticated;

create function public.developer_delete_past_confession_slot(p_slot uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.require_developer_confession_management();
  perform 1 from public.confession_slots s
  where s.id = p_slot and s.ends_at <= (now() at time zone 'Europe/Bucharest')
  for update;
  if not found then
    raise exception 'Sesiune încheiată inexistentă' using errcode = '22023';
  end if;
  delete from public.confession_bookings where slot_id = p_slot;
  delete from public.confession_slots where id = p_slot;
end;
$$;

create function public.developer_delete_past_confession_booking(p_booking uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.require_developer_confession_management();
  perform 1 from public.confession_bookings b
  join public.confession_slots s on s.id = b.slot_id
  where b.id = p_booking
    and s.starts_at + make_interval(mins => b.seat_number * s.minutes_per_seat) <= (now() at time zone 'Europe/Bucharest')
  for update of b;
  if not found then
    raise exception 'Programare încheiată inexistentă' using errcode = '22023';
  end if;
  perform public.developer_delete_confession_booking(p_booking);
end;
$$;

revoke execute on function public.developer_delete_past_confession_slot(uuid),
  public.developer_delete_past_confession_booking(uuid) from public, anon, authenticated;
grant execute on function public.developer_delete_past_confession_slot(uuid),
  public.developer_delete_past_confession_booking(uuid) to authenticated;

create function public.developer_create_confession_calendar(p_name text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key text := 'calendar_' || replace(gen_random_uuid()::text, '-', '');
begin
  perform public.require_developer_confession_management();
  if not public.is_sealed_value(p_name) then
    raise exception 'Nume invalid' using errcode = '22023';
  end if;
  insert into public.confession_priests (priest_key, display_name) values (v_key, p_name);
  return v_key;
end;
$$;

create function public.developer_rename_confession_calendar(p_priest_key text, p_name text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.require_developer_confession_management();
  if not public.is_sealed_value(p_name) then
    raise exception 'Nume invalid' using errcode = '22023';
  end if;
  update public.confession_priests set display_name = p_name where priest_key = p_priest_key;
  if not found then raise exception 'Calendar inexistent' using errcode = '22023'; end if;
end;
$$;

create function public.developer_delete_confession_calendar(p_priest_key text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.require_developer_confession_management();
  perform 1 from public.confession_priests where priest_key = p_priest_key for update;
  if not found then raise exception 'Calendar inexistent' using errcode = '22023'; end if;
  delete from public.confession_bookings b
  where b.priest_key = p_priest_key or b.slot_id in (
    select s.id from public.confession_slots s where s.priest_key = p_priest_key
  );
  delete from public.confession_priests where priest_key = p_priest_key;
end;
$$;

create or replace function public.confession_priest_options()
returns table (priest_key text, display_name text, can_manage boolean, can_delegate boolean)
language sql stable security definer set search_path = ''
as $$
  select c.priest_key, c.display_name, public.can_manage_confession(c.priest_key),
    exists (select 1 from public.profiles actor where actor.id = (select public.current_profile_id())
      and (actor.is_developer or actor.id = public.confession_owner(c.priest_key)))
  from public.confession_priests c
  where public.has_function('spovedanie.programare');
$$;

create or replace function public.confession_priest_links()
returns table (priest_key text, priest_name text, profile_id uuid, profile_display_name text, account_id bigint)
language plpgsql stable security definer set search_path = ''
as $$
begin
  perform public.confession_require_developer();
  return query select c.priest_key, c.display_name, p.id, p.display_name, p.account_id
  from public.confession_priests c left join public.profiles p on p.id = c.profile_id;
end;
$$;

revoke execute on function public.developer_create_confession_calendar(text),
  public.developer_rename_confession_calendar(text, text), public.developer_delete_confession_calendar(text)
  from public, anon, authenticated;
grant execute on function public.developer_create_confession_calendar(text),
  public.developer_rename_confession_calendar(text, text), public.developer_delete_confession_calendar(text)
  to authenticated;