-- Programarea în numele membrilor (familie/grup social) direct din programul duhovnicului, schimbarea titularului
-- unui loc și acțiunile imediate ale gestionarului din pagina de programări (cu notificare imediată, în afara editării).

-- Calendarul arată programarea (ID, nume, titular) celui care o poate gestiona: titularul, reprezentantul lui
-- sau gestionarul programului; ceilalți văd doar locul ocupat.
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
  holder_profile_id uuid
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
    case when visible.ok then b.id end,
    case when visible.ok then p.display_name end,
    s.published_at is not null,
    case when visible.ok then b.profile_id end
  from public.confession_slots s
  cross join lateral generate_series(1, s.seat_count) as seats(seat_number)
  left join public.confession_bookings b on b.slot_id = s.id and b.seat_number = seats.seat_number
  left join public.profiles p on p.id = b.profile_id
  cross join lateral (
    select b.id is not null and (v_manage or b.profile_id = v_actor or public.can_represent(b.profile_id)) as ok
  ) visible
  where s.priest_key = p_priest_key
    and s.starts_at < (p_until + 1)::timestamp
    and s.ends_at > p_from::timestamp
    and s.ends_at > (now() at time zone 'Europe/Bucharest')
    and (v_manage or s.published_at is not null)
  union all
  select 'block'::text, b.id, b.starts_at, b.ends_at, b.label, null::integer, null::integer,
    null::integer, null::boolean, null::uuid, null::text, true, null::uuid
  from public.confession_blocks b
  where b.priest_key = p_priest_key
    and b.starts_at < (p_until + 1)::timestamp
    and b.ends_at > p_from::timestamp
    and b.ends_at > (now() at time zone 'Europe/Bucharest')
  order by 3, 1, 8;
end;
$$;

-- Membrii pe care utilizatorul îi poate programa la acest preot (fără duhovnic ales sau cu acesta).
create function public.confession_bookable_members(p_priest_key text)
returns table (profile_id uuid, display_name text)
language sql
stable
security definer
set search_path = ''
as $$
  select member.id, member.display_name
  from (
    select distinct on (p.id) p.id, p.display_name, p.account_id
    from public.groups g
    join public.group_members m on m.group_id = g.id
    join public.profiles p on p.id = m.profile_id
    where g.owner_id = (select public.current_profile_id())
      and public.has_function('spovedanie.programare')
      and public.profile_represents(g.owner_id, p.id)
      and public.profile_has_function(p.id, 'spovedanie.programare')
      and (p.confession_priest_key is null or p.confession_priest_key = p_priest_key)
    order by p.id
  ) member
  order by member.account_id;
$$;

create function public.book_confession_seat_for(p_profile uuid, p_slot uuid, p_seat integer)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_subject public.profiles := public.confession_subject(p_profile);
  v_slot public.confession_slots;
  v_booking uuid;
begin
  select * into v_slot from public.confession_slots where id = p_slot for update;
  if not found or v_slot.starts_at <= (now() at time zone 'Europe/Bucharest')
    or p_seat is null or p_seat not between 1 and v_slot.seat_count then
    raise exception 'Loc invalid sau indisponibil' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.confession_blocks block
    where block.priest_key = v_slot.priest_key and block.starts_at < v_slot.ends_at and block.ends_at > v_slot.starts_at
  ) then
    raise exception 'Interval indisponibil' using errcode = '23P01';
  end if;
  if exists (select 1 from public.confession_bookings b where b.slot_id = p_slot and b.profile_id = v_subject.id) then
    raise exception 'Membrul are deja o programare în acest interval' using errcode = '23505';
  end if;

  -- Triggerul `confession_bookings_schedule_days` aplică duhovnicul asignat și intervalul minim al membrului.
  insert into public.confession_bookings (slot_id, profile_id, seat_number)
  values (p_slot, v_subject.id, p_seat)
  returning id into v_booking;
  return v_booking;
end;
$$;

