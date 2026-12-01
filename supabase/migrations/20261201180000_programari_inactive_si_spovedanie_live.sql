-- Programările rămân vizibile (inactive) după ștergerea sesiunii; Spovedanie Live: prezența consemnată de preot,
-- progresul sesiunii pentru enoriași și notificările dintre enoriaș și preot.

-- Programări inactive ----------------------------------------------------------

-- Când sesiunea este ștearsă, programarea păstrează preotul și ora locului, nu mai ține locul și nu mai
-- contează la intervalul minim (toate regulile se calculează prin `confession_slots`).
alter table public.confession_bookings
  add column priest_key text,
  add column starts_at timestamp,
  add column ends_at timestamp,
  add column inactivated_at timestamptz;

alter table public.confession_bookings alter column slot_id drop not null;
alter table public.confession_bookings drop constraint confession_bookings_slot_id_fkey;
alter table public.confession_bookings
  add constraint confession_bookings_slot_id_fkey
  foreign key (slot_id) references public.confession_slots (id) on delete set null;
alter table public.confession_bookings
  add constraint confession_bookings_inactive_snapshot check (
    slot_id is not null
    or (inactivated_at is not null and priest_key is not null and starts_at is not null and ends_at is not null)
  );

create index confession_bookings_inactive_idx
  on public.confession_bookings (priest_key, starts_at)
  where slot_id is null;

create function public.confession_slots_keep_bookings()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.confession_bookings b
  set priest_key = old.priest_key,
      starts_at = old.starts_at + make_interval(mins => (b.seat_number - 1) * old.minutes_per_seat),
      ends_at = old.starts_at + make_interval(mins => b.seat_number * old.minutes_per_seat),
      inactivated_at = now()
  where b.slot_id = old.id;
  return old;
end;
$$;

create trigger confession_slots_keep_bookings
before delete on public.confession_slots
for each row execute function public.confession_slots_keep_bookings();

