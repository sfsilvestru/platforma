-- Spovedanie Live: chemarea rămâne vizibilă (cu starea „confirmată”) pentru toți cei care o primesc
-- (persoana și administratorii familiei sau grupului ei) până când fiecare o ascunde pentru contul său.
-- Confirmarea („Am înțeles”/„Confirmă”) o marchează văzută pentru preot și o ascunde doar pentru cel care confirmă.

create table public.confession_call_hidden (
  profile_id uuid not null references public.profiles (id) on delete cascade,
  slot_id uuid not null references public.confession_slots (id) on delete cascade,
  seat_number integer not null,
  -- Momentul chemării ascunse; o chemare nouă pe același loc reapare.
  call_at timestamptz not null,
  primary key (profile_id, slot_id, seat_number)
);

alter table public.confession_call_hidden enable row level security;
revoke all on public.confession_call_hidden from anon, authenticated;

-- Chemarea curentă a unui loc: persoana chemată, momentul ultimei chemări și dacă a fost confirmată.
create function public.confession_seat_call(p_slot uuid, p_seat integer)
returns table (person_id uuid, call_at timestamptz, seen boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select person.id,
    case
      when a.attendee_profile_id is not null then case when a.call_profile_id = a.attendee_profile_id then a.call_at end
      when a.attendee_name is null then last_call.created_at
    end,
    case
      when a.attendee_profile_id is not null then a.call_seen_at is not null
      else last_call.seen_at is not null
    end
  from (select 1) one
  left join public.confession_bookings b on b.slot_id = p_slot and b.seat_number = p_seat
  left join public.confession_attendance a
    on a.slot_id = p_slot and a.seat_number = p_seat and a.booking_id is not distinct from b.id
  cross join lateral (
    select coalesce(a.attendee_profile_id, case when a.attendee_name is null then b.profile_id end) as id
  ) person
  left join lateral (
    select n.created_at, n.seen_at
    from public.confession_notices n
    where n.booking_id = b.id and n.kind = 'chemare'
    order by n.created_at desc
    limit 1
  ) last_call on true;
$$;

revoke execute on function public.confession_seat_call(uuid, integer) from public, anon, authenticated;

create function public.hide_confession_call_for(p_actor uuid, p_slot uuid, p_seat integer)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.confession_call_hidden (profile_id, slot_id, seat_number, call_at)
  select p_actor, p_slot, p_seat, c.call_at
  from public.confession_seat_call(p_slot, p_seat) c
  where p_actor is not null and c.call_at is not null
  on conflict (profile_id, slot_id, seat_number) do update set call_at = excluded.call_at;
$$;

revoke execute on function public.hide_confession_call_for(uuid, uuid, integer) from public, anon, authenticated;

-- „Ascunde”: doar pentru contul care apasă; nu schimbă starea văzută de preot.
create function public.hide_confession_call(p_slot uuid, p_seat integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_person uuid;
begin
  select c.person_id into v_person from public.confession_seat_call(p_slot, p_seat) c;
  if v_actor is null or v_person is null or (
    v_person <> v_actor
    and not (public.has_function('spovedanie.programare') and public.profile_represents(v_actor, v_person))
  ) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  perform public.hide_confession_call_for(v_actor, p_slot, p_seat);
end;
$$;

revoke execute on function public.hide_confession_call(uuid, integer) from public, anon, authenticated;
grant execute on function public.hide_confession_call(uuid, integer) to authenticated;

create or replace function public.mark_confession_call_seen(p_slot uuid, p_seat integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
begin
  if v_actor is null then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  update public.confession_attendance a
  set call_seen_at = coalesce(a.call_seen_at, now())
  where a.slot_id = p_slot and a.seat_number = p_seat
    and a.attendee_profile_id = v_actor and a.call_profile_id = v_actor;
  if not found then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  perform public.hide_confession_call_for(v_actor, p_slot, p_seat);
end;
$$;

create or replace function public.mark_represented_call_seen(p_slot uuid, p_seat integer)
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
  perform public.hide_confession_call_for(v_actor, p_slot, p_seat);
end;
$$;

create or replace function public.mark_confession_notices_seen(p_booking uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_profile uuid;
  v_priest_key text;
  v_slot uuid;
  v_seat integer;
  v_allowed boolean := false;
begin
  select b.profile_id, s.priest_key, b.slot_id, b.seat_number into v_profile, v_priest_key, v_slot, v_seat
  from public.confession_bookings b
  left join public.confession_slots s on s.id = b.slot_id
  where b.id = p_booking;
  if not found or v_actor is null then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;

  if v_profile = v_actor or (public.has_function('spovedanie.programare') and public.can_represent(v_profile)) then
    update public.confession_notices n set seen_at = now()
    where n.booking_id = p_booking and n.kind = 'chemare' and n.seen_at is null;
    perform public.hide_confession_call_for(v_actor, v_slot, v_seat);
    v_allowed := true;
  end if;
  if v_priest_key is not null and public.can_manage_confession(v_priest_key) then
    update public.confession_notices n set seen_at = now()
    where n.booking_id = p_booking and n.kind <> 'chemare' and n.seen_at is null;
    v_allowed := true;
  end if;
  if not v_allowed then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
end;
$$;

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
  represented_name text,
  call_seen boolean,
  represented_call_seen boolean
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
    case when person.id = v_actor and shown.ok then cur.at end,
    case when b.profile_id = v_actor then latest_notice.kind end,
    case when b.profile_id = v_actor then latest_notice.delay_minutes end,
    case when b.profile_id = v_actor then latest_notice.created_at end,
    rep.ok,
    case when rep.ok and shown.ok then cur.at end,
    case when rep.ok then member.display_name end,
    coalesce(person.id = v_actor and shown.ok and cur.seen, false),
    coalesce(rep.ok and shown.ok and cur.seen, false)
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
    select n.created_at, n.seen_at
    from public.confession_notices n
    where n.booking_id = b.id and n.kind = 'chemare'
    order by n.created_at desc
    limit 1
  ) latest_call on true
  left join lateral (
    select
      case
        when a.attendee_profile_id is not null then case when a.call_profile_id = a.attendee_profile_id then a.call_at end
        when a.attendee_name is null then latest_call.created_at
      end as at,
      case
        when a.attendee_profile_id is not null then a.call_seen_at is not null
        else latest_call.seen_at is not null
      end as seen
  ) cur on true
  -- Chemarea dispare după bifarea locului (ulterioară chemării) sau după ce contul curent a ascuns-o.
  left join lateral (
    select cur.at is not null and (a.status is null or a.marked_at < cur.at) and not exists (
      select 1 from public.confession_call_hidden h
      where h.profile_id = v_actor and h.slot_id = s.id and h.seat_number = seats.n and h.call_at >= cur.at
    ) as ok
  ) shown on true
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
