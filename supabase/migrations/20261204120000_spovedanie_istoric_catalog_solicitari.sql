-- Spovedanie: chemarea înlocuitorilor cu cont, istoricul programărilor (trecute, doar pentru vizualizare; developerul
-- le poate corecta), catalogul spovedaniilor pe enoriaș și solicitările enoriașilor către preot.

-- Chemarea înlocuitorilor -----------------------------------------------------

alter table public.confession_attendance
  add column call_at timestamptz,
  add column call_seen_at timestamptz,
  -- Chemarea rămâne valabilă doar pentru persoana chemată (o schimbare a înlocuitorului o anulează).
  add column call_profile_id uuid references public.profiles (id) on delete set null;

create or replace function public.call_confession_attendee(p_slot uuid, p_seat integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_booking uuid := public.confession_attendance_target(p_slot, p_seat);
  v_attendee uuid;
  v_external boolean := false;
  v_last_call timestamptz;
begin
  select a.attendee_profile_id, a.attendee_name is not null,
    case when a.call_profile_id = a.attendee_profile_id and a.call_seen_at is null then a.call_at end
  into v_attendee, v_external, v_last_call
  from public.confession_attendance a
  where a.slot_id = p_slot and a.seat_number = p_seat;

  if v_attendee is not null then
    if v_last_call > now() - interval '1 minute' then
      return;
    end if;
    update public.confession_attendance a
    set call_at = now(), call_seen_at = null, call_profile_id = v_attendee
    where a.slot_id = p_slot and a.seat_number = p_seat;
    insert into public.push_outbox (profile_id, topic, created_by)
    select v_attendee, 'chemare', v_actor
    where public.push_has_subscription(v_attendee);
    return;
  end if;
  if coalesce(v_external, false) then
    raise exception 'Persoana nu are cont în platformă' using errcode = '22023';
  end if;
  if v_booking is null then
    raise exception 'Locul este liber' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.confession_notices n
    where n.booking_id = v_booking and n.kind = 'chemare' and n.seen_at is null
      and n.created_at > now() - interval '1 minute'
  ) then
    return;
  end if;
  insert into public.confession_notices (booking_id, kind, created_by)
  values (v_booking, 'chemare', v_actor);
end;
$$;

-- Înlocuitorul confirmă chemarea (echivalentul „Am înțeles” pentru titularul programării).
create function public.mark_confession_call_seen(p_slot uuid, p_seat integer)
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
  set call_seen_at = now()
  where a.slot_id = p_slot and a.seat_number = p_seat
    and a.attendee_profile_id = v_actor and a.call_profile_id = v_actor;
  if not found then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
end;
$$;

-- Înlocuitorul cu cont își vede locul ca „programarea mea” (fără acțiunile legate de programarea titularului).
create or replace function public.confession_live_seats(p_priest_key text, p_day date)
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
  notice_at timestamptz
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
    case when b.profile_id = v_actor then latest_notice.created_at end
  from public.confession_slots s
  cross join lateral generate_series(1, s.seat_count) as seats(n)
  left join public.confession_bookings b on b.slot_id = s.id and b.seat_number = seats.n
  left join public.confession_attendance a
    on a.slot_id = s.id and a.seat_number = seats.n and a.booking_id is not distinct from b.id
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