create or replace function public.delete_confession_slot(p_slot uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_priest_key text;
begin
  select priest_key into v_priest_key from public.confession_slots where id = p_slot for update;
  if not found or not public.can_manage_confession(v_priest_key) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  -- Programările existente devin inactive (triggerul `confession_slots_keep_bookings`).
  delete from public.confession_slots where id = p_slot;
end;
$$;

-- Programarea inactivă poate fi ștearsă doar de titular sau de reprezentantul lui.
create or replace function public.cancel_confession_booking(p_booking uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.confession_bookings b
  where b.id = p_booking
    and (
      b.profile_id = (select public.current_profile_id())
      or (public.has_function('spovedanie.programare') and public.can_represent(b.profile_id))
      or exists (
        select 1 from public.confession_slots s
        where s.id = b.slot_id and public.can_manage_confession(s.priest_key)
      )
    );
  if not found then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
end;
$$;

create function public.confession_my_bookings()
returns table (
  booking_id uuid,
  priest_name text,
  starts_at timestamp,
  ends_at timestamp,
  active boolean,
  inactivated_at timestamptz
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
  select b.id, c.display_name,
    coalesce(s.starts_at + make_interval(mins => (b.seat_number - 1) * s.minutes_per_seat), b.starts_at),
    coalesce(s.starts_at + make_interval(mins => b.seat_number * s.minutes_per_seat), b.ends_at),
    s.id is not null,
    b.inactivated_at
  from public.confession_bookings b
  left join public.confession_slots s on s.id = b.slot_id
  left join public.confession_priests c on c.priest_key = coalesce(s.priest_key, b.priest_key)
  where b.profile_id = v_actor
    and (s.id is null or s.ends_at > (now() at time zone 'Europe/Bucharest'))
  order by 3;
end;
$$;

create function public.confession_inactive_bookings(p_priest_key text, p_from date, p_until date)
returns table (
  booking_id uuid,
  starts_at timestamp,
  ends_at timestamp,
  seat_number integer,
  booked_by text,
  inactivated_at timestamptz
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
  if p_from is null or p_until is null or p_until < p_from or p_until - p_from > 31 then
    raise exception 'Interval invalid' using errcode = '22023';
  end if;

  return query
  select b.id, b.starts_at, b.ends_at, b.seat_number, p.display_name, b.inactivated_at
  from public.confession_bookings b
  join public.profiles p on p.id = b.profile_id
  where b.slot_id is null
    and b.priest_key = p_priest_key
    and b.starts_at >= p_from::timestamp
    and b.starts_at < (p_until + 1)::timestamp
  order by b.starts_at, b.seat_number;
end;
$$;

-- Prezența la sesiunea de spovedanie ---------------------------------------------

-- Un rând per loc: starea persoanei de pe loc și, opțional, persoana care a luat locul titularului
-- (alt enoriaș sau un nume extern, criptat). `booking_id` leagă rândul de programarea pentru care a fost consemnat.
create table public.confession_attendance (
  slot_id uuid not null references public.confession_slots (id) on delete cascade,
  seat_number integer not null check (seat_number between 1 and 50),
  booking_id uuid references public.confession_bookings (id) on delete set null,
  status text check (status in ('prezent', 'absent')),
  attendee_profile_id uuid references public.profiles (id) on delete cascade,
  attendee_name text check (attendee_name is null or public.is_sealed_value(attendee_name)),
  marked_by uuid references public.profiles (id) on delete set null,
  marked_at timestamptz not null default now(),
  primary key (slot_id, seat_number),
  check (attendee_profile_id is null or attendee_name is null),
  check (status is not null or attendee_profile_id is not null or attendee_name is not null)
);

create index confession_attendance_booking_idx on public.confession_attendance (booking_id);
create index confession_attendance_attendee_idx on public.confession_attendance (attendee_profile_id);

alter table public.confession_attendance enable row level security;
revoke all on public.confession_attendance from anon, authenticated;

-- Notificările din Spovedanie Live: enoriașul anunță preotul (întârziere, absență, sosire),
-- preotul îl cheamă pe enoriaș (`chemare`). `seen_at` marchează confirmarea destinatarului.
create table public.confession_notices (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.confession_bookings (id) on delete cascade,
  kind text not null check (kind in ('intarziere', 'absenta', 'sosire', 'chemare')),
  delay_minutes integer check (delay_minutes in (5, 10, 15, 30)),
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  seen_at timestamptz,
  check ((kind = 'intarziere') = (delay_minutes is not null))
);

create index confession_notices_booking_idx on public.confession_notices (booking_id, created_at desc);

alter table public.confession_notices enable row level security;
revoke all on public.confession_notices from anon, authenticated;

create function public.confession_session_seats(p_priest_key text, p_day date)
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
    latest_call.created_at, latest_call.seen_at is not null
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

-- Vederea enoriașilor: intervalele zilei, ocupate și bifate, fără identitatea altora; doar locul propriu
-- are starea, notificarea trimisă și chemarea preotului neconfirmată.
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
    coalesce(b.profile_id = v_actor, false),
    case when b.profile_id = v_actor then b.id end,
    case when b.profile_id = v_actor then a.status end,
    coalesce(b.profile_id = v_actor and (a.attendee_profile_id is not null or a.attendee_name is not null), false),
    case when b.profile_id = v_actor then latest_call.created_at end,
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
    and s.starts_at >= p_day::timestamp
    and s.starts_at < (p_day + 1)::timestamp
  order by 6, 5;
end;
$$;

-- Verificările comune pentru consemnarea prezenței; întoarce programarea curentă a locului (sau null).
create function public.confession_attendance_target(p_slot uuid, p_seat integer)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_slot public.confession_slots;
  v_booking uuid;
begin
  select * into v_slot from public.confession_slots where id = p_slot for update;
  if not found or not public.can_manage_confession(v_slot.priest_key) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_seat is null or p_seat not between 1 and v_slot.seat_count
    or v_slot.starts_at::date > (now() at time zone 'Europe/Bucharest')::date then
    raise exception 'Loc invalid' using errcode = '22023';
  end if;

  select b.id into v_booking
  from public.confession_bookings b
  where b.slot_id = p_slot and b.seat_number = p_seat;

  -- Consemnările făcute pentru o programare anulate între timp nu se mai aplică.
  delete from public.confession_attendance a
  where a.slot_id = p_slot and a.seat_number = p_seat and a.booking_id is distinct from v_booking;
  return v_booking;
end;
$$;

create function public.mark_confession_attendance(p_slot uuid, p_seat integer, p_status text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_booking uuid := public.confession_attendance_target(p_slot, p_seat);
  v_has_attendee boolean;
begin
  if p_status is not null and p_status not in ('prezent', 'absent') then
    raise exception 'Stare invalidă' using errcode = '22023';
  end if;

  select a.attendee_profile_id is not null or a.attendee_name is not null into v_has_attendee
  from public.confession_attendance a
  where a.slot_id = p_slot and a.seat_number = p_seat;
  v_has_attendee := coalesce(v_has_attendee, false);

  if v_has_attendee then
    update public.confession_attendance a
    set status = p_status, marked_by = (select public.current_profile_id()), marked_at = now()
    where a.slot_id = p_slot and a.seat_number = p_seat;
    return;
  end if;
  if v_booking is null then
    raise exception 'Locul este liber' using errcode = '22023';
  end if;
  if p_status is null then
    delete from public.confession_attendance a where a.slot_id = p_slot and a.seat_number = p_seat;
    return;
  end if;

  insert into public.confession_attendance (slot_id, seat_number, booking_id, status, marked_by)
  values (p_slot, p_seat, v_booking, p_status, (select public.current_profile_id()))
  on conflict (slot_id, seat_number) do update
  set status = excluded.status, marked_by = excluded.marked_by, marked_at = now();
end;
$$;

-- Înlocuiește persoana de pe loc cu un enoriaș (după ID-ul contului) sau cu un nume extern criptat;
-- fără niciunul, revine la programarea inițială.
create function public.replace_confession_attendee(p_slot uuid, p_seat integer, p_account bigint, p_name text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_booking uuid := public.confession_attendance_target(p_slot, p_seat);
  v_profile uuid;
begin
  if p_account is not null and p_name is not null then
    raise exception 'Alegeți un singur enoriaș' using errcode = '22023';
  end if;
  if p_name is not null and not public.is_sealed_value(p_name) then
    raise exception 'Nume invalid' using errcode = '22023';
  end if;
  if p_account is not null then
    select p.id into v_profile
    from public.profiles p
    where p.account_id = p_account and p.is_active and p.role = 'enorias' and not p.is_developer;
    if not found then
      raise exception 'Enoriaș inexistent' using errcode = '22023';
    end if;
  end if;

  if v_profile is null and p_name is null then
    delete from public.confession_attendance a where a.slot_id = p_slot and a.seat_number = p_seat;
    return;
  end if;

  insert into public.confession_attendance (slot_id, seat_number, booking_id, status, attendee_profile_id, attendee_name, marked_by)
  values (p_slot, p_seat, v_booking, 'prezent', v_profile, p_name, (select public.current_profile_id()))
  on conflict (slot_id, seat_number) do update
  set status = excluded.status,
      attendee_profile_id = excluded.attendee_profile_id,
      attendee_name = excluded.attendee_name,
      marked_by = excluded.marked_by,
      marked_at = now();
end;
$$;

-- Lista enoriașilor pentru înlocuire: doar titularul calendarului, gestionarii globali și developerul.
create function public.confession_attendee_candidates(p_priest_key text)
returns table (profile_id uuid, display_name text, account_id bigint, assigned boolean)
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
  select p.id, p.display_name, p.account_id, p.confession_priest_key is not distinct from p_priest_key
  from public.profiles p
  where p.is_active and p.role = 'enorias' and not p.is_developer
  order by p.account_id;
end;
$$;

-- Enoriașul (sau reprezentantul lui) anunță preotul, doar în ziua sesiunii și până la sfârșitul ei;
-- sosirea se poate confirma cu cel mult o oră înainte de intervalul programat.
create function public.send_confession_notice(p_booking uuid, p_kind text, p_delay integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_booking public.confession_bookings;
  v_slot public.confession_slots;
  v_now timestamp := now() at time zone 'Europe/Bucharest';
  v_seat_start timestamp;
begin
  if v_actor is null or not public.has_function('spovedanie.programare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  select * into v_booking from public.confession_bookings b where b.id = p_booking for update;
  if not found or (v_booking.profile_id <> v_actor and not public.can_represent(v_booking.profile_id)) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('intarziere', 'absenta', 'sosire')
    or (p_kind = 'intarziere') <> (p_delay is not null)
    or (p_delay is not null and p_delay not in (5, 10, 15, 30)) then
    raise exception 'Notificare invalidă' using errcode = '22023';
  end if;

  select * into v_slot from public.confession_slots s where s.id = v_booking.slot_id;
  if not found or v_slot.starts_at::date <> v_now::date or v_now >= v_slot.ends_at then
    raise exception 'Programarea nu este în desfășurare astăzi' using errcode = '22023';
  end if;
  v_seat_start := v_slot.starts_at + make_interval(mins => (v_booking.seat_number - 1) * v_slot.minutes_per_seat);
  if p_kind = 'sosire' and v_now < v_seat_start - interval '1 hour' then
    raise exception 'Sosirea se confirmă cu cel mult o oră înainte' using errcode = '22023';
  end if;
  if (select count(*) from public.confession_notices n where n.booking_id = p_booking and n.kind <> 'chemare') >= 10 then
    raise exception 'Prea multe notificări' using errcode = '54000';
  end if;

  insert into public.confession_notices (booking_id, kind, delay_minutes, created_by)
  values (p_booking, p_kind, p_delay, v_actor);
end;
$$;

-- Preotul îl cheamă pe titularul programării de pe loc (o chemare neconfirmată pe minut).
create function public.call_confession_attendee(p_slot uuid, p_seat integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_booking uuid := public.confession_attendance_target(p_slot, p_seat);
begin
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
  values (v_booking, 'chemare', (select public.current_profile_id()));
end;
$$;

-- Destinatarul confirmă notificările: enoriașul chemările, preotul anunțurile enoriașului.
create function public.mark_confession_notices_seen(p_booking uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_profile uuid;
  v_priest_key text;
  v_allowed boolean := false;
begin
  select b.profile_id, s.priest_key into v_profile, v_priest_key
  from public.confession_bookings b
  left join public.confession_slots s on s.id = b.slot_id
  where b.id = p_booking;
  if not found or v_actor is null then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;

  if v_profile = v_actor or (public.has_function('spovedanie.programare') and public.can_represent(v_profile)) then
    update public.confession_notices n set seen_at = now()
    where n.booking_id = p_booking and n.kind = 'chemare' and n.seen_at is null;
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

-- Exportul datelor personale include programările inactive și prezența ------------

create or replace function public.personal_data_export(p_profile uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.can_exercise_data_rights(p_profile) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'profil', (
      select jsonb_build_object(
        'id_cont', p.account_id,
        'nume_vizual', p.display_name,
        'email', p.email,
        'telefon', p.phone,
        'rol', p.role,
        'administrator', p.is_admin,
        'activ', p.is_active,
        'acces_propriu', p.auth_user_id is not null,
        'duhovnic', c.display_name,
        'creat_la', p.created_at,
        'actualizat_la', p.updated_at
      )
      from public.profiles p
      left join public.confession_priests c on c.priest_key = p.confession_priest_key
      where p.id = p_profile
    ),
    'functii_acordate', (
      select coalesce(jsonb_agg(jsonb_build_object('functie', uf.function_key, 'acordata_la', uf.granted_at)
        order by uf.granted_at), '[]'::jsonb)
      from public.user_functions uf where uf.user_id = p_profile
    ),
    'programari_spovedanie', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'preot', c.display_name,
        'inceput', coalesce(s.starts_at, b.starts_at),
        'sfarsit', coalesce(s.ends_at, b.ends_at),
        'loc', b.seat_number, 'creata_la', b.created_at,
        'activa', s.id is not null, 'sesiune_stearsa_la', b.inactivated_at,
        'prezenta', case
          when a.attendee_profile_id is not null or a.attendee_name is not null then 'loc preluat de altă persoană'
          else a.status
        end,
        'notificari', (
          select coalesce(jsonb_agg(jsonb_build_object(
            'tip', n.kind, 'intarziere_minute', n.delay_minutes, 'trimisa_la', n.created_at, 'vazuta_la', n.seen_at
          ) order by n.created_at), '[]'::jsonb)
          from public.confession_notices n where n.booking_id = b.id
        )
      ) order by coalesce(s.starts_at, b.starts_at)), '[]'::jsonb)
      from public.confession_bookings b
      left join public.confession_slots s on s.id = b.slot_id
      left join public.confession_priests c on c.priest_key = coalesce(s.priest_key, b.priest_key)
      left join public.confession_attendance a on a.booking_id = b.id
      where b.profile_id = p_profile
    ),
    'prezente_spovedanie_in_locul_altcuiva', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'preot', c.display_name, 'inceput', s.starts_at, 'sfarsit', s.ends_at,
        'loc', a.seat_number, 'stare', a.status, 'consemnata_la', a.marked_at
      ) order by s.starts_at), '[]'::jsonb)
      from public.confession_attendance a
      join public.confession_slots s on s.id = a.slot_id
      join public.confession_priests c on c.priest_key = s.priest_key
      where a.attendee_profile_id = p_profile
    ),
    'delegari_spovedanie', (
      select coalesce(jsonb_agg(jsonb_build_object('preot', c.display_name, 'acordata_la', d.granted_at)), '[]'::jsonb)
      from public.confession_delegates d
      join public.confession_priests c on c.priest_key = d.priest_key
      where d.profile_id = p_profile
    ),
    'grupuri', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'tip', g.kind, 'nume', g.name, 'stare', g.status, 'administrator_grup', g.owner_id = p_profile,
        'creat_de_grup', m.created_by_group, 'adaugat_la', m.added_at,
        'acord_la', m.consented_at, 'aprobat_la', m.approved_at
      ) order by m.added_at), '[]'::jsonb)
      from public.group_members m
      join public.groups g on g.id = m.group_id
      where m.profile_id = p_profile
    ),
    'abonamente', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'serviciu', svc.name, 'stare', sub.status, 'exemplare', sub.copies, 'livrare', sub.delivery,
        'adresa_livrare', sub.delivery_address, 'inceput', sub.starts_on, 'sfarsit', sub.ends_on,
        'cerut_la', sub.requested_at,
        'plati', (
          select coalesce(jsonb_agg(jsonb_build_object(
            'perioade', pay.periods, 'suma_bani', pay.amount_cents, 'metoda', pay.method, 'platita_la', pay.paid_on,
            'acopera_de_la', pay.covers_from, 'acopera_pana_la', pay.covers_to, 'anulata_la', pay.cancelled_at
          ) order by pay.covers_from), '[]'::jsonb)
          from public.subscription_payments pay where pay.subscription_id = sub.id
        )
      ) order by sub.requested_at), '[]'::jsonb)
      from public.subscriptions sub
      join public.subscription_services svc on svc.id = sub.service_id
      where sub.profile_id = p_profile
    ),
    'cerere_stergere', (select r.requested_at from public.account_deletion_requests r where r.profile_id = p_profile),
    'exportat_la', now()
  );
end;
$$;

-- Privilegii ------------------------------------------------------------------

revoke execute on function
  public.confession_slots_keep_bookings(),
  public.confession_my_bookings(),
  public.confession_inactive_bookings(text, date, date),
  public.confession_session_seats(text, date),
  public.confession_live_seats(text, date),
  public.confession_attendance_target(uuid, integer),
  public.mark_confession_attendance(uuid, integer, text),
  public.replace_confession_attendee(uuid, integer, bigint, text),
  public.confession_attendee_candidates(text),
  public.send_confession_notice(uuid, text, integer),
  public.call_confession_attendee(uuid, integer),
  public.mark_confession_notices_seen(uuid)
from public, anon, authenticated;

grant execute on function
  public.confession_my_bookings(),
  public.confession_inactive_bookings(text, date, date),
  public.confession_session_seats(text, date),
  public.confession_live_seats(text, date),
  public.mark_confession_attendance(uuid, integer, text),
  public.replace_confession_attendee(uuid, integer, bigint, text),
  public.confession_attendee_candidates(text),
  public.send_confession_notice(uuid, text, integer),
  public.call_confession_attendee(uuid, integer),
  public.mark_confession_notices_seen(uuid)
to authenticated;
