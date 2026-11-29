-- Programatorul de spovedanie: calendare, locuri, blocaje și delegare limitată per preot.

create table public.confession_priests (
  priest_key text primary key check (priest_key ~ '^[a-z0-9_]+$'),
  display_name text not null unique
);

insert into public.confession_priests (priest_key, display_name) values
  ('alexandru_gherasim', 'Pr. Alexandru Gherasim'),
  ('adrian_argintariu', 'Pr. Adrian Argintariu'),
  ('cristian_galeriu', 'Pr. Cristian Galeriu');

create table public.confession_slots (
  id uuid primary key default gen_random_uuid(),
  priest_key text not null references public.confession_priests (priest_key) on delete cascade,
  starts_at timestamp not null,
  ends_at timestamp not null,
  seat_count integer not null check (seat_count between 1 and 50),
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  check (starts_at < ends_at)
);

create index confession_slots_priest_time_idx on public.confession_slots (priest_key, starts_at, ends_at);

create table public.confession_blocks (
  id uuid primary key default gen_random_uuid(),
  priest_key text not null references public.confession_priests (priest_key) on delete cascade,
  starts_at timestamp not null,
  ends_at timestamp not null,
  label text not null check (char_length(btrim(label)) between 1 and 120),
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  check (starts_at < ends_at)
);

create index confession_blocks_priest_time_idx on public.confession_blocks (priest_key, starts_at, ends_at);

create table public.confession_bookings (
  id uuid primary key default gen_random_uuid(),
  slot_id uuid not null references public.confession_slots (id) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  seat_number integer not null check (seat_number between 1 and 50),
  created_at timestamptz not null default now(),
  unique (slot_id, seat_number),
  unique (slot_id, profile_id)
);

create index confession_bookings_profile_idx on public.confession_bookings (profile_id);

create table public.confession_delegates (
  priest_key text not null references public.confession_priests (priest_key) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  granted_by uuid references public.profiles (id) on delete set null,
  granted_at timestamptz not null default now(),
  primary key (priest_key, profile_id)
);

