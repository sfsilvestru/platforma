create or replace function public.confession_bookings_check_schedule_days()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role public.user_role;
  v_target_day date;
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

  select existing_slot.starts_at::date into v_conflicting_day
  from public.confession_bookings existing_booking
  join public.confession_slots existing_slot on existing_slot.id = existing_booking.slot_id
  where existing_booking.profile_id = new.profile_id
    and existing_slot.starts_at::date between v_target_day - 4 and v_target_day + 4
  limit 1;

  if found then
    raise exception 'Între programările unui enoriaș trebuie să fie cel puțin 5 zile calendaristice.'
      using errcode = '23514';
  end if;
  return new;
end;
$$;