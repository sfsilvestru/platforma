-- Administratorul unei familii sau al unui grup social poate primi notificările push ale membrilor (inclusiv chemarea
-- la spovedanie); în Spovedanie Live vede locurile membrilor și chemarea lor.

alter table public.groups add column forward_notifications boolean not null default false;

create function public.group_notification_settings()
returns table (group_id uuid, forward_notifications boolean)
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
  select g.id, g.forward_notifications from public.groups g where g.owner_id = v_actor;
end;
$$;

create function public.set_group_forward_notifications(p_group uuid, p_enabled boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.owned_active_group(p_group);
  if p_enabled is null then
    raise exception 'Valoare invalidă' using errcode = '22023';
  end if;
  update public.groups g set forward_notifications = p_enabled where g.id = p_group;
end;
$$;

-- Destinatarii notificărilor unei persoane: ea însăși și administratorii care au ales să le primească (membru acceptat
-- și aprobat, grup activ).
create function public.push_recipients(p_profile uuid)
returns table (recipient uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id from public.profiles p where p.id = p_profile and p.is_active
  union
  select g.owner_id
  from public.group_members m
  join public.groups g on g.id = m.group_id
  join public.profiles owner on owner.id = g.owner_id and owner.is_active
  where m.profile_id = p_profile and g.owner_id <> p_profile and g.forward_notifications
    and m.consented_at is not null and m.approved_at is not null
    and public.group_is_active(g.id);
$$;

create function public.queue_push(p_profile uuid, p_topic text, p_actor uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.push_outbox (profile_id, topic, created_by)
  select r.recipient, p_topic, p_actor
  from public.push_recipients(p_profile) r
  where p_actor is not null and public.push_has_subscription(r.recipient);
$$;

create or replace function public.confession_notices_push()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.kind = 'chemare' and new.created_by is not null then
    perform public.queue_push(b.profile_id, 'chemare', new.created_by)
    from public.confession_bookings b
    where b.id = new.booking_id;
  end if;
  return new;
end;
$$;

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
    perform public.queue_push(v_attendee, 'chemare', v_actor);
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

create or replace function public.claim_confession_notifications(p_priest_key text, p_limit integer)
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
  ), queued as (
    insert into public.push_outbox (profile_id, topic, created_by)
    select distinct r.recipient, 'spovedanie', (select public.current_profile_id())
    from claimed c
    cross join lateral public.push_recipients(c.profile_id) r
    where public.push_has_subscription(r.recipient)
    returning 1
  )
  select c.kind, c.cancelled, c.added, c.moved,
    case when p.is_active and p.auth_user_id is not null then p.email end
  from claimed c
  left join public.profiles p on p.id = c.profile_id;
end;
$$;

-- Spovedanie Live: locurile persoanelor reprezentate (familie, grup social) și chemarea lor nevăzută.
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
  represented_call_at timestamptz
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
    coalesce(person.id is not null and person.id <> v_actor and public.profile_represents(v_actor, person.id), false),
    case
      when person.id is null or person.id = v_actor or not public.profile_represents(v_actor, person.id) then null
      when a.attendee_profile_id is not null then
        case when a.call_profile_id = a.attendee_profile_id and a.call_seen_at is null then a.call_at end
      else latest_call.created_at
    end
  from public.confession_slots s
  cross join lateral generate_series(1, s.seat_count) as seats(n)
  left join public.confession_bookings b on b.slot_id = s.id and b.seat_number = seats.n
  left join public.confession_attendance a
    on a.slot_id = s.id and a.seat_number = seats.n and a.booking_id is not distinct from b.id
  left join lateral (
    select coalesce(a.attendee_profile_id, case when a.attendee_name is null then b.profile_id end) as id
  ) person on true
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

-- Lista solicitărilor pentru panoul din programator (marchează ca văzute cele afișate).
create function public.open_confession_requests(p_priest_key text)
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
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if not public.can_manage_confession(p_priest_key) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query
  select * from public.confession_requests_for(p_priest_key);
  update public.confession_requests r set seen_at = now()
  where r.priest_key = p_priest_key and r.seen_at is null;
end;
$$;

revoke execute on function
  public.group_notification_settings(),
  public.set_group_forward_notifications(uuid, boolean),
  public.push_recipients(uuid),
  public.queue_push(uuid, text, uuid),
  public.confession_live_seats(text, date),
  public.open_confession_requests(text)
from public, anon, authenticated;

grant execute on function
  public.group_notification_settings(),
  public.set_group_forward_notifications(uuid, boolean),
  public.confession_live_seats(text, date),
  public.open_confession_requests(text)
to authenticated;
