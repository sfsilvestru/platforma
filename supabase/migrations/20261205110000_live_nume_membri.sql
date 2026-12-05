-- Spovedanie Live: administratorul familiei sau grupului vede și numele membrilor de pe locuri (pentru chemarea lor).
drop function public.confession_live_seats(text, date);

create function public.confession_live_seats(p_priest_key text, p_day date)
returns table (
  slot_id uuid,
  slot_starts_at timestamp,
  slot_ends_at timestamp,
  minutes_per_seat integer,
  seat_number integer,
  seat_starts_at timestamp,
  seat_ends_at timestamp,
  occupied boolean,
  done boolean,
  mine boolean,
  my_booking_id uuid,
  my_status text,
  my_replaced boolean,
  call_at timestamptz,
  notice_kind text,
  notice_delay integer,
  notice_at timestamptz,
  represented boolean,
  represented_call_at timestamptz,
  -- Numele vizual (criptat) al membrului reprezentat; doar pentru administratorul lui.
  represented_name text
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
  if p_day is null or not exists (select 1 from public.confession_priests c where c.priest_key = p_priest_key) then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;

  return query
  select s.id, s.starts_at, s.ends_at, s.minutes_per_seat, seats.n,
    s.starts_at + make_interval(mins => (seats.n - 1) * s.minutes_per_seat),
    s.starts_at + make_interval(mins => seats.n * s.minutes_per_seat),
    b.id is not null or a.attendee_profile_id is not null or a.attendee_name is not null,
    a.status is not null and (b.id is not null or a.attendee_profile_id is not null or a.attendee_name is not null),
    coalesce(b.profile_id = v_actor, false) or coalesce(a.attendee_profile_id = v_actor, false),
    case when b.profile_id = v_actor then b.id end,
    case when b.profile_id = v_actor or a.attendee_profile_id = v_actor then a.status end,
    coalesce(
      b.profile_id = v_actor
        and (a.attendee_profile_id is not null or a.attendee_name is not null)
        and a.attendee_profile_id is distinct from v_actor,
      false
    ),
    case
      when a.attendee_profile_id = v_actor and a.call_profile_id = v_actor and a.call_seen_at is null then a.call_at
      when b.profile_id = v_actor and a.attendee_profile_id is null and a.attendee_name is null then latest_call.created_at
    end,
    case when b.profile_id = v_actor then latest_notice.kind end,
    case when b.profile_id = v_actor then latest_notice.delay_minutes end,
    case when b.profile_id = v_actor then latest_notice.created_at end,
    rep.ok,
    case
      when not rep.ok then null
      when a.attendee_profile_id is not null then
        case when a.call_profile_id = a.attendee_profile_id and a.call_seen_at is null then a.call_at end
      else latest_call.created_at
    end,
    case when rep.ok then member.display_name end
  from public.confession_slots s
  cross join lateral generate_series(1, s.seat_count) as seats(n)
  left join public.confession_bookings b on b.slot_id = s.id and b.seat_number = seats.n
  left join public.confession_attendance a
    on a.slot_id = s.id and a.seat_number = seats.n and a.booking_id is not distinct from b.id
  left join lateral (
    select coalesce(a.attendee_profile_id, case when a.attendee_name is null then b.profile_id end) as id
  ) person on true
  left join lateral (
    select coalesce(person.id is not null and person.id <> v_actor and public.profile_represents(v_actor, person.id), false) as ok
  ) rep on true
  left join public.profiles member on member.id = person.id
  left join lateral (
    select n.created_at
    from public.confession_notices n
    where n.booking_id = b.id and n.kind = 'chemare' and n.seen_at is null
    order by n.created_at desc
    limit 1
  ) latest_call on true
  left join lateral (
    select n.kind, n.delay_minutes, n.created_at
    from public.confession_notices n
    where n.booking_id = b.id and n.kind <> 'chemare'
    order by n.created_at desc
    limit 1
  ) latest_notice on true
  where s.priest_key = p_priest_key
    and s.published_at is not null
    and s.starts_at >= p_day::timestamp
    and s.starts_at < (p_day + 1)::timestamp
  order by 6, 5;
end;
$$;

revoke execute on function public.confession_live_seats(text, date) from public, anon, authenticated;
grant execute on function public.confession_live_seats(text, date) to authenticated;
