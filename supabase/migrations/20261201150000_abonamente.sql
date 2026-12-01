-- Abonamente: servicii cu abonare (de exemplu ziarul „Lumina”) și evidența plăților, ținută manual de gestionari
-- (`abonamente.gestionare`). Enoriașii (`abonamente.vizualizare`) văd serviciile active, cer abonarea (confirmată de un
-- gestionar) și văd situația plăților propriilor abonamente.
-- * Un abonament începe în prima zi a unei luni; fiecare plată acoperă una sau mai multe perioade consecutive.
-- * Restanța = perioadele începute și neplătite × prețul curent al serviciului × numărul de exemplare.
-- * Adresa de livrare la domiciliu este dată personală: se stochează doar criptată (`pd1.`) și se șterge la încheiere.

insert into public.app_functions (key, kind) values
  ('abonamente.vizualizare', 'baza'),
  ('abonamente.gestionare', 'moderare');

create type public.subscription_period as enum ('lunar', 'trimestrial', 'semestrial', 'anual');
create type public.subscription_status as enum ('cerere', 'activ', 'incheiat');
create type public.subscription_delivery as enum ('ridicare', 'domiciliu');
create type public.subscription_payment_method as enum ('numerar', 'transfer', 'altul');

create table public.subscription_services (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 2 and 120),
  description text not null default '' check (char_length(description) <= 1000),
  period public.subscription_period not null,
  -- Prețul unei perioade pentru un exemplar, în bani (1 leu = 100 de bani).
  price_cents integer not null check (price_cents between 0 and 10000000),
  home_delivery boolean not null default false,
  is_active boolean not null default true,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index subscription_services_name_key on public.subscription_services (lower(name));

create table public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  service_id uuid not null references public.subscription_services (id) on delete restrict,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  status public.subscription_status not null,
  copies integer not null default 1 check (copies between 1 and 20),
  delivery public.subscription_delivery not null default 'ridicare',
  delivery_address text check (delivery_address is null or public.is_sealed_value(delivery_address)),
  starts_on date check (starts_on is null or extract(day from starts_on) = 1),
  ends_on date check (ends_on is null or extract(day from ends_on) = 1),
  requested_by uuid references public.profiles (id) on delete set null,
  requested_at timestamptz not null default now(),
  decided_by uuid references public.profiles (id) on delete set null,
  decided_at timestamptz,
  last_reminder_at timestamptz,
  constraint subscriptions_address check ((delivery_address is not null) = (delivery = 'domiciliu' and status <> 'incheiat')),
  constraint subscriptions_dates check (
    (status = 'cerere' and starts_on is null and ends_on is null)
    or (status = 'activ' and starts_on is not null and ends_on is null)
    or (status = 'incheiat' and starts_on is not null and ends_on > starts_on)
  )
);

create unique index subscriptions_open_key on public.subscriptions (service_id, profile_id) where status in ('cerere', 'activ');
create index subscriptions_profile_idx on public.subscriptions (profile_id);

create table public.subscription_payments (
  id uuid primary key default gen_random_uuid(),
  subscription_id uuid not null references public.subscriptions (id) on delete cascade,
  periods integer not null check (periods between 1 and 24),
  amount_cents integer not null check (amount_cents between 0 and 100000000),
  method public.subscription_payment_method not null,
  paid_on date not null,
  covers_from date not null,
  covers_to date not null check (covers_to > covers_from),
  recorded_by uuid references public.profiles (id) on delete set null,
  recorded_at timestamptz not null default now(),
  cancelled_at timestamptz,
  cancelled_by uuid references public.profiles (id) on delete set null
);

create index subscription_payments_subscription_idx on public.subscription_payments (subscription_id);

alter table public.subscription_services enable row level security;
alter table public.subscriptions enable row level security;
alter table public.subscription_payments enable row level security;
revoke all on public.subscription_services, public.subscriptions, public.subscription_payments from anon, authenticated;

-- Calcule ---------------------------------------------------------------------

create function public.parish_today()
returns date
language sql
stable
set search_path = ''
as $$
  select (now() at time zone 'Europe/Bucharest')::date;
$$;

create function public.subscription_period_months(p_period public.subscription_period)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case p_period when 'lunar' then 1 when 'trimestrial' then 3 when 'semestrial' then 6 else 12 end;
$$;

