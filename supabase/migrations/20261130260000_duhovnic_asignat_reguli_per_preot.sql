alter table public.confession_priests
  add column minimum_booking_interval_days integer not null default 5
  check (minimum_booking_interval_days between 1 and 365);

alter table public.profiles
  add column confession_priest_key text references public.confession_priests (priest_key) on delete set null;

update public.profiles profile
set confession_priest_key = history.priest_key
from (
  select distinct on (booking.profile_id) booking.profile_id, slot.priest_key
  from public.confession_bookings booking
  join public.confession_slots slot on slot.id = booking.slot_id
  join public.profiles existing_profile on existing_profile.id = booking.profile_id and existing_profile.role = 'enorias'
  order by booking.profile_id, booking.created_at, booking.id
) history
where profile.id = history.profile_id;

create function public.confession_my_assignment()
returns table (
  assigned_priest_key text,
  assigned_priest_name text,
  minimum_booking_interval_days integer,
  upcoming_other_bookings bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
begin
  if v_actor is null or not public.has_function('spovedanie.programare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;

  return query
  select profile.confession_priest_key, priest.display_name,
    coalesce(priest.minimum_booking_interval_days, 5),
    (
      select count(*)
      from public.confession_bookings booking
      join public.confession_slots slot on slot.id = booking.slot_id
      where booking.profile_id = profile.id
        and slot.starts_at > (now() at time zone 'Europe/Bucharest')
        and (profile.confession_priest_key is null or slot.priest_key <> profile.confession_priest_key)
    )
  from public.profiles profile
  left join public.confession_priests priest on priest.priest_key = profile.confession_priest_key
  where profile.id = v_actor and profile.is_active and profile.role = 'enorias';
end;
$$;

create function public.set_confession_priest(p_priest_key text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_role public.user_role;
  v_cancelled integer;
begin
  if v_actor is null or not public.has_function('spovedanie.programare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;

  select role into v_role
  from public.profiles
  where id = v_actor and is_active
  for update;

  if not found or v_role <> 'enorias' then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if not exists (select 1 from public.confession_priests where priest_key = p_priest_key) then
    raise exception 'Preot invalid' using errcode = '22023';
  end if;

  with removed as (
    delete from public.confession_bookings booking
    using public.confession_slots slot
    where booking.slot_id = slot.id
      and booking.profile_id = v_actor
      and slot.priest_key <> p_priest_key
      and slot.starts_at > (now() at time zone 'Europe/Bucharest')
    returning booking.id
  )
  select count(*)::integer into v_cancelled from removed;

  update public.profiles
  set confession_priest_key = p_priest_key
  where id = v_actor;

  return v_cancelled;
end;
$$;

create function public.confession_priest_booking_policy(p_priest_key text)
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_days integer;
begin
  if v_actor is null or not exists (
    select 1 from public.profiles
    where id = v_actor and is_active and (is_developer or id = public.confession_owner(p_priest_key))
  ) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;

  select minimum_booking_interval_days into v_days
  from public.confession_priests
  where priest_key = p_priest_key;
  if not found then
    raise exception 'Preot invalid' using errcode = '22023';
  end if;
  return v_days;
end;
$$;

create function public.update_confession_priest_booking_policy(p_priest_key text, p_minimum_days integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
begin
  if v_actor is null or not exists (
    select 1 from public.profiles
    where id = v_actor and is_active and (is_developer or id = public.confession_owner(p_priest_key))
  ) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_minimum_days is null or p_minimum_days not between 1 and 365 then
    raise exception 'Interval minim invalid' using errcode = '22023';
  end if;

  update public.confession_priests
  set minimum_booking_interval_days = p_minimum_days
  where priest_key = p_priest_key;
  if not found then
    raise exception 'Preot invalid' using errcode = '22023';
  end if;
end;
$$;

create or replace function public.confession_bookings_check_schedule_days()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role public.user_role;
  v_assigned_priest_key text;
  v_target_priest_key text;
  v_target_day date;
  v_minimum_days integer;
  v_conflicting_day date;
begin
  select role, confession_priest_key into v_role, v_assigned_priest_key
  from public.profiles
  where id = new.profile_id and is_active
  for update;

  if not found then
    raise exception 'Profil inactiv sau inexistent' using errcode = '42501';
  end if;
  if v_role <> 'enorias' then
    return new;
  end if;

  select starts_at::date, priest_key into v_target_day, v_target_priest_key
  from public.confession_slots
  where id = new.slot_id;

  if v_assigned_priest_key is not null and v_assigned_priest_key <> v_target_priest_key then
    raise exception 'Programarea trebuie făcută la duhovnicul ales în profil.' using errcode = '23514';
  end if;

  if v_assigned_priest_key is null then
    update public.profiles
    set confession_priest_key = v_target_priest_key
    where id = new.profile_id;
  end if;

  select minimum_booking_interval_days into v_minimum_days
  from public.confession_priests
  where priest_key = v_target_priest_key;

  select existing_slot.starts_at::date into v_conflicting_day
  from public.confession_bookings existing_booking
  join public.confession_slots existing_slot on existing_slot.id = existing_booking.slot_id
  where existing_booking.profile_id = new.profile_id
    and existing_slot.priest_key = v_target_priest_key
    and existing_slot.starts_at::date between v_target_day - (v_minimum_days - 1) and v_target_day + (v_minimum_days - 1)
  limit 1;

  if found then
    raise exception 'Între programările la acest preot trebuie să fie cel puțin % zile calendaristice.', v_minimum_days
      using errcode = '23514';
  end if;
  return new;
end;
$$;

create or replace function public.confession_restricted_booking_days(p_from date, p_until date)
returns table (blocked_day date)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_role public.user_role;
  v_priest_key text;
  v_minimum_days integer;
begin
  if v_actor is null or not public.has_function('spovedanie.programare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_from is null or p_until is null or p_until < p_from or p_until - p_from > 30 then
    raise exception 'Interval invalid' using errcode = '22023';
  end if;

  select role, confession_priest_key into v_role, v_priest_key
  from public.profiles where id = v_actor and is_active;
  if not found or v_role <> 'enorias' or v_priest_key is null then
    return;
  end if;

  select minimum_booking_interval_days into v_minimum_days
  from public.confession_priests where priest_key = v_priest_key;

  return query
  select days.day::date
  from generate_series(p_from::timestamp, p_until::timestamp, interval '1 day') as days(day)
  where exists (
    select 1
    from public.confession_bookings booking
    join public.confession_slots slot on slot.id = booking.slot_id
    where booking.profile_id = v_actor
      and slot.priest_key = v_priest_key
      and slot.starts_at::date between days.day::date - (v_minimum_days - 1) and days.day::date + (v_minimum_days - 1)
  )
  order by days.day;
end;
$$;

revoke all on function public.confession_my_assignment() from public, anon, authenticated;
grant execute on function public.confession_my_assignment() to authenticated;
revoke all on function public.set_confession_priest(text) from public, anon, authenticated;
grant execute on function public.set_confession_priest(text) to authenticated;
revoke all on function public.confession_priest_booking_policy(text) from public, anon, authenticated;
grant execute on function public.confession_priest_booking_policy(text) to authenticated;
revoke all on function public.update_confession_priest_booking_policy(text, integer) from public, anon, authenticated;
grant execute on function public.update_confession_priest_booking_policy(text, integer) to authenticated;
revoke all on function public.confession_restricted_booking_days(date, date) from public, anon, authenticated;
grant execute on function public.confession_restricted_booking_days(date, date) to authenticated;