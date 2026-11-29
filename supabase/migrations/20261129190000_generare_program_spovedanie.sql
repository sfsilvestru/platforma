create function public.create_confession_schedule(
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

    insert into public.confession_slots (priest_key, starts_at, ends_at, seat_count, created_by)
    values (p_priest_key, v_starts_at, v_ends_at, p_seat_count, v_actor);
    v_created := v_created + 1;
  end loop;

  if v_created = 0 then
    raise exception 'Nu există zile selectate în intervalul ales' using errcode = '22023';
  end if;
  return v_created;
end;
$$;

revoke execute on function public.create_confession_schedule(text, date, date, integer[], time, time, integer)
from public, anon, authenticated;
grant execute on function public.create_confession_schedule(text, date, date, integer[], time, time, integer)
to authenticated;