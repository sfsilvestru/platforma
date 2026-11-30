create function public.confession_restricted_booking_days(p_from date, p_until date)
returns table (blocked_day date)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_role public.user_role;
begin
  if v_actor is null or not public.has_function('spovedanie.programare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_from is null or p_until is null or p_until < p_from or p_until - p_from > 30 then
    raise exception 'Interval invalid' using errcode = '22023';
  end if;

  select role into v_role
  from public.profiles
  where id = v_actor and is_active;

  if not found or v_role <> 'enorias' then
    return;
  end if;

  return query
  select days.day::date
  from generate_series(p_from::timestamp, p_until::timestamp, interval '1 day') as days(day)
  where exists (
    select 1
    from public.confession_bookings booking
    join public.confession_slots slot on slot.id = booking.slot_id
    where booking.profile_id = v_actor
      and slot.starts_at::date between days.day::date - 4 and days.day::date + 4
  )
  order by days.day;
end;
$$;

revoke all on function public.confession_restricted_booking_days(date, date)
from public, anon, authenticated;
grant execute on function public.confession_restricted_booking_days(date, date)
to authenticated;