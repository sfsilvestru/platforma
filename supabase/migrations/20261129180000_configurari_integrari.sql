create table public.integration_configs (
  key text primary key check (key in (
    'oauth.google', 'oauth.facebook', 'email.brevo', 'storage.cloudinary', 'storage.r2'
  )),
  enabled boolean not null default false,
  encrypted_config text,
  updated_by uuid references public.profiles (id) on delete set null,
  updated_at timestamptz not null default now(),
  check (encrypted_config is null or char_length(encrypted_config) <= 16384)
);

insert into public.integration_configs (key) values
  ('oauth.google'),
  ('oauth.facebook'),
  ('email.brevo'),
  ('storage.cloudinary'),
  ('storage.r2');

alter table public.integration_configs enable row level security;
revoke all on public.integration_configs from anon, authenticated;

create function public.developer_integration_configs()
returns table (key text, enabled boolean, configured boolean, updated_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.profiles
    where id = (select public.current_profile_id()) and is_developer
  ) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;

  return query
  select c.key, c.enabled, c.encrypted_config is not null, c.updated_at
  from public.integration_configs c
  order by c.key;
end;
$$;

create function public.set_integration_config(p_key text, p_enabled boolean, p_encrypted_config text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.profiles
    where id = (select public.current_profile_id()) and is_developer
  ) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_key not in ('oauth.google', 'oauth.facebook', 'email.brevo', 'storage.cloudinary', 'storage.r2')
    or p_enabled is null
    or (p_encrypted_config is not null and (
      char_length(p_encrypted_config) > 16384
      or p_encrypted_config !~ '^v1\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+$'
    ))
    or (p_enabled and p_encrypted_config is null) then
    raise exception 'Configurare invalidă' using errcode = '22023';
  end if;

  update public.integration_configs
  set enabled = p_enabled,
      encrypted_config = p_encrypted_config,
      updated_by = (select public.current_profile_id()),
      updated_at = now()
  where key = p_key;
  if not found then
    raise exception 'Integrare inexistentă' using errcode = '22023';
  end if;
end;
$$;

create function public.get_integration_config(p_key text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_is_developer boolean;
  v_config text;
begin
  select exists (select 1 from public.profiles where id = v_actor and is_developer)
  into v_is_developer;
  if not v_is_developer and (p_key <> 'email.brevo'
    or not public.profile_has_function(v_actor, 'utilizatori.invitare')) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;

  select encrypted_config into v_config
  from public.integration_configs
  where key = p_key and (enabled or v_is_developer);
  if not found then
    return null;
  end if;
  return v_config;
end;
$$;

create function public.set_integration_enabled(p_key text, p_enabled boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.profiles
    where id = (select public.current_profile_id()) and is_developer
  ) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_key not in ('oauth.google', 'oauth.facebook', 'email.brevo', 'storage.cloudinary', 'storage.r2')
    or p_enabled is null then
    raise exception 'Configurare invalidă' using errcode = '22023';
  end if;
  update public.integration_configs
  set enabled = p_enabled,
      updated_by = (select public.current_profile_id()),
      updated_at = now()
  where key = p_key and (not p_enabled or encrypted_config is not null);
  if not found then
    raise exception 'Integrarea trebuie configurată înainte de activare' using errcode = '22023';
  end if;
end;
$$;

create function public.clear_integration_config(p_key text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.profiles
    where id = (select public.current_profile_id()) and is_developer
  ) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  update public.integration_configs
  set enabled = false,
      encrypted_config = null,
      updated_by = (select public.current_profile_id()),
      updated_at = now()
  where key = p_key;
  if not found then
    raise exception 'Integrare inexistentă' using errcode = '22023';
  end if;
end;
$$;

create function public.enabled_oauth_providers()
returns table (provider text)
language sql
stable
security definer
set search_path = ''
as $$
  select substring(c.key from 7) as provider
  from public.integration_configs c
  where c.key in ('oauth.google', 'oauth.facebook')
    and c.enabled and c.encrypted_config is not null
  order by c.key;
$$;

revoke execute on function
  public.developer_integration_configs(),
  public.set_integration_config(text, boolean, text),
  public.set_integration_enabled(text, boolean),
  public.clear_integration_config(text),
  public.get_integration_config(text),
  public.enabled_oauth_providers()
from public, anon, authenticated;

grant execute on function
  public.developer_integration_configs(),
  public.set_integration_config(text, boolean, text),
  public.set_integration_enabled(text, boolean),
  public.clear_integration_config(text),
  public.get_integration_config(text)
to authenticated;

grant execute on function public.enabled_oauth_providers() to anon, authenticated;