-- Numărul de perioade începute până la `p_ref` (inclusiv), pentru un abonament care începe la `p_starts` (zi 1).
create function public.subscription_periods_started(p_starts date, p_ref date, p_months integer)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case when p_ref < p_starts then 0 else
    ((extract(year from p_ref)::integer - extract(year from p_starts)::integer) * 12
      + extract(month from p_ref)::integer - extract(month from p_starts)::integer) / p_months + 1
  end;
$$;

create function public.subscription_balance(p_subscription uuid)
returns table (paid_periods integer, due_periods integer, paid_until date, next_due date, owed_cents bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_sub public.subscriptions;
  v_months integer;
  v_price integer;
  v_paid integer;
  v_due integer;
  v_ref date := public.parish_today();
  v_next date;
begin
  select * into v_sub from public.subscriptions where id = p_subscription;
  if not found or v_sub.starts_on is null then
    return query select 0, 0, null::date, null::date, 0::bigint;
    return;
  end if;
  select public.subscription_period_months(s.period), s.price_cents into v_months, v_price
  from public.subscription_services s where s.id = v_sub.service_id;
  select coalesce(sum(p.periods), 0)::integer into v_paid
  from public.subscription_payments p where p.subscription_id = p_subscription and p.cancelled_at is null;

  if v_sub.ends_on is not null then
    v_ref := least(v_ref, v_sub.ends_on - 1);
  end if;
  v_due := public.subscription_periods_started(v_sub.starts_on, v_ref, v_months);
  v_next := (v_sub.starts_on + make_interval(months => v_paid * v_months))::date;

  return query select
    v_paid,
    v_due,
    case when v_paid > 0 then v_next - 1 end,
    case when v_sub.ends_on is null or v_next < v_sub.ends_on then v_next end,
    greatest(v_due - v_paid, 0)::bigint * v_price * v_sub.copies;
end;
$$;

create function public.is_valid_subscription_start(p_starts date)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(
    extract(day from p_starts) = 1
      and p_starts >= (date_trunc('month', public.parish_today()) - interval '36 months')::date
      and p_starts <= (date_trunc('month', public.parish_today()) + interval '12 months')::date,
    false
  );
$$;

-- Validează exemplarele și livrarea; `p_require_active`: serviciul trebuie să accepte abonări noi.
create function public.assert_subscription_details(
  p_service uuid,
  p_copies integer,
  p_delivery public.subscription_delivery,
  p_address text,
  p_require_active boolean,
  p_current_delivery public.subscription_delivery
)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_copies is null or p_copies not between 1 and 20 or p_delivery is null
    or (p_delivery = 'domiciliu') <> (p_address is not null)
    or (p_address is not null and not public.is_sealed_value(p_address))
    or not exists (
      select 1 from public.subscription_services s
      where s.id = p_service
        and (s.is_active or not p_require_active)
        and (p_delivery = 'ridicare' or s.home_delivery or p_current_delivery = 'domiciliu')
    ) then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
end;
$$;

-- Enoriași ----------------------------------------------------------------------

create function public.subscription_services_list()
returns table (
  service_id uuid,
  name text,
  description text,
  period public.subscription_period,
  price_cents integer,
  home_delivery boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.has_function('abonamente.vizualizare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query
  select s.id, s.name, s.description, s.period, s.price_cents, s.home_delivery
  from public.subscription_services s
  where s.is_active
  order by lower(s.name);
end;
$$;

create function public.my_subscriptions()
returns table (
  subscription_id uuid,
  service_id uuid,
  service_name text,
  period public.subscription_period,
  price_cents integer,
  home_delivery boolean,
  status public.subscription_status,
  copies integer,
  delivery public.subscription_delivery,
  delivery_address text,
  starts_on date,
  ends_on date,
  requested_at timestamptz,
  paid_periods integer,
  due_periods integer,
  paid_until date,
  next_due date,
  owed_cents bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.has_function('abonamente.vizualizare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query
  select sub.id, svc.id, svc.name, svc.period, svc.price_cents, svc.home_delivery, sub.status, sub.copies,
    sub.delivery, sub.delivery_address, sub.starts_on, sub.ends_on, sub.requested_at,
    b.paid_periods, b.due_periods, b.paid_until, b.next_due, b.owed_cents
  from public.subscriptions sub
  join public.subscription_services svc on svc.id = sub.service_id
  cross join lateral public.subscription_balance(sub.id) b
  where sub.profile_id = (select public.current_profile_id())
  order by case sub.status when 'cerere' then 0 when 'activ' then 1 else 2 end, sub.requested_at desc;
end;
$$;

create function public.my_subscription_payments()
returns table (
  payment_id uuid,
  subscription_id uuid,
  periods integer,
  amount_cents integer,
  method public.subscription_payment_method,
  paid_on date,
  covers_from date,
  covers_to date
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.has_function('abonamente.vizualizare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query
  select p.id, p.subscription_id, p.periods, p.amount_cents, p.method, p.paid_on, p.covers_from, p.covers_to
  from public.subscription_payments p
  join public.subscriptions sub on sub.id = p.subscription_id
  where sub.profile_id = (select public.current_profile_id()) and p.cancelled_at is null
  order by p.covers_from desc;
end;
$$;

create function public.request_subscription(
  p_service uuid,
  p_copies integer,
  p_delivery public.subscription_delivery,
  p_address text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_id uuid;
begin
  if v_actor is null or not public.has_function('abonamente.vizualizare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  perform public.assert_subscription_details(p_service, p_copies, p_delivery, p_address, true, null);
  insert into public.subscriptions (service_id, profile_id, status, copies, delivery, delivery_address, requested_by)
  values (p_service, v_actor, 'cerere', p_copies, p_delivery, p_address, v_actor)
  returning id into v_id;
  return v_id;
end;
$$;

-- Retragerea (de către enoriaș) sau respingerea (de către gestionar) unei cereri neconfirmate.
create function public.delete_subscription_request(p_subscription uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sub public.subscriptions;
begin
  select * into v_sub from public.subscriptions where id = p_subscription for update;
  if not found or not (
    public.has_function('abonamente.gestionare')
    or (v_sub.profile_id = (select public.current_profile_id()) and public.has_function('abonamente.vizualizare'))
  ) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if v_sub.status <> 'cerere' then
    raise exception 'Abonamentul a fost deja confirmat' using errcode = '22023';
  end if;
  delete from public.subscriptions where id = p_subscription;
end;
$$;

-- Enoriașul își schimbă livrarea (și exemplarele, cât timp cererea nu este confirmată); gestionarul, oricând.
create function public.update_subscription_details(
  p_subscription uuid,
  p_copies integer,
  p_delivery public.subscription_delivery,
  p_address text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sub public.subscriptions;
  v_manager boolean := public.has_function('abonamente.gestionare');
begin
  select * into v_sub from public.subscriptions where id = p_subscription for update;
  if not found or not (
    v_manager
    or (v_sub.profile_id = (select public.current_profile_id()) and public.has_function('abonamente.vizualizare'))
  ) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if v_sub.status = 'incheiat' then
    raise exception 'Abonament încheiat' using errcode = '22023';
  end if;
  if not v_manager and v_sub.status <> 'cerere' and p_copies is distinct from v_sub.copies then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  perform public.assert_subscription_details(v_sub.service_id, p_copies, p_delivery, p_address, false, v_sub.delivery);
  update public.subscriptions
  set copies = p_copies, delivery = p_delivery, delivery_address = p_address
  where id = p_subscription;
end;
$$;

-- Gestionare ------------------------------------------------------------------

create function public.subscription_services_admin()
returns table (
  service_id uuid,
  name text,
  description text,
  period public.subscription_period,
  price_cents integer,
  home_delivery boolean,
  is_active boolean,
  active_count bigint,
  request_count bigint,
  overdue_count bigint,
  has_subscriptions boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.has_function('abonamente.gestionare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query
  select s.id, s.name, s.description, s.period, s.price_cents, s.home_delivery, s.is_active,
    count(*) filter (where sub.status = 'activ'),
    count(*) filter (where sub.status = 'cerere'),
    count(*) filter (where sub.status <> 'cerere' and b.due_periods > b.paid_periods),
    count(sub.id) > 0
  from public.subscription_services s
  left join public.subscriptions sub on sub.service_id = s.id
  left join lateral public.subscription_balance(sub.id) b on sub.id is not null
  group by s.id
  order by s.is_active desc, lower(s.name);
end;
$$;

create function public.save_subscription_service(
  p_service uuid,
  p_name text,
  p_description text,
  p_period public.subscription_period,
  p_price_cents integer,
  p_home_delivery boolean,
  p_is_active boolean
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  v_description text := btrim(coalesce(p_description, ''));
  v_period public.subscription_period;
  v_id uuid;
begin
  if not public.has_function('abonamente.gestionare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if char_length(v_name) not between 2 and 120 or char_length(v_description) > 1000 or p_period is null
    or p_price_cents is null or p_price_cents not between 0 and 10000000
    or p_home_delivery is null or p_is_active is null then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;

  if p_service is null then
    insert into public.subscription_services (name, description, period, price_cents, home_delivery, is_active, created_by)
    values (v_name, v_description, p_period, p_price_cents, p_home_delivery, p_is_active, (select public.current_profile_id()))
    returning id into v_id;
    return v_id;
  end if;

  select s.period into v_period from public.subscription_services s where s.id = p_service for update;
  if not found then
    raise exception 'Serviciu inexistent' using errcode = '22023';
  end if;
  -- Perioadele deja plătite sunt calculate după perioada serviciului.
  if v_period <> p_period and exists (select 1 from public.subscriptions where service_id = p_service) then
    raise exception 'Perioada nu se poate schimba pentru un serviciu cu abonați' using errcode = '23514';
  end if;
  update public.subscription_services
  set name = v_name, description = v_description, period = p_period, price_cents = p_price_cents,
    home_delivery = p_home_delivery, is_active = p_is_active, updated_at = now()
  where id = p_service;
  return p_service;
end;
$$;

-- `p_service` null: toate serviciile. Numele abonaților sunt criptate; sortarea după nume se face în Worker.
create function public.subscriptions_admin_list(p_service uuid)
returns table (
  subscription_id uuid,
  service_id uuid,
  profile_id uuid,
  account_id bigint,
  display_name text,
  has_email boolean,
  status public.subscription_status,
  copies integer,
  delivery public.subscription_delivery,
  delivery_address text,
  starts_on date,
  ends_on date,
  requested_at timestamptz,
  requested_by_self boolean,
  last_reminder_at timestamptz,
  paid_periods integer,
  due_periods integer,
  paid_until date,
  next_due date,
  owed_cents bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.has_function('abonamente.gestionare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query
  select sub.id, sub.service_id, p.id, p.account_id, p.display_name, p.email is not null and p.is_active,
    sub.status, sub.copies, sub.delivery, sub.delivery_address, sub.starts_on, sub.ends_on, sub.requested_at,
    sub.requested_by = sub.profile_id, sub.last_reminder_at,
    b.paid_periods, b.due_periods, b.paid_until, b.next_due, b.owed_cents
  from public.subscriptions sub
  join public.profiles p on p.id = sub.profile_id
  cross join lateral public.subscription_balance(sub.id) b
  where p_service is null or sub.service_id = p_service
  order by case sub.status when 'cerere' then 0 when 'activ' then 1 else 2 end, sub.requested_at
  limit 2000;
end;
$$;

create function public.subscription_payments_admin(p_service uuid)
returns table (
  payment_id uuid,
  subscription_id uuid,
  periods integer,
  amount_cents integer,
  method public.subscription_payment_method,
  paid_on date,
  covers_from date,
  covers_to date,
  recorded_at timestamptz,
  cancelled_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.has_function('abonamente.gestionare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query
  select p.id, p.subscription_id, p.periods, p.amount_cents, p.method, p.paid_on, p.covers_from, p.covers_to,
    p.recorded_at, p.cancelled_at
  from public.subscription_payments p
  join public.subscriptions sub on sub.id = p.subscription_id
  where sub.service_id = p_service
  order by p.covers_from desc, p.recorded_at desc;
end;
$$;

-- Confirmă cererea; întoarce e-mailul (criptat) al abonatului, pentru notificare, sau null.
create function public.approve_subscription(p_subscription uuid, p_starts_on date)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_profile uuid;
begin
  if not public.has_function('abonamente.gestionare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if not public.is_valid_subscription_start(p_starts_on) then
    raise exception 'Luna de început este invalidă' using errcode = '22023';
  end if;
  update public.subscriptions
  set status = 'activ', starts_on = p_starts_on, decided_by = (select public.current_profile_id()), decided_at = now()
  where id = p_subscription and status = 'cerere'
  returning profile_id into v_profile;
  if not found then
    raise exception 'Cererea nu mai este în așteptare' using errcode = '22023';
  end if;
  return (select p.email from public.profiles p where p.id = v_profile and p.is_active);
end;
$$;

-- Abonare directă de către gestionar, după ID-ul contului comunicat de persoană.
create function public.create_subscription_for_account(
  p_service uuid,
  p_account_id bigint,
  p_copies integer,
  p_delivery public.subscription_delivery,
  p_address text,
  p_starts_on date
)
returns table (subscription_id uuid, email text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_target public.profiles;
  v_id uuid;
begin
  if not public.has_function('abonamente.gestionare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  select * into v_target from public.profiles where account_id = p_account_id and is_active;
  if not found or not public.is_valid_subscription_start(p_starts_on) then
    raise exception 'Cont inexistent sau lună invalidă' using errcode = '22023';
  end if;
  perform public.assert_subscription_details(p_service, p_copies, p_delivery, p_address, true, null);
  insert into public.subscriptions (
    service_id, profile_id, status, copies, delivery, delivery_address, starts_on, requested_by, decided_by, decided_at
  )
  values (p_service, v_target.id, 'activ', p_copies, p_delivery, p_address, p_starts_on, v_actor, v_actor, now())
  returning id into v_id;
  return query select v_id, v_target.email;
end;
$$;

create function public.record_subscription_payment(
  p_subscription uuid,
  p_periods integer,
  p_amount_cents integer,
  p_method public.subscription_payment_method,
  p_paid_on date
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sub public.subscriptions;
  v_months integer;
  v_paid integer;
  v_id uuid;
begin
  if not public.has_function('abonamente.gestionare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  select * into v_sub from public.subscriptions where id = p_subscription for update;
  if not found or v_sub.status = 'cerere'
    or p_periods is null or p_periods not between 1 and 24
    or p_amount_cents is null or p_amount_cents not between 0 and 100000000 or p_method is null
    or p_paid_on is null or p_paid_on < date '2000-01-01' or p_paid_on > public.parish_today() then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  select public.subscription_period_months(s.period) into v_months
  from public.subscription_services s where s.id = v_sub.service_id;
  select coalesce(sum(p.periods), 0)::integer into v_paid
  from public.subscription_payments p where p.subscription_id = p_subscription and p.cancelled_at is null;
  if v_sub.ends_on is not null
    and v_paid + p_periods > public.subscription_periods_started(v_sub.starts_on, v_sub.ends_on - 1, v_months) then
    raise exception 'Plata depășește perioada abonamentului încheiat' using errcode = '23514';
  end if;

  insert into public.subscription_payments (
    subscription_id, periods, amount_cents, method, paid_on, covers_from, covers_to, recorded_by
  )
  values (
    p_subscription, p_periods, p_amount_cents, p_method, p_paid_on,
    (v_sub.starts_on + make_interval(months => v_paid * v_months))::date,
    (v_sub.starts_on + make_interval(months => (v_paid + p_periods) * v_months))::date - 1,
    (select public.current_profile_id())
  )
  returning id into v_id;
  return v_id;
end;
$$;

-- Doar ultima plată valabilă se poate anula, ca perioadele acoperite să rămână consecutive.
create function public.cancel_subscription_payment(p_payment uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_payment public.subscription_payments;
begin
  if not public.has_function('abonamente.gestionare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  select * into v_payment from public.subscription_payments where id = p_payment and cancelled_at is null;
  if not found then
    raise exception 'Plată inexistentă' using errcode = '22023';
  end if;
  perform 1 from public.subscriptions where id = v_payment.subscription_id for update;
  if exists (
    select 1 from public.subscription_payments p
    where p.subscription_id = v_payment.subscription_id and p.cancelled_at is null and p.covers_from > v_payment.covers_from
  ) then
    raise exception 'Doar ultima plată poate fi anulată' using errcode = '23514';
  end if;
  update public.subscription_payments
  set cancelled_at = now(), cancelled_by = (select public.current_profile_id())
  where id = p_payment;
end;
$$;

-- Încheie abonamentul de la prima zi a lunii date (cel târziu luna viitoare); adresa de livrare se șterge.
create function public.end_subscription(p_subscription uuid, p_ends_on date)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.has_function('abonamente.gestionare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  update public.subscriptions
  set status = 'incheiat', ends_on = p_ends_on, delivery_address = null
  where id = p_subscription and status = 'activ'
    and extract(day from p_ends_on) = 1 and p_ends_on > starts_on
    and p_ends_on <= (date_trunc('month', public.parish_today()) + interval '1 month')::date;
  if not found then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
end;
$$;

-- Abonații cu restanță ai unui serviciu, cu e-mail, nereaminitiți în ultimele 7 zile (cel mult 40 pe apel).
create function public.subscription_reminder_targets(p_service uuid)
returns table (subscription_id uuid, email text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.has_function('abonamente.gestionare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query
  select sub.id, p.email
  from public.subscriptions sub
  join public.profiles p on p.id = sub.profile_id and p.is_active and p.email is not null
  cross join lateral public.subscription_balance(sub.id) b
  where sub.service_id = p_service and sub.status <> 'cerere' and b.due_periods > b.paid_periods
    and (sub.last_reminder_at is null or sub.last_reminder_at < now() - interval '7 days')
  order by sub.requested_at
  limit 40;
end;
$$;

create function public.mark_subscriptions_reminded(p_subscriptions uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.has_function('abonamente.gestionare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_subscriptions is null or cardinality(p_subscriptions) > 100 then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  update public.subscriptions set last_reminder_at = now() where id = any (p_subscriptions);
end;
$$;

-- Exportul datelor personale include abonamentele și plățile -----------------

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
        'preot', c.display_name, 'inceput', s.starts_at, 'sfarsit', s.ends_at,
        'loc', b.seat_number, 'creata_la', b.created_at
      ) order by s.starts_at), '[]'::jsonb)
      from public.confession_bookings b
      join public.confession_slots s on s.id = b.slot_id
      join public.confession_priests c on c.priest_key = s.priest_key
      where b.profile_id = p_profile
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

revoke execute on function
  public.parish_today(),
  public.subscription_period_months(public.subscription_period),
  public.subscription_periods_started(date, date, integer),
  public.subscription_balance(uuid),
  public.is_valid_subscription_start(date),
  public.assert_subscription_details(uuid, integer, public.subscription_delivery, text, boolean, public.subscription_delivery),
  public.subscription_services_list(),
  public.my_subscriptions(),
  public.my_subscription_payments(),
  public.request_subscription(uuid, integer, public.subscription_delivery, text),
  public.delete_subscription_request(uuid),
  public.update_subscription_details(uuid, integer, public.subscription_delivery, text),
  public.subscription_services_admin(),
  public.save_subscription_service(uuid, text, text, public.subscription_period, integer, boolean, boolean),
  public.subscriptions_admin_list(uuid),
  public.subscription_payments_admin(uuid),
  public.approve_subscription(uuid, date),
  public.create_subscription_for_account(uuid, bigint, integer, public.subscription_delivery, text, date),
  public.record_subscription_payment(uuid, integer, integer, public.subscription_payment_method, date),
  public.cancel_subscription_payment(uuid),
  public.end_subscription(uuid, date),
  public.subscription_reminder_targets(uuid),
  public.mark_subscriptions_reminded(uuid[])
from public, anon, authenticated;

grant execute on function
  public.subscription_services_list(),
  public.my_subscriptions(),
  public.my_subscription_payments(),
  public.request_subscription(uuid, integer, public.subscription_delivery, text),
  public.delete_subscription_request(uuid),
  public.update_subscription_details(uuid, integer, public.subscription_delivery, text),
  public.subscription_services_admin(),
  public.save_subscription_service(uuid, text, text, public.subscription_period, integer, boolean, boolean),
  public.subscriptions_admin_list(uuid),
  public.subscription_payments_admin(uuid),
  public.approve_subscription(uuid, date),
  public.create_subscription_for_account(uuid, bigint, integer, public.subscription_delivery, text, date),
  public.record_subscription_payment(uuid, integer, integer, public.subscription_payment_method, date),
  public.cancel_subscription_payment(uuid),
  public.end_subscription(uuid, date),
  public.subscription_reminder_targets(uuid),
  public.mark_subscriptions_reminded(uuid[])
to authenticated;
