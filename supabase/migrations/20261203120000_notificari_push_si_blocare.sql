-- Notificări push (Web Push) și blocarea aplicației instalate cu metoda de deblocare a telefonului (WebAuthn).
-- Abonamentele sunt criptate în Worker (`push_subscription`) și găsite după indexul HMAC al adresei (`push_endpoint`).
-- Mesajele push au text neutru; tabela de ieșire reține doar destinatarul și subiectul.

create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles (id) on delete cascade,
  endpoint_lookup text not null unique check (endpoint_lookup ~ '^[0-9a-f]{64}$'),
  subscription text not null check (public.is_sealed_value(subscription)),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index push_subscriptions_profile_idx on public.push_subscriptions (profile_id);

-- Coada mesajelor push; le trimite (din sesiunea sa) utilizatorul a cărui acțiune le-a produs.
create table public.push_outbox (
  id bigint generated always as identity primary key,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  topic text not null check (topic in ('chemare', 'spovedanie')),
  created_by uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  claimed_at timestamptz
);

create index push_outbox_pending_idx on public.push_outbox (created_by, claimed_at);

create table public.app_lock_credentials (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles (id) on delete cascade,
  credential_id text not null unique check (credential_id ~ '^[A-Za-z0-9_-]+$' and char_length(credential_id) between 16 and 1400),
  public_key text not null check (public_key ~ '^[A-Za-z0-9_-]+$' and char_length(public_key) between 16 and 2048),
  counter bigint not null default 0 check (counter >= 0),
  transports text[] not null default '{}' check (cardinality(transports) <= 8),
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);

create index app_lock_credentials_profile_idx on public.app_lock_credentials (profile_id);

alter table public.push_subscriptions enable row level security;
alter table public.push_outbox enable row level security;
alter table public.app_lock_credentials enable row level security;
revoke all on public.push_subscriptions, public.push_outbox, public.app_lock_credentials from anon, authenticated;

create function public.push_require_actor()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
begin
  if v_actor is null then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return v_actor;
end;
$$;

-- Abonamente push ------------------------------------------------------------