-- Titularul (sau reprezentantul lui) mută locul pe sine (`p_profile` null) sau pe un membru reprezentat.
create function public.change_confession_booking_holder(p_booking uuid, p_profile uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_booking public.confession_bookings;
  v_slot public.confession_slots;
  v_target uuid;
  v_new uuid;
begin
  if v_actor is null or not public.has_function('spovedanie.programare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  select * into v_booking from public.confession_bookings b where b.id = p_booking for update;
  if not found or (v_booking.profile_id <> v_actor and not public.can_represent(v_booking.profile_id)) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  select * into v_slot from public.confession_slots s where s.id = v_booking.slot_id for update;
  if not found or v_slot.starts_at <= (now() at time zone 'Europe/Bucharest') then
    raise exception 'Programarea nu mai poate fi modificată' using errcode = '22023';
  end if;

  v_target := case when p_profile is null or p_profile = v_actor then v_actor else (public.confession_subject(p_profile)).id end;
  if v_target = v_booking.profile_id then
    return v_booking.id;
  end if;
  if exists (select 1 from public.confession_bookings b where b.slot_id = v_slot.id and b.profile_id = v_target) then
    raise exception 'Persoana are deja o programare în acest interval' using errcode = '23505';
  end if;

  delete from public.confession_bookings b where b.id = p_booking;
  insert into public.confession_bookings (slot_id, profile_id, seat_number)
  values (v_slot.id, v_target, v_booking.seat_number)
  returning id into v_new;
  return v_new;
end;
$$;

-- Lista pentru programarea de către gestionar include numele întreg (criptat), pentru alegerea sigură a persoanei.
drop function public.confession_booking_candidates(text);

create function public.confession_booking_candidates(p_priest_key text)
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
  select p.id, p.display_name, p.last_name, p.first_name, p.account_id, p.confession_priest_key is not null
  from public.profiles p
  where p.is_active and p.role = 'enorias' and not p.is_developer
    and (p.confession_priest_key is null or p.confession_priest_key = p_priest_key)
    and public.profile_has_function(p.id, 'spovedanie.programare')
  order by p.account_id;
end;
$$;

-- Acțiunile gestionarului din pagina de programări: dacă nu există o editare deschisă, modificarea se confirmă
-- imediat (notificarea intră în coadă); altfel se adaugă editării în curs. Întoarce true pentru confirmarea imediată.
create function public.manager_assign_confession_seat_now(p_slot uuid, p_seat integer, p_account bigint)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_priest_key text;
  v_direct boolean;
begin
  select s.priest_key into v_priest_key from public.confession_slots s where s.id = p_slot;
  if v_priest_key is null or not public.can_manage_confession(v_priest_key) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  v_direct := not exists (select 1 from public.confession_edit_sessions e where e.priest_key = v_priest_key);
  if v_direct then
    insert into public.confession_edit_sessions (priest_key, started_by)
    values (v_priest_key, (select public.current_profile_id()))
    on conflict do nothing;
  end if;
  perform public.assign_confession_seat(p_slot, p_seat, p_account);
  if v_direct then
    perform * from public.confirm_confession_edit(v_priest_key);
  end if;
  return v_direct;
end;
$$;

create function public.manager_cancel_confession_booking_now(p_booking uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_priest_key text;
  v_direct boolean;
begin
  select s.priest_key into v_priest_key
  from public.confession_bookings b
  join public.confession_slots s on s.id = b.slot_id
  where b.id = p_booking;
  if v_priest_key is null or not public.can_manage_confession(v_priest_key) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  v_direct := not exists (select 1 from public.confession_edit_sessions e where e.priest_key = v_priest_key);
  if v_direct then
    insert into public.confession_edit_sessions (priest_key, started_by)
    values (v_priest_key, (select public.current_profile_id()))
    on conflict do nothing;
  end if;
  perform public.manager_cancel_confession_booking(p_booking);
  if v_direct then
    perform * from public.confirm_confession_edit(v_priest_key);
  end if;
  return v_direct;
end;
$$;

revoke execute on function
  public.confession_calendar(text, date, date),
  public.confession_bookable_members(text),
  public.book_confession_seat_for(uuid, uuid, integer),
  public.change_confession_booking_holder(uuid, uuid),
  public.confession_booking_candidates(text),
  public.manager_assign_confession_seat_now(uuid, integer, bigint),
  public.manager_cancel_confession_booking_now(uuid)
from public, anon, authenticated;

grant execute on function
  public.confession_calendar(text, date, date),
  public.confession_bookable_members(text),
  public.book_confession_seat_for(uuid, uuid, integer),
  public.change_confession_booking_holder(uuid, uuid),
  public.confession_booking_candidates(text),
  public.manager_assign_confession_seat_now(uuid, integer, bigint),
  public.manager_cancel_confession_booking_now(uuid)
to authenticated;
