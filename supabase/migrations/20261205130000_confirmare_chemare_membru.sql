-- Administratorul familiei sau grupului confirmă chemarea unui membru (după loc), din Spovedanie Live.
create function public.mark_represented_call_seen(p_slot uuid, p_seat integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_booking public.confession_bookings;
  v_attendance public.confession_attendance;
  v_person uuid;
begin
  if v_actor is null or not public.has_function('spovedanie.programare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  select * into v_booking from public.confession_bookings b where b.slot_id = p_slot and b.seat_number = p_seat;
  select * into v_attendance from public.confession_attendance a
  where a.slot_id = p_slot and a.seat_number = p_seat and a.booking_id is not distinct from v_booking.id;
  v_person := coalesce(v_attendance.attendee_profile_id, case when v_attendance.attendee_name is null then v_booking.profile_id end);
  if v_person is null or not public.profile_represents(v_actor, v_person) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;

  if v_attendance.attendee_profile_id is not null then
    update public.confession_attendance a
    set call_seen_at = now()
    where a.slot_id = p_slot and a.seat_number = p_seat and a.call_profile_id = v_person and a.call_seen_at is null;
  else
    update public.confession_notices n
    set seen_at = now()
    where n.booking_id = v_booking.id and n.kind = 'chemare' and n.seen_at is null;
  end if;
end;
$$;

revoke execute on function public.mark_represented_call_seen(uuid, integer) from public, anon, authenticated;
grant execute on function public.mark_represented_call_seen(uuid, integer) to authenticated;
