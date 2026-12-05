-- Editarea programului de spovedanie în sesiuni confirmate explicit. Modificările gestionarului (sesiuni, locuri,
-- anulări, înlocuiri) se aplică imediat, ca ocuparea locurilor să fie actualizată live, dar enoriașii sunt
-- notificați doar la confirmare, o singură dată per persoană; sesiunile noi devin vizibile (publicate) la confirmare.
-- Condițiile de eligibilitate: intervalul minim dintre programări poate fi dezactivat per preot.

-- Structură -------------------------------------------------------------------

alter table public.confession_priests
  add column minimum_interval_enabled boolean not null default true;

-- `published_at` null = sesiune creată în editarea curentă, invizibilă enoriașilor; `announced_at` null = sesiune
-- publicată despre care enoriașii asignați nu au primit încă notificarea de locuri noi.
alter table public.confession_slots
  add column published_at timestamptz,
  add column announced_at timestamptz;
update public.confession_slots set published_at = created_at, announced_at = created_at;
alter table public.confession_slots
  alter column published_at set default now(),
  alter column announced_at set default now();

create index confession_slots_unpublished_idx on public.confession_slots (priest_key) where published_at is null;

-- Programarea pusă de gestionar pe un loc (înlocuire); ignoră intervalul minim, nu și duhovnicul asignat.
alter table public.confession_bookings
  add column assigned_by uuid references public.profiles (id) on delete set null;

-- O singură editare deschisă per calendar, comună titularului, delegaților și gestionarilor globali.
create table public.confession_edit_sessions (
  priest_key text primary key references public.confession_priests (priest_key) on delete cascade,
  started_by uuid references public.profiles (id) on delete set null,
  started_at timestamptz not null default now()
);

-- Jurnalul editării deschise, din care se calculează la confirmare notificarea netă a fiecărui enoriaș.
create table public.confession_edit_changes (
  id bigint generated always as identity primary key,
  priest_key text not null references public.confession_priests (priest_key) on delete cascade,
  booking_id uuid not null,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null check (kind in ('anulare', 'programare', 'mutare')),
  old_starts_at timestamp,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);

create index confession_edit_changes_priest_idx on public.confession_edit_changes (priest_key, booking_id);

-- Coada notificărilor prin e-mail, golită în loturi de gestionar (`claim_confession_notifications`).
create table public.confession_notifications (
  id bigint generated always as identity primary key,
  priest_key text not null references public.confession_priests (priest_key) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null check (kind in ('modificare', 'locuri_noi')),
  cancelled boolean not null default false,
  added boolean not null default false,
  moved boolean not null default false,
  created_at timestamptz not null default now(),
  constraint confession_notifications_once unique (priest_key, profile_id, kind)
);

alter table public.confession_edit_sessions enable row level security;
alter table public.confession_edit_changes enable row level security;
alter table public.confession_notifications enable row level security;
revoke all on public.confession_edit_sessions, public.confession_edit_changes, public.confession_notifications
from anon, authenticated;

-- Editarea ----------------------------------------------------------------------