create function public.confession_owner(p_priest_key text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select p.id
  from public.confession_priests c
  join public.profiles p on p.role = 'preot' and p.is_active
    and regexp_replace(lower(btrim(p.display_name)), '^pr[.]?[[:space:]]+', '')
      = regexp_replace(lower(btrim(c.display_name)), '^pr[.]?[[:space:]]+', '')
  where c.priest_key = p_priest_key
  limit 1;
$$;

create function public.can_manage_confession(p_priest_key text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles actor
    join public.confession_priests c on c.priest_key = p_priest_key
    where actor.id = (select public.current_profile_id())
      and (
        actor.is_developer
        or public.profile_has_function(actor.id, 'spovedanie.gestionare')
        or actor.id = public.confession_owner(c.priest_key)
        or exists (
          select 1 from public.confession_delegates d
          where d.priest_key = c.priest_key and d.profile_id = actor.id
        )
      )
  );
$$;

create function public.confession_priest_options()
returns table (priest_key text, display_name text, can_manage boolean, can_delegate boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select c.priest_key, c.display_name, public.can_manage_confession(c.priest_key),
    exists (
      select 1 from public.profiles actor
      where actor.id = (select public.current_profile_id())
        and (actor.is_developer or actor.id = public.confession_owner(c.priest_key))
    )
  from public.confession_priests c
  where public.has_function('spovedanie.programare')
  order by c.display_name;
$$;

create function public.confession_calendar(p_priest_key text, p_from date, p_until date)
returns table (
  item_type text,
  item_id uuid,
  starts_at timestamp,
  ends_at timestamp,
  label text,
  seat_count integer,
  seat_number integer,
  occupied boolean,
  booking_id uuid,
  booked_by text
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
  select 'slot'::text, s.id, s.starts_at, s.ends_at, null::text, s.seat_count, seats.seat_number,
    b.id is not null,
    case when v_manage or b.profile_id = v_actor then b.id else null end,
    case when v_manage then p.display_name else null end
  from public.confession_slots s
  cross join lateral generate_series(1, s.seat_count) as seats(seat_number)
  left join public.confession_bookings b on b.slot_id = s.id and b.seat_number = seats.seat_number
  left join public.profiles p on p.id = b.profile_id
  where s.priest_key = p_priest_key
    and s.starts_at < (p_until + 1)::timestamp
    and s.ends_at > p_from::timestamp
    and s.ends_at > (now() at time zone 'Europe/Bucharest')
  union all
  select 'block'::text, b.id, b.starts_at, b.ends_at, b.label, null::integer, null::integer,
    null::boolean, null::uuid, null::text
  from public.confession_blocks b
  where b.priest_key = p_priest_key
    and b.starts_at < (p_until + 1)::timestamp
    and b.ends_at > p_from::timestamp
    and b.ends_at > (now() at time zone 'Europe/Bucharest')
  order by 3, 1, 7;
end;
$$;

create function public.create_confession_slot(
  p_priest_key text,
  p_starts_at timestamp,
  p_ends_at timestamp,
  p_seat_count integer
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_slot uuid;
begin
  if not public.can_manage_confession(p_priest_key) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_starts_at is null or p_ends_at is null or p_starts_at <= (now() at time zone 'Europe/Bucharest')
    or p_ends_at <= p_starts_at or p_ends_at - p_starts_at > interval '12 hours'
    or p_seat_count is null or p_seat_count not between 1 and 50 then
    raise exception 'Interval invalid' using errcode = '22023';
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

  insert into public.confession_slots (priest_key, starts_at, ends_at, seat_count, created_by)
  values (p_priest_key, p_starts_at, p_ends_at, p_seat_count, v_actor)
  returning id into v_slot;
  return v_slot;
end;
$$;

create function public.create_confession_block(
  p_priest_key text,
  p_starts_at timestamp,
  p_ends_at timestamp,
  p_label text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_block uuid;
begin
  if not public.can_manage_confession(p_priest_key) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_starts_at is null or p_ends_at is null or p_starts_at <= (now() at time zone 'Europe/Bucharest')
    or p_ends_at <= p_starts_at or p_ends_at - p_starts_at > interval '24 hours'
    or char_length(btrim(coalesce(p_label, ''))) not between 1 and 120 then
    raise exception 'Blocaj invalid' using errcode = '22023';
  end if;

  perform 1 from public.confession_priests where priest_key = p_priest_key for update;
  if exists (
    select 1 from public.confession_slots s
    where s.priest_key = p_priest_key and s.starts_at < p_ends_at and s.ends_at > p_starts_at
  ) then
    raise exception 'Blocajul se suprapune cu un interval de programări' using errcode = '23P01';
  end if;

  insert into public.confession_blocks (priest_key, starts_at, ends_at, label, created_by)
  values (p_priest_key, p_starts_at, p_ends_at, btrim(p_label), v_actor)
  returning id into v_block;
  return v_block;
end;
$$;

create function public.delete_confession_block(p_block uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_priest_key text;
begin
  select priest_key into v_priest_key from public.confession_blocks where id = p_block for update;
  if not found or not public.can_manage_confession(v_priest_key) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  delete from public.confession_blocks where id = p_block;
end;
$$;

create function public.delete_confession_slot(p_slot uuid)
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
  if exists (select 1 from public.confession_bookings where slot_id = p_slot) then
    raise exception 'Intervalul are deja programări' using errcode = '23505';
  end if;
  delete from public.confession_slots where id = p_slot;
end;
$$;

create function public.book_confession_seat(p_slot uuid, p_seat_number integer)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_slot public.confession_slots;
  v_booking uuid;
begin
  if not public.has_function('spovedanie.programare') or v_actor is null then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  select * into v_slot from public.confession_slots where id = p_slot for update;
  if not found or v_slot.starts_at <= (now() at time zone 'Europe/Bucharest') or p_seat_number not between 1 and v_slot.seat_count then
    raise exception 'Loc invalid sau indisponibil' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.confession_blocks b
    where b.priest_key = v_slot.priest_key and b.starts_at < v_slot.ends_at and b.ends_at > v_slot.starts_at
  ) then
    raise exception 'Interval indisponibil' using errcode = '23P01';
  end if;

  insert into public.confession_bookings (slot_id, profile_id, seat_number)
  values (p_slot, v_actor, p_seat_number)
  returning id into v_booking;
  return v_booking;
end;
$$;

create function public.cancel_confession_booking(p_booking uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.confession_bookings b
  using public.confession_slots s
  where b.id = p_booking and b.slot_id = s.id
    and (b.profile_id = (select public.current_profile_id()) or public.can_manage_confession(s.priest_key));
  if not found then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
end;
$$;

create function public.set_confession_delegate(p_priest_key text, p_profile uuid, p_granted boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
begin
  if v_actor is null or not exists (select 1 from public.confession_priests where priest_key = p_priest_key)
    or (not exists (select 1 from public.profiles where id = v_actor and is_developer)
      and v_actor is distinct from public.confession_owner(p_priest_key)) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_profile = v_actor or not exists (
    select 1 from public.profiles where id = p_profile and is_active and not is_developer
  ) then
    raise exception 'Utilizator invalid' using errcode = '22023';
  end if;

  if p_granted then
    insert into public.confession_delegates (priest_key, profile_id, granted_by)
    values (p_priest_key, p_profile, v_actor)
    on conflict (priest_key, profile_id) do update set granted_by = excluded.granted_by, granted_at = now();
  else
    delete from public.confession_delegates where priest_key = p_priest_key and profile_id = p_profile;
  end if;
end;
$$;

create function public.confession_delegates_list(p_priest_key text)
returns table (profile_id uuid, display_name text, account_id bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.profiles where id = (select public.current_profile_id()) and is_developer)
    and (select public.current_profile_id()) is distinct from public.confession_owner(p_priest_key) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query
  select p.id, p.display_name, p.account_id
  from public.confession_delegates d
  join public.profiles p on p.id = d.profile_id
  where d.priest_key = p_priest_key
  order by p.display_name;
end;
$$;

create function public.confession_delegate_candidates(p_priest_key text)
returns table (profile_id uuid, display_name text, account_id bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.profiles where id = (select public.current_profile_id()) and is_developer)
    and (select public.current_profile_id()) is distinct from public.confession_owner(p_priest_key) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query
  select p.id, p.display_name, p.account_id
  from public.profiles p
  where p.is_active and not p.is_developer
    and p.id is distinct from public.confession_owner(p_priest_key)
    and not exists (
      select 1 from public.confession_delegates d
      where d.priest_key = p_priest_key and d.profile_id = p.id
    )
  order by p.display_name;
end;
$$;

alter table public.confession_priests enable row level security;
alter table public.confession_slots enable row level security;
alter table public.confession_blocks enable row level security;
alter table public.confession_bookings enable row level security;
alter table public.confession_delegates enable row level security;

revoke all on public.confession_priests, public.confession_slots, public.confession_blocks,
  public.confession_bookings, public.confession_delegates from anon, authenticated;

revoke execute on function
  public.confession_owner(text),
  public.can_manage_confession(text),
  public.confession_priest_options(),
  public.confession_calendar(text, date, date),
  public.create_confession_slot(text, timestamp, timestamp, integer),
  public.create_confession_block(text, timestamp, timestamp, text),
  public.delete_confession_block(uuid),
  public.delete_confession_slot(uuid),
  public.book_confession_seat(uuid, integer),
  public.cancel_confession_booking(uuid),
  public.set_confession_delegate(text, uuid, boolean),
  public.confession_delegates_list(text),
  public.confession_delegate_candidates(text)
from public, anon, authenticated;

grant execute on function
  public.confession_priest_options(),
  public.confession_calendar(text, date, date),
  public.create_confession_slot(text, timestamp, timestamp, integer),
  public.create_confession_block(text, timestamp, timestamp, text),
  public.delete_confession_block(uuid),
  public.delete_confession_slot(uuid),
  public.book_confession_seat(uuid, integer),
  public.cancel_confession_booking(uuid),
  public.set_confession_delegate(text, uuid, boolean),
  public.confession_delegates_list(text),
  public.confession_delegate_candidates(text)
to authenticated;