alter table public.confession_slots
  add column minutes_per_seat integer not null default 15;

update public.confession_slots
set minutes_per_seat = greatest(
  5,
  floor((extract(epoch from (ends_at - starts_at)) / 60 / seat_count / 5))::integer * 5
);

alter table public.confession_slots
  add constraint confession_slots_minutes_per_seat_check
  check (minutes_per_seat between 5 and 720 and minutes_per_seat % 5 = 0);

drop function public.confession_calendar(text, date, date);

create function public.confession_calendar(p_priest_key text, p_from date, p_until date)
returns table (
  item_type text,
  item_id uuid,
  starts_at timestamp,
  ends_at timestamp,
  label text,
  seat_count integer,
  minutes_per_seat integer,
  seat_number integer,
  occupied boolean,
  booking_id uuid,
  booked_by text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_manage boolean := public.can_manage_confession(p_priest_key);
begin
  if not public.has_function('spovedanie.programare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if not exists (select 1 from public.confession_priests where confession_priests.priest_key = p_priest_key)
    or p_from is null or p_until is null or p_until < p_from or p_until - p_from > 30 then
    raise exception 'Interval invalid' using errcode = '22023';
  end if;

  return query
  select 'slot'::text, s.id, s.starts_at, s.ends_at, null::text, s.seat_count, s.minutes_per_seat,
    seats.seat_number, b.id is not null,
    case when v_manage or b.profile_id = v_actor then b.id else null end,
    case when v_manage then p.display_name else null end
  from public.confession_slots s
  cross join lateral generate_series(1, s.seat_count) as seats(seat_number)
  left join public.confession_bookings b on b.slot_id = s.id and b.seat_number = seats.seat_number
  left join public.profiles p on p.id = b.profile_id
  where s.priest_key = p_priest_key
    and s.starts_at < (p_until + 1)::timestamp
    and s.ends_at > p_from::timestamp
    and s.ends_at > (now() at time zone 'Europe/Bucharest')
  union all
  select 'block'::text, b.id, b.starts_at, b.ends_at, b.label, null::integer, null::integer,
    null::integer, null::boolean, null::uuid, null::text
  from public.confession_blocks b
  where b.priest_key = p_priest_key
    and b.starts_at < (p_until + 1)::timestamp
    and b.ends_at > p_from::timestamp
    and b.ends_at > (now() at time zone 'Europe/Bucharest')
  order by 3, 1, 8;
end;
$$;

create function public.update_confession_slot_settings(
  p_slot uuid,
  p_seat_count integer,
  p_minutes_per_seat integer
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_slot public.confession_slots;
  v_duration_minutes integer;
begin
  select * into v_slot from public.confession_slots where id = p_slot for update;
  if not found or not public.can_manage_confession(v_slot.priest_key) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_seat_count is null or p_seat_count not between 1 and 50
    or p_minutes_per_seat is null or p_minutes_per_seat not between 5 and 720
    or p_minutes_per_seat % 5 <> 0 then
    raise exception 'Setări sesiune invalide' using errcode = '22023';
  end if;

  v_duration_minutes := floor(extract(epoch from (v_slot.ends_at - v_slot.starts_at)) / 60)::integer;
  if p_seat_count * p_minutes_per_seat > v_duration_minutes then
    raise exception 'Locurile și minutele alocate depășesc durata sesiunii' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.confession_bookings b
    where b.slot_id = p_slot and b.seat_number > p_seat_count
  ) then
    raise exception 'Nu se poate reduce numărul sub locurile deja rezervate' using errcode = '23505';
  end if;

  update public.confession_slots
  set seat_count = p_seat_count,
      minutes_per_seat = p_minutes_per_seat
  where id = p_slot;
end;
$$;

revoke execute on function public.confession_calendar(text, date, date)
from public, anon, authenticated;
grant execute on function public.confession_calendar(text, date, date)
to authenticated;

create or replace function public.create_confession_slot(
  p_priest_key text,
  p_starts_at timestamp,
  p_ends_at timestamp,
  p_seat_count integer,
  p_minutes_per_seat integer
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_slot uuid;
  v_duration_minutes integer;
begin
  if not public.can_manage_confession(p_priest_key) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_starts_at is null or p_ends_at is null or p_starts_at <= (now() at time zone 'Europe/Bucharest')
    or p_ends_at <= p_starts_at or p_ends_at - p_starts_at > interval '12 hours'
    or p_seat_count is null or p_seat_count not between 1 and 50
    or p_minutes_per_seat is null or p_minutes_per_seat not between 5 and 720 or p_minutes_per_seat % 5 <> 0 then
    raise exception 'Interval sau setări invalide' using errcode = '22023';
  end if;

  v_duration_minutes := floor(extract(epoch from (p_ends_at - p_starts_at)) / 60)::integer;
  if p_seat_count * p_minutes_per_seat > v_duration_minutes then
    raise exception 'Locurile și minutele alocate depășesc durata sesiunii' using errcode = '22023';
  end if;
  perform 1 from public.confession_priests where priest_key = p_priest_key for update;
  if not found then
    raise exception 'Preot inexistent' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.confession_slots s
    where s.priest_key = p_priest_key and s.starts_at < p_ends_at and s.ends_at > p_starts_at
  ) or exists (
    select 1 from public.confession_blocks b
    where b.priest_key = p_priest_key and b.starts_at < p_ends_at and b.ends_at > p_starts_at
  ) then
    raise exception 'Intervalul se suprapune cu un interval existent' using errcode = '23P01';
  end if;

  insert into public.confession_slots (priest_key, starts_at, ends_at, seat_count, minutes_per_seat, created_by)
  values (p_priest_key, p_starts_at, p_ends_at, p_seat_count, p_minutes_per_seat, v_actor)
  returning id into v_slot;
  return v_slot;
end;
$$;

create or replace function public.create_confession_schedule(
  p_priest_key text,
  p_from date,
  p_until date,
  p_weekdays integer[],
  p_start_time time,
  p_end_time time,
  p_seat_count integer
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_day date;
  v_starts_at timestamp;
  v_ends_at timestamp;
  v_duration_minutes integer;
  v_minutes_per_seat integer;
  v_actor uuid := (select public.current_profile_id());
  v_created integer := 0;
begin
  if not public.can_manage_confession(p_priest_key) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_from is null or p_until is null
    or p_from < (now() at time zone 'Europe/Bucharest')::date
    or p_until < p_from or p_until - p_from > 90
    or p_start_time is null or p_end_time is null or p_end_time <= p_start_time
    or p_end_time - p_start_time > interval '12 hours'
    or p_seat_count is null or p_seat_count not between 1 and 50
    or p_weekdays is null or cardinality(p_weekdays) not between 1 and 7 then
    raise exception 'Program invalid' using errcode = '22023';
  end if;
  if exists (
    select 1 from unnest(p_weekdays) as selected(day_number)
    where selected.day_number is null or selected.day_number not between 1 and 7
  ) or cardinality(p_weekdays) <> (
    select count(distinct selected.day_number) from unnest(p_weekdays) as selected(day_number)
  ) then
    raise exception 'Zilele selectate nu sunt valide' using errcode = '22023';
  end if;
  v_duration_minutes := floor(extract(epoch from (p_end_time - p_start_time)) / 60)::integer;
  if p_seat_count * 5 > v_duration_minutes then
    raise exception 'Numărul de locuri nu încape în durata sesiunii' using errcode = '22023';
  end if;
  v_minutes_per_seat := greatest(5, floor(v_duration_minutes / p_seat_count / 5)::integer * 5);

  perform 1 from public.confession_priests where priest_key = p_priest_key for update;
  if not found then
    raise exception 'Preot inexistent' using errcode = '22023';
  end if;
  for v_day in
    select generated.day_at::date
    from generate_series(p_from::timestamp, p_until::timestamp, interval '1 day') as generated(day_at)
    where extract(isodow from generated.day_at)::integer = any(p_weekdays)
  loop
    v_starts_at := v_day + p_start_time;
    v_ends_at := v_day + p_end_time;
    if exists (
      select 1 from public.confession_slots s
      where s.priest_key = p_priest_key and s.starts_at < v_ends_at and s.ends_at > v_starts_at
    ) or exists (
      select 1 from public.confession_blocks b
      where b.priest_key = p_priest_key and b.starts_at < v_ends_at and b.ends_at > v_starts_at
    ) then
      raise exception 'Programul se suprapune cu un interval existent' using errcode = '23P01';
    end if;
    insert into public.confession_slots (priest_key, starts_at, ends_at, seat_count, minutes_per_seat, created_by)
    values (p_priest_key, v_starts_at, v_ends_at, p_seat_count, v_minutes_per_seat, v_actor);
    v_created := v_created + 1;
  end loop;
  if v_created = 0 then
    raise exception 'Nu există zile selectate în intervalul ales' using errcode = '22023';
  end if;
  return v_created;
end;
$$;

create or replace function public.create_confession_slot(
  p_priest_key text,
  p_starts_at timestamp,
  p_ends_at timestamp,
  p_seat_count integer
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_duration_minutes integer;
  v_minutes_per_seat integer;
begin
  if p_starts_at is null or p_ends_at is null or p_ends_at <= p_starts_at
    or p_seat_count is null or p_seat_count not between 1 and 50 then
    raise exception 'Interval sau locuri invalide' using errcode = '22023';
  end if;
  v_duration_minutes := floor(extract(epoch from (p_ends_at - p_starts_at)) / 60)::integer;
  if p_seat_count * 5 > v_duration_minutes then
    raise exception 'Numărul de locuri nu încape în durata sesiunii' using errcode = '22023';
  end if;
  v_minutes_per_seat := greatest(5, floor(v_duration_minutes / p_seat_count / 5)::integer * 5);
  return public.create_confession_slot(p_priest_key, p_starts_at, p_ends_at, p_seat_count, v_minutes_per_seat);
end;
$$;

revoke execute on function public.update_confession_slot_settings(uuid, integer, integer)
from public, anon, authenticated;
revoke execute on function public.create_confession_slot(text, timestamp, timestamp, integer, integer)
from public, anon, authenticated;
grant execute on function public.update_confession_slot_settings(uuid, integer, integer)
to authenticated;
grant execute on function public.create_confession_slot(text, timestamp, timestamp, integer, integer)
to authenticated;
revoke execute on function public.confession_calendar(text, date, date)
from public, anon, authenticated;
grant execute on function public.confession_calendar(text, date, date)
to authenticated;