create function public.confession_require_edit(p_priest_key text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.can_manage_confession(p_priest_key) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if not exists (select 1 from public.confession_edit_sessions e where e.priest_key = p_priest_key) then
    raise exception 'Porniți editarea programului' using errcode = '55000';
  end if;
end;
$$;

create function public.start_confession_edit(p_priest_key text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.can_manage_confession(p_priest_key) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  insert into public.confession_edit_sessions (priest_key, started_by)
  values (p_priest_key, (select public.current_profile_id()))
  on conflict do nothing;
end;
$$;

create function public.confession_edit_state(p_priest_key text)
returns table (
  is_editing boolean,
  edit_started_at timestamptz,
  edit_started_by text,
  unpublished_sessions integer,
  changed_profiles integer,
  unannounced_sessions integer,
  queued_notifications integer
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
  return query
  select e.priest_key is not null, e.started_at, starter.display_name,
    (select count(*)::integer from public.confession_slots s
      where s.priest_key = p_priest_key and s.published_at is null),
    (select count(distinct c.profile_id)::integer from public.confession_edit_changes c
      where c.priest_key = p_priest_key),
    (select count(*)::integer from public.confession_slots s
      where s.priest_key = p_priest_key and s.published_at is not null and s.announced_at is null
        and s.starts_at > (now() at time zone 'Europe/Bucharest')),
    (select count(*)::integer from public.confession_notifications n where n.priest_key = p_priest_key)
  from (select 1) as one
  left join public.confession_edit_sessions e on e.priest_key = p_priest_key
  left join public.profiles starter on starter.id = e.started_by;
end;
$$;

-- Anularea de către gestionar: programarea deja cunoscută de enoriaș devine inactivă (o vede ca anulată);
-- cea pusă în editarea curentă sau dintr-o sesiune nepublicată se șterge. Locul se eliberează imediat.
create function public.confession_manager_drop_booking(p_booking uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_booking public.confession_bookings;
  v_slot public.confession_slots;
  v_seat_start timestamp;
begin
  select * into v_booking from public.confession_bookings b where b.id = p_booking for update;
  select * into v_slot from public.confession_slots s where s.id = v_booking.slot_id;
  if v_booking.id is null or v_slot.id is null then
    raise exception 'Programare invalidă' using errcode = '22023';
  end if;
  v_seat_start := v_slot.starts_at + make_interval(mins => (v_booking.seat_number - 1) * v_slot.minutes_per_seat);

  if v_slot.published_at is null or exists (
    select 1 from public.confession_edit_changes c where c.booking_id = p_booking and c.kind = 'programare'
  ) then
    delete from public.confession_bookings b where b.id = p_booking;
  else
    update public.confession_bookings b
    set slot_id = null,
        priest_key = v_slot.priest_key,
        starts_at = v_seat_start,
        ends_at = v_seat_start + make_interval(mins => v_slot.minutes_per_seat),
        inactivated_at = now()
    where b.id = p_booking;
  end if;

  insert into public.confession_edit_changes (priest_key, booking_id, profile_id, kind, old_starts_at, created_by)
  values (v_slot.priest_key, p_booking, v_booking.profile_id, 'anulare', v_seat_start, (select public.current_profile_id()));
end;
$$;

create function public.manager_cancel_confession_booking(p_booking uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_slot public.confession_slots;
begin
  select s.* into v_slot
  from public.confession_bookings b
  join public.confession_slots s on s.id = b.slot_id
  where b.id = p_booking
  for update of s;
  if not found or not public.can_manage_confession(v_slot.priest_key) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  perform public.confession_require_edit(v_slot.priest_key);
  if v_slot.starts_at <= (now() at time zone 'Europe/Bucharest') then
    raise exception 'Sesiunea a început deja' using errcode = '22023';
  end if;
  perform public.confession_manager_drop_booking(p_booking);
end;
$$;

-- Pune un enoriaș (după ID-ul contului) pe un loc; titularul anterior al locului este anulat.
create function public.assign_confession_seat(p_slot uuid, p_seat integer, p_account bigint)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_slot public.confession_slots;
  v_profile uuid;
  v_current public.confession_bookings;
  v_booking uuid;
begin
  select * into v_slot from public.confession_slots s where s.id = p_slot for update;
  if not found or not public.can_manage_confession(v_slot.priest_key) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  perform public.confession_require_edit(v_slot.priest_key);
  if v_slot.starts_at <= (now() at time zone 'Europe/Bucharest')
    or p_seat is null or p_seat not between 1 and v_slot.seat_count then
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
  if v_current.id is not null then
    perform public.confession_manager_drop_booking(v_current.id);
  end if;

  -- Triggerul `confession_bookings_schedule_days` verifică duhovnicul asignat (fără interval minim pentru gestionar).
  insert into public.confession_bookings (slot_id, profile_id, seat_number, assigned_by)
  values (p_slot, v_profile, p_seat, v_actor)
  returning id into v_booking;
  insert into public.confession_edit_changes (priest_key, booking_id, profile_id, kind, created_by)
  values (v_slot.priest_key, v_booking, v_profile, 'programare', v_actor);
  return v_booking;
end;
$$;

-- Confirmarea: publică sesiunile noi și pune în coadă o singură notificare per enoriaș afectat, după efectul net
-- (o programare pusă și anulată în aceeași editare nu produce notificare).
create function public.confirm_confession_edit(p_priest_key text)
returns table (published_sessions integer, notified_profiles integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_published integer;
  v_notified integer;
begin
  perform public.confession_require_edit(p_priest_key);
  perform 1 from public.confession_edit_sessions e where e.priest_key = p_priest_key for update;

  with per_booking as (
    select c.booking_id, c.profile_id,
      bool_or(c.kind = 'programare') as created,
      bool_or(c.kind = 'anulare') as dropped,
      (array_agg(c.old_starts_at order by c.id) filter (where c.kind = 'mutare'))[1] as first_start
    from public.confession_edit_changes c
    where c.priest_key = p_priest_key
    group by c.booking_id, c.profile_id
  ), net as (
    select pb.profile_id,
      not pb.created and pb.dropped as was_cancelled,
      pb.created and not pb.dropped and b.slot_id is not null as was_added,
      not pb.created and not pb.dropped and b.slot_id is not null and pb.first_start is not null
        and pb.first_start <> s.starts_at + make_interval(mins => (b.seat_number - 1) * s.minutes_per_seat) as was_moved
    from per_booking pb
    left join public.confession_bookings b on b.id = pb.booking_id
    left join public.confession_slots s on s.id = b.slot_id
  ), per_profile as (
    select net.profile_id,
      bool_or(coalesce(net.was_cancelled, false)) as any_cancelled,
      bool_or(coalesce(net.was_added, false)) as any_added,
      bool_or(coalesce(net.was_moved, false)) as any_moved
    from net
    group by net.profile_id
  )
  insert into public.confession_notifications as n (priest_key, profile_id, kind, cancelled, added, moved)
  select p_priest_key, pp.profile_id, 'modificare', pp.any_cancelled, pp.any_added, pp.any_moved
  from per_profile pp
  where pp.any_cancelled or pp.any_added or pp.any_moved
  on conflict on constraint confession_notifications_once do update
  set cancelled = n.cancelled or excluded.cancelled,
      added = n.added or excluded.added,
      moved = n.moved or excluded.moved;
  get diagnostics v_notified = row_count;

  update public.confession_slots s set published_at = now()
  where s.priest_key = p_priest_key and s.published_at is null;
  get diagnostics v_published = row_count;

  delete from public.confession_edit_changes c where c.priest_key = p_priest_key;
  delete from public.confession_edit_sessions e where e.priest_key = p_priest_key;
  return query select v_published, v_notified;
end;
$$;

-- Notificarea de locuri noi pentru enoriașii asignați preotului (cu acces propriu și e-mail).
create function public.start_confession_places_announcement(p_priest_key text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_recipients integer;
begin
  if not public.can_manage_confession(p_priest_key) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  update public.confession_slots s set announced_at = now()
  where s.priest_key = p_priest_key and s.published_at is not null and s.announced_at is null
    and s.starts_at > (now() at time zone 'Europe/Bucharest');
  if not found then
    raise exception 'Nu există locuri noi de anunțat' using errcode = '22023';
  end if;

  insert into public.confession_notifications (priest_key, profile_id, kind)
  select p_priest_key, p.id, 'locuri_noi'
  from public.profiles p
  where p.confession_priest_key = p_priest_key and p.is_active and p.role = 'enorias'
    and p.auth_user_id is not null and p.email is not null
    and public.profile_has_function(p.id, 'spovedanie.programare')
  on conflict on constraint confession_notifications_once do nothing;
  get diagnostics v_recipients = row_count;
  return v_recipients;
end;
$$;

-- Preia (și scoate din coadă) un lot de notificări; adresa criptată se deschide doar pe server, pentru trimitere.
create function public.claim_confession_notifications(p_priest_key text, p_limit integer)
returns table (
  notification_kind text,
  was_cancelled boolean,
  was_added boolean,
  was_moved boolean,
  recipient_email text
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.can_manage_confession(p_priest_key) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_limit is null or p_limit not between 1 and 50 then
    raise exception 'Lot invalid' using errcode = '22023';
  end if;
  return query
  with picked as (
    select n.id from public.confession_notifications n
    where n.priest_key = p_priest_key
    order by n.id
    limit p_limit
    for update skip locked
  ), claimed as (
    delete from public.confession_notifications n
    using picked
    where n.id = picked.id
    returning n.kind, n.cancelled, n.added, n.moved, n.profile_id
  )
  select c.kind, c.cancelled, c.added, c.moved,
    case when p.is_active and p.auth_user_id is not null then p.email end
  from claimed c
  left join public.profiles p on p.id = c.profile_id;
end;
$$;

-- Sesiuni (create, setări, ștergere) – doar în editare ---------------------------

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
  perform public.confession_require_edit(p_priest_key);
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
  if exists (
    select 1 from public.confession_slots s
    where s.priest_key = p_priest_key and s.starts_at < p_ends_at and s.ends_at > p_starts_at
  ) or exists (
    select 1 from public.confession_blocks b
    where b.priest_key = p_priest_key and b.starts_at < p_ends_at and b.ends_at > p_starts_at
  ) then
    raise exception 'Intervalul se suprapune cu un interval existent' using errcode = '23P01';
  end if;

  insert into public.confession_slots (priest_key, starts_at, ends_at, seat_count, minutes_per_seat, created_by, published_at, announced_at)
  values (p_priest_key, p_starts_at, p_ends_at, p_seat_count, p_minutes_per_seat, v_actor, null, null)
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
  perform public.confession_require_edit(p_priest_key);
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
    insert into public.confession_slots (priest_key, starts_at, ends_at, seat_count, minutes_per_seat, created_by, published_at, announced_at)
    values (p_priest_key, v_starts_at, v_ends_at, p_seat_count, v_minutes_per_seat, v_actor, null, null);
    v_created := v_created + 1;
  end loop;
  if v_created = 0 then
    raise exception 'Nu există zile selectate în intervalul ales' using errcode = '22023';
  end if;
  return v_created;
end;
$$;

-- Schimbarea minutelor per loc mută ora programărilor existente: se consemnează pentru notificare.
create or replace function public.update_confession_slot_settings(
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
  perform public.confession_require_edit(v_slot.priest_key);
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

  if p_minutes_per_seat <> v_slot.minutes_per_seat then
    insert into public.confession_edit_changes (priest_key, booking_id, profile_id, kind, old_starts_at, created_by)
    select v_slot.priest_key, b.id, b.profile_id, 'mutare',
      v_slot.starts_at + make_interval(mins => (b.seat_number - 1) * v_slot.minutes_per_seat),
      (select public.current_profile_id())
    from public.confession_bookings b
    where b.slot_id = p_slot and b.seat_number > 1;
  end if;

  update public.confession_slots
  set seat_count = p_seat_count,
      minutes_per_seat = p_minutes_per_seat
  where id = p_slot;
end;
$$;

create or replace function public.delete_confession_slot(p_slot uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_priest_key text;
  v_booking uuid;
begin
  select priest_key into v_priest_key from public.confession_slots where id = p_slot for update;
  if not found or not public.can_manage_confession(v_priest_key) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  perform public.confession_require_edit(v_priest_key);
  -- Programările cunoscute de enoriași devin inactive; cele din editarea curentă dispar.
  for v_booking in select b.id from public.confession_bookings b where b.slot_id = p_slot loop
    perform public.confession_manager_drop_booking(v_booking);
  end loop;
  delete from public.confession_slots where id = p_slot;
end;
$$;

-- Enoriașul (sau reprezentantul lui) își anulează programarea; gestionarul anulează doar din editare.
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
    );
  if not found then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
end;
$$;

-- Reguli la rezervare: sesiuni publicate, duhovnicul asignat și intervalul minim (dacă este activ) --------

create or replace function public.confession_bookings_check_schedule_days()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role public.user_role;
  v_assigned_priest_key text;
  v_target_priest_key text;
  v_target_day date;
  v_published boolean;
  v_minimum_days integer;
  v_conflicting_day date;
begin
  select starts_at::date, priest_key, published_at is not null
  into v_target_day, v_target_priest_key, v_published
  from public.confession_slots
  where id = new.slot_id;

  if new.assigned_by is not null and not public.can_manage_confession(v_target_priest_key) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if not v_published and new.assigned_by is null then
    raise exception 'Interval indisponibil' using errcode = '22023';
  end if;

  select role, confession_priest_key into v_role, v_assigned_priest_key
  from public.profiles
  where id = new.profile_id and is_active
  for update;

  if not found then
    raise exception 'Profil inactiv sau inexistent' using errcode = '42501';
  end if;
  if v_role <> 'enorias' then
    return new;
  end if;

  if v_assigned_priest_key is not null and v_assigned_priest_key <> v_target_priest_key then
    raise exception 'Programarea trebuie făcută la duhovnicul ales în profil.' using errcode = '23514';
  end if;

  if v_assigned_priest_key is null then
    update public.profiles
    set confession_priest_key = v_target_priest_key
    where id = new.profile_id;
  end if;

  if new.assigned_by is not null then
    return new;
  end if;

  select case when minimum_interval_enabled then minimum_booking_interval_days end into v_minimum_days
  from public.confession_priests
  where priest_key = v_target_priest_key;
  if v_minimum_days is null then
    return new;
  end if;

  select existing_slot.starts_at::date into v_conflicting_day
  from public.confession_bookings existing_booking
  join public.confession_slots existing_slot on existing_slot.id = existing_booking.slot_id
  where existing_booking.profile_id = new.profile_id
    and existing_slot.priest_key = v_target_priest_key
    and existing_slot.starts_at::date between v_target_day - (v_minimum_days - 1) and v_target_day + (v_minimum_days - 1)
  limit 1;

  if found then
    raise exception 'Între programările la acest preot trebuie să fie cel puțin % zile calendaristice.', v_minimum_days
      using errcode = '23514';
  end if;
  return new;
end;
$$;

create or replace function public.confession_restricted_booking_days(p_from date, p_until date)
returns table (blocked_day date)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_role public.user_role;
  v_priest_key text;
  v_minimum_days integer;
begin
  if v_actor is null or not public.has_function('spovedanie.programare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_from is null or p_until is null or p_until < p_from or p_until - p_from > 30 then
    raise exception 'Interval invalid' using errcode = '22023';
  end if;

  select role, confession_priest_key into v_role, v_priest_key
  from public.profiles where id = v_actor and is_active;
  if not found or v_role <> 'enorias' or v_priest_key is null then
    return;
  end if;

  select case when c.minimum_interval_enabled then c.minimum_booking_interval_days end into v_minimum_days
  from public.confession_priests c where c.priest_key = v_priest_key;
  if v_minimum_days is null then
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
      and slot.priest_key = v_priest_key
      and slot.starts_at::date between days.day::date - (v_minimum_days - 1) and days.day::date + (v_minimum_days - 1)
  )
  order by days.day;
end;
$$;

-- `minimum_booking_interval_days` este null când intervalul minim este dezactivat.
create or replace function public.confession_my_assignment()
returns table (
  assigned_priest_key text,
  assigned_priest_name text,
  minimum_booking_interval_days integer,
  upcoming_other_bookings bigint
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
  select profile.confession_priest_key, priest.display_name,
    case when coalesce(priest.minimum_interval_enabled, true) then coalesce(priest.minimum_booking_interval_days, 5) end,
    (
      select count(*)
      from public.confession_bookings booking
      join public.confession_slots slot on slot.id = booking.slot_id
      where booking.profile_id = profile.id
        and slot.starts_at > (now() at time zone 'Europe/Bucharest')
        and (profile.confession_priest_key is null or slot.priest_key <> profile.confession_priest_key)
    )
  from public.profiles profile
  left join public.confession_priests priest on priest.priest_key = profile.confession_priest_key
  where profile.id = v_actor and profile.is_active and profile.role = 'enorias';
end;
$$;

create or replace function public.confession_assignment_for(p_profile uuid)
returns table (
  assigned_priest_key text,
  assigned_priest_name text,
  minimum_booking_interval_days integer,
  upcoming_other_bookings bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_subject public.profiles := public.confession_subject(p_profile);
begin
  return query
  select v_subject.confession_priest_key, priest.display_name,
    case when coalesce(priest.minimum_interval_enabled, true) then coalesce(priest.minimum_booking_interval_days, 5) end,
    (
      select count(*)
      from public.confession_bookings booking
      join public.confession_slots slot on slot.id = booking.slot_id
      where booking.profile_id = v_subject.id
        and slot.starts_at > (now() at time zone 'Europe/Bucharest')
        and (v_subject.confession_priest_key is null or slot.priest_key <> v_subject.confession_priest_key)
    )
  from (select 1) as one
  left join public.confession_priests priest on priest.priest_key = v_subject.confession_priest_key;
end;
$$;

create function public.confession_priest_eligibility(p_priest_key text)
returns table (minimum_days integer, minimum_enabled boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
begin
  if v_actor is null or not exists (
    select 1 from public.profiles
    where id = v_actor and is_active and (is_developer or id = public.confession_owner(p_priest_key))
  ) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query
  select c.minimum_booking_interval_days, c.minimum_interval_enabled
  from public.confession_priests c
  where c.priest_key = p_priest_key;
end;
$$;

create function public.update_confession_priest_eligibility(p_priest_key text, p_enabled boolean, p_minimum_days integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
begin
  if v_actor is null or not exists (
    select 1 from public.profiles
    where id = v_actor and is_active and (is_developer or id = public.confession_owner(p_priest_key))
  ) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_enabled is null or p_minimum_days is null or p_minimum_days not between 1 and 365 then
    raise exception 'Condiții invalide' using errcode = '22023';
  end if;
  update public.confession_priests
  set minimum_interval_enabled = p_enabled,
      minimum_booking_interval_days = p_minimum_days
  where priest_key = p_priest_key;
  if not found then
    raise exception 'Preot invalid' using errcode = '22023';
  end if;
end;
$$;

-- Vederile enoriașilor ignoră sesiunile nepublicate ----------------------------------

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
  published boolean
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
    case when v_manage then p.display_name else null end,
    s.published_at is not null
  from public.confession_slots s
  cross join lateral generate_series(1, s.seat_count) as seats(seat_number)
  left join public.confession_bookings b on b.slot_id = s.id and b.seat_number = seats.seat_number
  left join public.profiles p on p.id = b.profile_id
  where s.priest_key = p_priest_key
    and s.starts_at < (p_until + 1)::timestamp
    and s.ends_at > p_from::timestamp
    and s.ends_at > (now() at time zone 'Europe/Bucharest')
    and (v_manage or s.published_at is not null)
  union all
  select 'block'::text, b.id, b.starts_at, b.ends_at, b.label, null::integer, null::integer,
    null::integer, null::boolean, null::uuid, null::text, true
  from public.confession_blocks b
  where b.priest_key = p_priest_key
    and b.starts_at < (p_until + 1)::timestamp
    and b.ends_at > p_from::timestamp
    and b.ends_at > (now() at time zone 'Europe/Bucharest')
  order by 3, 1, 8;
end;
$$;

-- Zilele cu sesiuni, pentru calendarul lunar al gestionarului (cel mult ~4 luni).
create function public.confession_session_days(p_priest_key text, p_from date, p_until date)
returns table (session_day date, sessions integer, booked integer, unpublished integer)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.can_manage_confession(p_priest_key) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_from is null or p_until is null or p_until < p_from or p_until - p_from > 125 then
    raise exception 'Interval invalid' using errcode = '22023';
  end if;
  return query
  select s.starts_at::date, count(*)::integer, coalesce(sum(taken.n), 0)::integer,
    (count(*) filter (where s.published_at is null))::integer
  from public.confession_slots s
  cross join lateral (
    select count(*) as n from public.confession_bookings b where b.slot_id = s.id
  ) taken
  where s.priest_key = p_priest_key
    and s.starts_at >= p_from::timestamp
    and s.starts_at < (p_until + 1)::timestamp
  group by s.starts_at::date
  order by 1;
end;
$$;

-- Enoriașii care pot fi puși pe un loc: asignați acestui preot sau fără duhovnic ales.
create function public.confession_booking_candidates(p_priest_key text)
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
  select p.id, p.display_name, p.account_id, p.confession_priest_key is not null
  from public.profiles p
  where p.is_active and p.role = 'enorias' and not p.is_developer
    and (p.confession_priest_key is null or p.confession_priest_key = p_priest_key)
    and public.profile_has_function(p.id, 'spovedanie.programare')
  order by p.account_id;
end;
$$;

create or replace function public.confession_my_bookings()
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
    and (s.id is null or (s.published_at is not null and s.ends_at > (now() at time zone 'Europe/Bucharest')))
  order by 3;
end;
$$;

create or replace function public.confession_sessions_for(p_profile uuid, p_from date, p_until date)
returns table (
  slot_id uuid,
  starts_at timestamp,
  ends_at timestamp,
  seat_count integer,
  minutes_per_seat integer,
  free_seats integer,
  blocked boolean,
  restricted boolean,
  member_booking_id uuid,
  member_seat_number integer
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_subject public.profiles := public.confession_subject(p_profile);
  v_minimum_days integer;
begin
  if p_from is null or p_until is null or p_until < p_from or p_until - p_from > 31 then
    raise exception 'Interval invalid' using errcode = '22023';
  end if;
  if v_subject.confession_priest_key is null then
    return;
  end if;
  select case when c.minimum_interval_enabled then c.minimum_booking_interval_days end into v_minimum_days
  from public.confession_priests c where c.priest_key = v_subject.confession_priest_key;

  return query
  select s.id, s.starts_at, s.ends_at, s.seat_count, s.minutes_per_seat,
    s.seat_count - (select count(*)::integer from public.confession_bookings b where b.slot_id = s.id),
    exists (
      select 1 from public.confession_blocks block
      where block.priest_key = s.priest_key and block.starts_at < s.ends_at and block.ends_at > s.starts_at
    ),
    v_minimum_days is not null and exists (
      select 1
      from public.confession_bookings booking
      join public.confession_slots other on other.id = booking.slot_id
      where booking.profile_id = v_subject.id
        and other.priest_key = s.priest_key
        and other.id <> s.id
        and other.starts_at::date between s.starts_at::date - (v_minimum_days - 1) and s.starts_at::date + (v_minimum_days - 1)
    ),
    mine.id, mine.seat_number
  from public.confession_slots s
  left join public.confession_bookings mine on mine.slot_id = s.id and mine.profile_id = v_subject.id
  where s.priest_key = v_subject.confession_priest_key
    and s.published_at is not null
    and s.starts_at < (p_until + 1)::timestamp
    and s.ends_at > p_from::timestamp
    and s.starts_at > (now() at time zone 'Europe/Bucharest')
  order by s.starts_at;
end;
$$;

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
    and s.published_at is not null
    and s.starts_at >= p_day::timestamp
    and s.starts_at < (p_day + 1)::timestamp
  order by 6, 5;
end;
$$;

-- Privilegii ------------------------------------------------------------------

revoke execute on function
  public.confession_require_edit(text),
  public.start_confession_edit(text),
  public.confession_edit_state(text),
  public.confession_manager_drop_booking(uuid),
  public.manager_cancel_confession_booking(uuid),
  public.assign_confession_seat(uuid, integer, bigint),
  public.confirm_confession_edit(text),
  public.start_confession_places_announcement(text),
  public.claim_confession_notifications(text, integer),
  public.confession_priest_eligibility(text),
  public.update_confession_priest_eligibility(text, boolean, integer),
  public.confession_calendar(text, date, date),
  public.confession_session_days(text, date, date),
  public.confession_booking_candidates(text)
from public, anon, authenticated;

grant execute on function
  public.start_confession_edit(text),
  public.confession_edit_state(text),
  public.manager_cancel_confession_booking(uuid),
  public.assign_confession_seat(uuid, integer, bigint),
  public.confirm_confession_edit(text),
  public.start_confession_places_announcement(text),
  public.claim_confession_notifications(text, integer),
  public.confession_priest_eligibility(text),
  public.update_confession_priest_eligibility(text, boolean, integer),
  public.confession_calendar(text, date, date),
  public.confession_session_days(text, date, date),
  public.confession_booking_candidates(text)
to authenticated;
