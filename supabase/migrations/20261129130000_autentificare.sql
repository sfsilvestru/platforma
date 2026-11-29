-- Autentificare: rezolvarea identificatorului, contul developer din variabilele Workerului
-- și blocarea temporară după încercări eșuate (de tip fail2ban). Exclusiv pentru server (service_role).

create function public.resolve_login(p_kind text, p_value text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select p.id
  from public.profiles p
  where p.is_active
    -- Developerul definit în variabile se autentifică doar cu acele variabile.
    and not p.is_env_developer
    and case p_kind
      when 'account_id' then p.account_id::text = p_value
      when 'email' then p.email = lower(p_value)
      when 'phone' then p.phone = p_value
      when 'name' then lower(btrim(p.display_name)) = lower(btrim(p_value))
      else false
    end
  limit 1;
$$;

create function public.ensure_env_developer(p_display_name text)
returns table (profile_id uuid, auth_user_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_profile public.profiles;
begin
  select * into v_profile from public.profiles where is_env_developer for update;
  if not found then
    insert into public.profiles (display_name, is_developer, is_env_developer)
    values (btrim(p_display_name), true, true)
    returning * into v_profile;
  elsif v_profile.display_name <> btrim(p_display_name) or not v_profile.is_developer or not v_profile.is_active then
    update public.profiles
    set display_name = btrim(p_display_name), is_developer = true, is_active = true
    where id = v_profile.id
    returning * into v_profile;
  end if;
  return query select v_profile.id, v_profile.auth_user_id;
end;
$$;

create function public.link_auth_user(p_profile uuid, p_auth_user uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.profiles
  set auth_user_id = p_auth_user
  where id = p_profile and (auth_user_id is null or auth_user_id = p_auth_user);
  if not found then
    raise exception 'Profilul nu poate fi legat de acest cont' using errcode = '22023';
  end if;
end;
$$;

-- Blocare după încercări eșuate ------------------------------------------

create table public.login_guard (
  -- Hash SHA-256 al adresei IP (IPv6 grupat pe /64); adresa nu se stochează.
  client_key text primary key check (client_key ~ '^[0-9a-f]{64}$'),
  failures integer not null default 0,
  window_started_at timestamptz not null default now(),
  banned_until timestamptz
);

alter table public.login_guard enable row level security;
revoke all on public.login_guard from anon, authenticated;

create function public.login_guard_status(p_key text)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select g.banned_until from public.login_guard g
  where g.client_key = p_key and g.banned_until > now();
$$;

create function public.login_guard_register_failure(
  p_key text,
  p_max_failures integer,
  p_window_seconds integer,
  p_ban_seconds integer
)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.login_guard;
begin
  delete from public.login_guard
  where coalesce(banned_until, window_started_at) < now() - interval '1 day';

  insert into public.login_guard (client_key) values (p_key) on conflict (client_key) do nothing;
  select * into v_row from public.login_guard where client_key = p_key for update;

  if v_row.banned_until > now() then
    return v_row.banned_until;
  end if;

  if v_row.banned_until is not null
    or v_row.failures = 0
    or v_row.window_started_at < now() - make_interval(secs => p_window_seconds) then
    v_row.failures := 1;
    v_row.window_started_at := now();
    v_row.banned_until := null;
  else
    v_row.failures := v_row.failures + 1;
  end if;

  if v_row.failures >= p_max_failures then
    v_row.banned_until := now() + make_interval(secs => p_ban_seconds);
  end if;

  update public.login_guard
  set failures = v_row.failures, window_started_at = v_row.window_started_at, banned_until = v_row.banned_until
  where client_key = p_key;

  return v_row.banned_until;
end;
$$;

create function public.login_guard_reset(p_key text)
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.login_guard where client_key = p_key;
$$;

revoke execute on function
  public.resolve_login(text, text),
  public.ensure_env_developer(text),
  public.link_auth_user(uuid, uuid),
  public.login_guard_status(text),
  public.login_guard_register_failure(text, integer, integer, integer),
  public.login_guard_reset(text)
from public, anon, authenticated;

grant execute on function
  public.resolve_login(text, text),
  public.ensure_env_developer(text),
  public.link_auth_user(uuid, uuid),
  public.login_guard_status(text),
  public.login_guard_register_failure(text, integer, integer, integer),
  public.login_guard_reset(text)
to service_role;
