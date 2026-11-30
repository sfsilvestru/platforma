create table public.confession_presence (
  priest_key text not null references public.confession_priests (priest_key) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  last_seen_at timestamptz not null default now(),
  primary key (priest_key, profile_id)
);

create index confession_presence_last_seen_idx on public.confession_presence (priest_key, last_seen_at);
alter table public.confession_presence enable row level security;
revoke all on public.confession_presence from anon, authenticated;

create function public.active_confession_visitors(p_priest_key text)
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if not public.has_function('spovedanie.programare')
    or not exists (select 1 from public.confession_priests where priest_key = p_priest_key) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  select count(*)::integer into v_count
  from public.confession_presence presence
  join public.profiles profile on profile.id = presence.profile_id
  where presence.priest_key = p_priest_key
    and presence.last_seen_at > now() - interval '45 seconds'
    and profile.role = 'enorias' and profile.is_active;
  return v_count;
end;
$$;

create function public.heartbeat_confession_presence(p_priest_key text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_is_parishioner boolean;
  v_active_count integer;
begin
  if v_actor is null or not public.has_function('spovedanie.programare')
    or not exists (select 1 from public.confession_priests where priest_key = p_priest_key) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;

  select role = 'enorias' and is_active into v_is_parishioner
  from public.profiles where id = v_actor;

  if v_is_parishioner then
    insert into public.confession_presence (priest_key, profile_id, last_seen_at)
    values (p_priest_key, v_actor, now())
    on conflict (priest_key, profile_id) do update set last_seen_at = excluded.last_seen_at;
  else
    delete from public.confession_presence
    where priest_key = p_priest_key and profile_id = v_actor;
  end if;

  delete from public.confession_presence
  where priest_key = p_priest_key and last_seen_at < now() - interval '2 minutes';

  select public.active_confession_visitors(p_priest_key) into v_active_count;
  return v_active_count;
end;
$$;

create function public.book_first_confession_seat(p_slot uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_slot public.confession_slots;
  v_seat_number integer;
begin
  if not public.has_function('spovedanie.programare') or v_actor is null then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;

  select * into v_slot from public.confession_slots where id = p_slot for update;
  if not found or v_slot.starts_at <= (now() at time zone 'Europe/Bucharest') then
    raise exception 'Interval indisponibil' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.confession_blocks block
    where block.priest_key = v_slot.priest_key
      and block.starts_at < v_slot.ends_at and block.ends_at > v_slot.starts_at
  ) then
    raise exception 'Interval indisponibil' using errcode = '23P01';
  end if;

  select candidate.seat_number into v_seat_number
  from generate_series(1, v_slot.seat_count) as candidate(seat_number)
  where not exists (
    select 1 from public.confession_bookings booking
    where booking.slot_id = p_slot and booking.seat_number = candidate.seat_number
  )
  order by candidate.seat_number
  limit 1;

  if v_seat_number is null then
    raise exception 'Nu mai sunt locuri disponibile' using errcode = '23505';
  end if;
  if exists (
    select 1 from public.confession_bookings where slot_id = p_slot and profile_id = v_actor
  ) then
    raise exception 'Aveți deja o programare în acest interval' using errcode = '23505';
  end if;

  insert into public.confession_bookings (slot_id, profile_id, seat_number)
  values (p_slot, v_actor, v_seat_number);
  return v_seat_number;
end;
$$;

revoke execute on function public.active_confession_visitors(text),
  public.heartbeat_confession_presence(text),
  public.book_first_confession_seat(uuid)
from public, anon, authenticated;
grant execute on function public.active_confession_visitors(text),
  public.heartbeat_confession_presence(text),
  public.book_first_confession_seat(uuid)
to authenticated;