create or replace function public.confession_session_seats(p_priest_key text, p_day date)
returns table (
  slot_id uuid,
  slot_starts_at timestamp,
  slot_ends_at timestamp,
  seat_number integer,
  seat_starts_at timestamp,
  seat_ends_at timestamp,
  booking_id uuid,
  booked_by text,
  status text,
  attendee_name text,
  attendee_external boolean,
  notice_kind text,
  notice_delay integer,
  notice_at timestamptz,
  notice_seen boolean,
  call_at timestamptz,
  call_seen boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.can_manage_confession(p_priest_key) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_day is null then
    raise exception 'Zi invalidă' using errcode = '22023';
  end if;

  return query
  select s.id, s.starts_at, s.ends_at, seats.n,
    s.starts_at + make_interval(mins => (seats.n - 1) * s.minutes_per_seat),
    s.starts_at + make_interval(mins => seats.n * s.minutes_per_seat),
    b.id, holder.display_name,
    case
      when b.id is null and a.attendee_profile_id is null and a.attendee_name is null then null
      else a.status
    end,
    coalesce(attendee.display_name, a.attendee_name),
    a.attendee_name is not null,
    latest_notice.kind, latest_notice.delay_minutes, latest_notice.created_at, latest_notice.seen_at is not null,
    case
      when a.attendee_profile_id is not null then case when a.call_profile_id = a.attendee_profile_id then a.call_at end
      when a.attendee_name is null then latest_call.created_at
    end,
    case
      when a.attendee_profile_id is not null then a.call_profile_id = a.attendee_profile_id and a.call_seen_at is not null
      else latest_call.seen_at is not null
    end
  from public.confession_slots s
  cross join lateral generate_series(1, s.seat_count) as seats(n)
  left join public.confession_bookings b on b.slot_id = s.id and b.seat_number = seats.n
  left join public.profiles holder on holder.id = b.profile_id
  left join public.confession_attendance a
    on a.slot_id = s.id and a.seat_number = seats.n and a.booking_id is not distinct from b.id
  left join public.profiles attendee on attendee.id = a.attendee_profile_id
  left join lateral (
    select n.kind, n.delay_minutes, n.created_at, n.seen_at
    from public.confession_notices n
    where n.booking_id = b.id and n.kind <> 'chemare'
    order by n.created_at desc
    limit 1
  ) latest_notice on true
  left join lateral (
    select n.created_at, n.seen_at
    from public.confession_notices n
    where n.booking_id = b.id and n.kind = 'chemare'
    order by n.created_at desc
    limit 1
  ) latest_call on true
  where s.priest_key = p_priest_key
    and s.starts_at >= p_day::timestamp
    and s.starts_at < (p_day + 1)::timestamp
  order by 5, 4;
end;
$$;

-- Lista din Spovedanie Live afișează și numele și prenumele (ca în programator).
drop function public.confession_attendee_candidates(text);

create function public.confession_attendee_candidates(p_priest_key text)
returns table (profile_id uuid, display_name text, last_name text, first_name text, account_id bigint, assigned boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
begin
  if v_actor is null or not exists (select 1 from public.confession_priests c where c.priest_key = p_priest_key)
    or not exists (
      select 1 from public.profiles actor
      where actor.id = v_actor and actor.is_active
        and (
          actor.is_developer
          or public.profile_has_function(actor.id, 'spovedanie.gestionare')
          or actor.id = public.confession_owner(p_priest_key)
        )
    ) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;

  return query
  select p.id, p.display_name, p.last_name, p.first_name, p.account_id, p.confession_priest_key is not distinct from p_priest_key
  from public.profiles p
  where p.is_active and p.role = 'enorias' and not p.is_developer
  order by p.account_id;
end;
$$;

-- Istoricul în programator --------------------------------------------------------

-- Locurile trecute rămân vizibile (fără modificări, cu excepția developerului); `attendance` arată prezența consemnată
-- doar celor care văd și numele (titularul, reprezentantul sau gestionarul).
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
  booked_by text,
  published boolean,
  holder_profile_id uuid,
  past boolean,
  attendance text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_manage boolean := public.can_manage_confession(p_priest_key);
  v_now timestamp := (now() at time zone 'Europe/Bucharest');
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
    case when visible.ok then b.id end,
    case when visible.ok then p.display_name end,
    s.published_at is not null,
    case when visible.ok then b.profile_id end,
    s.starts_at + make_interval(mins => seats.seat_number * s.minutes_per_seat) <= v_now,
    case when visible.ok then a.status end
  from public.confession_slots s
  cross join lateral generate_series(1, s.seat_count) as seats(seat_number)
  left join public.confession_bookings b on b.slot_id = s.id and b.seat_number = seats.seat_number
  left join public.profiles p on p.id = b.profile_id
  left join public.confession_attendance a
    on a.slot_id = s.id and a.seat_number = seats.seat_number and a.booking_id = b.id
  cross join lateral (
    select b.id is not null and (v_manage or b.profile_id = v_actor or public.can_represent(b.profile_id)) as ok
  ) visible
  where s.priest_key = p_priest_key
    and s.starts_at < (p_until + 1)::timestamp
    and s.ends_at > p_from::timestamp
    and (v_manage or s.published_at is not null)
  union all
  select 'block'::text, b.id, b.starts_at, b.ends_at, b.label, null::integer, null::integer,
    null::integer, null::boolean, null::uuid, null::text, true, null::uuid, b.ends_at <= v_now, null::text
  from public.confession_blocks b
  where b.priest_key = p_priest_key
    and b.starts_at < (p_until + 1)::timestamp
    and b.ends_at > p_from::timestamp
    and b.ends_at > v_now
  order by 3, 1, 8;
end;
$$;

-- Corecturile developerului (inclusiv în trecut) ------------------------------------

create function public.confession_require_developer()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
begin
  if v_actor is null or not exists (select 1 from public.profiles p where p.id = v_actor and p.is_active and p.is_developer) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return v_actor;
end;
$$;

-- Pune direct un enoriaș pe un loc (fără editare și fără notificări); titularul anterior este șters.
create function public.developer_set_confession_booking(p_slot uuid, p_seat integer, p_account bigint)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.confession_require_developer();
  v_slot public.confession_slots;
  v_profile uuid;
  v_current public.confession_bookings;
  v_booking uuid;
begin
  select * into v_slot from public.confession_slots s where s.id = p_slot for update;
  if not found or p_seat is null or p_seat not between 1 and v_slot.seat_count then
    raise exception 'Loc invalid' using errcode = '22023';
  end if;
  select p.id into v_profile
  from public.profiles p
  where p.account_id = p_account and p.is_active and p.role = 'enorias' and not p.is_developer
    and public.profile_has_function(p.id, 'spovedanie.programare');
  if v_profile is null then
    raise exception 'Enoriaș inexistent' using errcode = '22023';
  end if;

  select * into v_current from public.confession_bookings b where b.slot_id = p_slot and b.seat_number = p_seat;
  if v_current.profile_id = v_profile then
    return v_current.id;
  end if;
  if exists (select 1 from public.confession_bookings b where b.slot_id = p_slot and b.profile_id = v_profile) then
    raise exception 'Enoriașul are deja un loc în această sesiune' using errcode = '23505';
  end if;
  delete from public.confession_attendance a where a.slot_id = p_slot and a.seat_number = p_seat;
  delete from public.confession_bookings b where b.id = v_current.id;
  insert into public.confession_bookings (slot_id, profile_id, seat_number, assigned_by)
  values (p_slot, v_profile, p_seat, v_actor)
  returning id into v_booking;
  return v_booking;
end;
$$;

create function public.developer_delete_confession_booking(p_booking uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.confession_require_developer();
  delete from public.confession_attendance a where a.booking_id = p_booking;
  delete from public.confession_bookings b where b.id = p_booking;
  if not found then
    raise exception 'Programare inexistentă' using errcode = '22023';
  end if;
end;
$$;

-- Catalogul spovedaniilor --------------------------------------------------------

-- Pe enoriaș: prezențe, absențe și programări nemarcate în perioadă, ultima spovedanie (prezent) oricând la acest preot
-- și lista datelor. Persoana este înlocuitorul cu cont, dacă există, altfel titularul programării.
create function public.confession_catalog(p_priest_key text, p_from date, p_until date)
returns table (
  profile_id uuid,
  display_name text,
  last_name text,
  first_name text,
  account_id bigint,
  assigned boolean,
  present_count integer,
  absent_count integer,
  unmarked_count integer,
  last_present date,
  entries jsonb
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if not public.can_manage_confession(p_priest_key) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_from is null or p_until is null or p_until < p_from or p_until - p_from > 1830 then
    raise exception 'Interval invalid' using errcode = '22023';
  end if;

  return query
  with seat_rows as (
    select coalesce(a.attendee_profile_id, case when a.attendee_name is null then b.profile_id end) as person,
      s.starts_at + make_interval(mins => (b.seat_number - 1) * s.minutes_per_seat) as seat_start,
      a.status as seat_status
    from public.confession_bookings b
    join public.confession_slots s on s.id = b.slot_id
    left join public.confession_attendance a
      on a.slot_id = b.slot_id and a.seat_number = b.seat_number and a.booking_id = b.id
    where s.priest_key = p_priest_key
    union all
    select a.attendee_profile_id,
      s.starts_at + make_interval(mins => (a.seat_number - 1) * s.minutes_per_seat),
      a.status
    from public.confession_attendance a
    join public.confession_slots s on s.id = a.slot_id
    where s.priest_key = p_priest_key and a.booking_id is null and a.attendee_profile_id is not null
  ), in_period as (
    select r.person, r.seat_start, r.seat_status
    from seat_rows r
    where r.person is not null
      and r.seat_start >= p_from::timestamp
      and r.seat_start < (p_until + 1)::timestamp
  ), people as (
    select p.id as person
    from public.profiles p
    where p.is_active and p.role = 'enorias' and not p.is_developer and p.confession_priest_key = p_priest_key
    union
    select r.person from in_period r
  )
  select p.id, p.display_name, p.last_name, p.first_name, p.account_id,
    p.confession_priest_key is not distinct from p_priest_key,
    (select count(*)::integer from in_period r where r.person = p.id and r.seat_status = 'prezent'),
    (select count(*)::integer from in_period r where r.person = p.id and r.seat_status = 'absent'),
    (select count(*)::integer from in_period r where r.person = p.id and r.seat_status is null),
    (select max(r.seat_start)::date from seat_rows r where r.person = p.id and r.seat_status = 'prezent'),
    coalesce((
      select jsonb_agg(jsonb_build_object('la', to_char(r.seat_start, 'YYYY-MM-DD HH24:MI'), 'stare', r.seat_status) order by r.seat_start desc)
      from in_period r where r.person = p.id
    ), '[]'::jsonb)
  from people x
  join public.profiles p on p.id = x.person
  order by p.account_id;
end;
$$;

-- Solicitările enoriașilor către preot -------------------------------------------------

create table public.confession_requests (
  id uuid primary key default gen_random_uuid(),
  priest_key text not null references public.confession_priests (priest_key) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  -- Textul scris de enoriaș, criptat în Worker (`confession_request`).
  message text not null check (public.is_sealed_value(message)),
  created_at timestamptz not null default now(),
  seen_at timestamptz,
  resolved_at timestamptz,
  resolved_by uuid references public.profiles (id) on delete set null
);

create index confession_requests_priest_idx on public.confession_requests (priest_key, resolved_at, created_at desc);
create index confession_requests_profile_idx on public.confession_requests (profile_id, created_at desc);

alter table public.confession_requests enable row level security;
revoke all on public.confession_requests from anon, authenticated;

alter table public.push_outbox drop constraint push_outbox_topic_check;
alter table public.push_outbox add constraint push_outbox_topic_check check (topic in ('chemare', 'spovedanie', 'solicitare'));

-- Cel mult 3 solicitări nerezolvate la un preot și una la 2 minute; preotul titular primește o notificare push.
create function public.send_confession_request(p_priest_key text, p_message text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_assigned text;
  v_owner uuid;
  v_request uuid;
begin
  if v_actor is null or not public.has_function('spovedanie.programare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if not exists (select 1 from public.confession_priests c where c.priest_key = p_priest_key)
    or not public.is_sealed_value(p_message) then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  select p.confession_priest_key into v_assigned from public.profiles p where p.id = v_actor;
  if v_assigned is not null and v_assigned <> p_priest_key then
    raise exception 'Solicitarea se trimite duhovnicului ales' using errcode = '42501';
  end if;
  if (select count(*) from public.confession_requests r
      where r.profile_id = v_actor and r.priest_key = p_priest_key and r.resolved_at is null) >= 3
    or exists (select 1 from public.confession_requests r
      where r.profile_id = v_actor and r.created_at > now() - interval '2 minutes') then
    raise exception 'Prea multe solicitări' using errcode = '54000';
  end if;

  insert into public.confession_requests (priest_key, profile_id, message)
  values (p_priest_key, v_actor, p_message)
  returning id into v_request;

  v_owner := public.confession_owner(p_priest_key);
  insert into public.push_outbox (profile_id, topic, created_by)
  select v_owner, 'solicitare', v_actor
  where v_owner is not null and public.push_has_subscription(v_owner);
  return v_request;
end;
$$;

create function public.my_confession_requests(p_priest_key text)
returns table (id uuid, message text, created_at timestamptz, seen boolean, resolved boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_actor uuid := (select public.current_profile_id());
begin
  if v_actor is null then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query
  select r.id, r.message, r.created_at, r.seen_at is not null, r.resolved_at is not null
  from public.confession_requests r
  where r.profile_id = v_actor and r.priest_key = p_priest_key
  order by r.created_at desc
  limit 10;
end;
$$;

create function public.confession_requests_for(p_priest_key text)
returns table (
  id uuid,
  profile_id uuid,
  display_name text,
  last_name text,
  first_name text,
  account_id bigint,
  message text,
  created_at timestamptz,
  seen_at timestamptz,
  resolved_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if not public.can_manage_confession(p_priest_key) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query
  select r.id, p.id, p.display_name, p.last_name, p.first_name, p.account_id, r.message, r.created_at, r.seen_at, r.resolved_at
  from public.confession_requests r
  join public.profiles p on p.id = r.profile_id
  where r.priest_key = p_priest_key
    and (r.resolved_at is null or r.resolved_at > now() - interval '60 days')
  order by r.resolved_at is not null, r.created_at desc
  limit 200;
end;
$$;

create function public.confession_request_counts(p_priest_key text)
returns table (unseen_count integer, open_count integer)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.can_manage_confession(p_priest_key) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query
  select count(*) filter (where r.seen_at is null)::integer, count(*)::integer
  from public.confession_requests r
  where r.priest_key = p_priest_key and r.resolved_at is null;
end;
$$;

create function public.mark_confession_requests_seen(p_priest_key text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if not public.can_manage_confession(p_priest_key) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  update public.confession_requests r set seen_at = now()
  where r.priest_key = p_priest_key and r.seen_at is null;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create function public.resolve_confession_request(p_request uuid, p_resolved boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_priest_key text;
begin
  select r.priest_key into v_priest_key from public.confession_requests r where r.id = p_request;
  if v_priest_key is null or not public.can_manage_confession(v_priest_key) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  update public.confession_requests r
  set resolved_at = case when p_resolved then now() end,
      resolved_by = case when p_resolved then (select public.current_profile_id()) end,
      seen_at = coalesce(r.seen_at, now())
  where r.id = p_request;
end;
$$;

revoke execute on function
  public.call_confession_attendee(uuid, integer),
  public.mark_confession_call_seen(uuid, integer),
  public.confession_live_seats(text, date),
  public.confession_session_seats(text, date),
  public.confession_attendee_candidates(text),
  public.confession_calendar(text, date, date),
  public.confession_require_developer(),
  public.developer_set_confession_booking(uuid, integer, bigint),
  public.developer_delete_confession_booking(uuid),
  public.confession_catalog(text, date, date),
  public.send_confession_request(text, text),
  public.my_confession_requests(text),
  public.confession_requests_for(text),
  public.confession_request_counts(text),
  public.mark_confession_requests_seen(text),
  public.resolve_confession_request(uuid, boolean)
from public, anon, authenticated;

grant execute on function
  public.call_confession_attendee(uuid, integer),
  public.mark_confession_call_seen(uuid, integer),
  public.confession_live_seats(text, date),
  public.confession_session_seats(text, date),
  public.confession_attendee_candidates(text),
  public.confession_calendar(text, date, date),
  public.developer_set_confession_booking(uuid, integer, bigint),
  public.developer_delete_confession_booking(uuid),
  public.confession_catalog(text, date, date),
  public.send_confession_request(text, text),
  public.my_confession_requests(text),
  public.confession_requests_for(text),
  public.confession_request_counts(text),
  public.mark_confession_requests_seen(text),
  public.resolve_confession_request(uuid, boolean)
to authenticated;