-- Același dispozitiv trece la utilizatorul autentificat acum; se păstrează cel mult 10 dispozitive pe cont.
create function public.save_push_subscription(p_lookup text, p_subscription text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.push_require_actor();
begin
  if p_lookup is null or p_lookup !~ '^[0-9a-f]{64}$' or not public.is_sealed_value(p_subscription) then
    raise exception 'Abonament invalid' using errcode = '22023';
  end if;
  insert into public.push_subscriptions (profile_id, endpoint_lookup, subscription)
  values (v_actor, p_lookup, p_subscription)
  on conflict (endpoint_lookup) do update
  set profile_id = excluded.profile_id, subscription = excluded.subscription, updated_at = now();

  delete from public.push_subscriptions s
  where s.profile_id = v_actor
    and s.id not in (
      select k.id from public.push_subscriptions k
      where k.profile_id = v_actor
      order by k.updated_at desc
      limit 10
    );
end;
$$;

create function public.delete_push_subscription(p_lookup text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.push_require_actor();
begin
  delete from public.push_subscriptions s
  where s.profile_id = v_actor and s.endpoint_lookup = p_lookup;
end;
$$;

-- Preia mesajele produse de utilizatorul curent; cele vechi (chemări peste 10 minute) se renunță.
create function public.claim_push_messages(p_limit integer)
returns table (subscription_id uuid, subscription text, topic text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.push_require_actor();
begin
  if p_limit is null or p_limit not between 1 and 100 then
    raise exception 'Lot invalid' using errcode = '22023';
  end if;
  delete from public.push_outbox o
  where (o.claimed_at is not null and o.claimed_at < now() - interval '1 day')
    or (o.claimed_at is null and o.created_at < now() - case when o.topic = 'chemare' then interval '10 minutes' else interval '2 days' end);

  return query
  with picked as (
    select o.id from public.push_outbox o
    where o.created_by = v_actor and o.claimed_at is null
    order by o.id
    limit p_limit
    for update skip locked
  ), claimed as (
    update public.push_outbox o set claimed_at = now()
    from picked
    where o.id = picked.id
    returning o.profile_id, o.topic
  )
  select distinct s.id, s.subscription, c.topic
  from claimed c
  join public.push_subscriptions s on s.profile_id = c.profile_id;
end;
$$;

-- Abonamentele respinse definitiv de serviciul de push (404/410), doar pentru destinatarii mesajelor preluate recent.
create function public.forget_push_subscriptions(p_ids uuid[])
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.push_require_actor();
  v_deleted integer;
begin
  if p_ids is null or cardinality(p_ids) > 100 then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  delete from public.push_subscriptions s
  where s.id = any(p_ids)
    and exists (
      select 1 from public.push_outbox o
      where o.created_by = v_actor and o.profile_id = s.profile_id and o.claimed_at > now() - interval '1 hour'
    );
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

create function public.push_has_subscription(p_profile uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.push_subscriptions s where s.profile_id = p_profile);
$$;

-- Chemarea din Spovedanie Live ajunge și ca notificare push la titularul programării.
create function public.confession_notices_push()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.kind = 'chemare' and new.created_by is not null then
    insert into public.push_outbox (profile_id, topic, created_by)
    select b.profile_id, 'chemare', new.created_by
    from public.confession_bookings b
    where b.id = new.booking_id and public.push_has_subscription(b.profile_id);
  end if;
  return new;
end;
$$;

create trigger confession_notices_push
after insert on public.confession_notices
for each row execute function public.confession_notices_push();

-- Anunțul locurilor noi ajunge și la enoriașii fără e-mail, dar cu notificări push.
create or replace function public.start_confession_places_announcement(p_priest_key text)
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
    and p.auth_user_id is not null and (p.email is not null or public.push_has_subscription(p.id))
    and public.profile_has_function(p.id, 'spovedanie.programare')
  on conflict on constraint confession_notifications_once do nothing;
  get diagnostics v_recipients = row_count;
  return v_recipients;
end;
$$;

-- Notificările preluate din coadă produc și mesajele push corespunzătoare (trimise de același gestionar).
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
    select distinct c.profile_id, 'spovedanie', (select public.current_profile_id())
    from claimed c
    join public.profiles p on p.id = c.profile_id
    where p.is_active and p.auth_user_id is not null and public.push_has_subscription(c.profile_id)
    returning 1
  )
  select c.kind, c.cancelled, c.added, c.moved,
    case when p.is_active and p.auth_user_id is not null then p.email end
  from claimed c
  left join public.profiles p on p.id = c.profile_id;
end;
$$;

-- Blocarea aplicației (WebAuthn) -------------------------------------------------

create function public.my_app_lock_credentials()
returns table (credential_id text, public_key text, counter bigint, transports text[])
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.push_require_actor();
begin
  return query
  select c.credential_id, c.public_key, c.counter, c.transports
  from public.app_lock_credentials c
  where c.profile_id = v_actor
  order by c.created_at desc;
end;
$$;

create function public.register_app_lock_credential(
  p_credential_id text,
  p_public_key text,
  p_counter bigint,
  p_transports text[]
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.push_require_actor();
begin
  if p_credential_id is null or p_credential_id !~ '^[A-Za-z0-9_-]+$' or char_length(p_credential_id) not between 16 and 1400
    or p_public_key is null or p_public_key !~ '^[A-Za-z0-9_-]+$' or char_length(p_public_key) not between 16 and 2048
    or p_counter is null or p_counter < 0
    or cardinality(coalesce(p_transports, '{}')) > 8
    or exists (select 1 from unnest(coalesce(p_transports, '{}')) t where t !~ '^[a-z-]{1,20}$') then
    raise exception 'Cheie invalidă' using errcode = '22023';
  end if;
  insert into public.app_lock_credentials (profile_id, credential_id, public_key, counter, transports)
  values (v_actor, p_credential_id, p_public_key, p_counter, coalesce(p_transports, '{}'));

  delete from public.app_lock_credentials c
  where c.profile_id = v_actor
    and c.id not in (
      select k.id from public.app_lock_credentials k
      where k.profile_id = v_actor
      order by k.created_at desc
      limit 10
    );
end;
$$;

create function public.touch_app_lock_credential(p_credential_id text, p_counter bigint)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.push_require_actor();
begin
  if p_counter is null or p_counter < 0 then
    raise exception 'Cheie invalidă' using errcode = '22023';
  end if;
  update public.app_lock_credentials c
  set counter = greatest(c.counter, p_counter), last_used_at = now()
  where c.profile_id = v_actor and c.credential_id = p_credential_id;
  return found;
end;
$$;

revoke execute on function
  public.push_require_actor(),
  public.save_push_subscription(text, text),
  public.delete_push_subscription(text),
  public.claim_push_messages(integer),
  public.forget_push_subscriptions(uuid[]),
  public.push_has_subscription(uuid),
  public.confession_notices_push(),
  public.my_app_lock_credentials(),
  public.register_app_lock_credential(text, text, bigint, text[]),
  public.touch_app_lock_credential(text, bigint)
from public, anon, authenticated;

grant execute on function
  public.save_push_subscription(text, text),
  public.delete_push_subscription(text),
  public.claim_push_messages(integer),
  public.forget_push_subscriptions(uuid[]),
  public.my_app_lock_credentials(),
  public.register_app_lock_credential(text, text, bigint, text[]),
  public.touch_app_lock_credential(text, bigint)
to authenticated;
