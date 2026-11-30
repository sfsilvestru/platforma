create function public.confession_bookings_check_schedule_days()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role public.user_role;
  v_target_day date;
  v_previous_service_day date;
  v_next_service_day date;
  v_conflicting_day date;
begin
  select role into v_role
  from public.profiles
  where id = new.profile_id and is_active
  for update;

  if not found then
    raise exception 'Profil inactiv sau inexistent' using errcode = '42501';
  end if;
  if v_role <> 'enorias' then
    return new;
  end if;

  select starts_at::date into v_target_day
  from public.confession_slots
  where id = new.slot_id;

  select max(service_day) into v_previous_service_day
  from (select distinct starts_at::date as service_day from public.confession_slots) days
  where service_day < v_target_day;

  select min(service_day) into v_next_service_day
  from (select distinct starts_at::date as service_day from public.confession_slots) days
  where service_day > v_target_day;

  select existing_slot.starts_at::date into v_conflicting_day
  from public.confession_bookings existing_booking
  join public.confession_slots existing_slot on existing_slot.id = existing_booking.slot_id
  where existing_booking.profile_id = new.profile_id
    and existing_slot.starts_at::date in (v_target_day, v_previous_service_day, v_next_service_day)
  limit 1;

  if found then
    raise exception 'Un enoriaș se poate programa o singură dată pe zi și nu în zile de spovedanie consecutive.'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger confession_bookings_schedule_days
before insert on public.confession_bookings
for each row execute function public.confession_bookings_check_schedule_days();

revoke execute on function public.confession_bookings_check_schedule_days() from public, anon, authenticated;