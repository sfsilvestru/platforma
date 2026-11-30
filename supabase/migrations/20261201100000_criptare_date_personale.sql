-- Criptarea datelor personale. Numele vizual, e-mailul și telefonul sunt criptate în Worker (AES-256-GCM,
-- format `pd1.<iv>.<text cifrat>`); baza de date păstrează doar textul cifrat și un index HMAC (`*_lookup`)
-- pentru autentificare și unicitate. Cheia (`PERSONAL_DATA_ENCRYPTION_KEY`) nu ajunge niciodată în baza de date.
-- Rândurile existente rămân în clar până când developerul rulează criptarea din consolă (tabul „Date personale”);
-- până atunci crearea de conturi și invitații este oprită (cod 55000).
--
-- Tot aici: asocierea explicită calendar spovedanie ↔ profil preot (numele criptat nu mai poate fi comparat în SQL),
-- invitațiile vizibile doar celui care le-a trimis (administratorii și developerul le văd pe toate)
-- și ștergerea automată a invitațiilor închise de peste 30 de zile.

-- Profiluri -----------------------------------------------------------------

alter table public.profiles
  drop constraint profiles_display_name_check,
  drop constraint profiles_email_check,
  drop constraint profiles_phone_check,
  add constraint profiles_display_name_size check (char_length(display_name) between 1 and 1024),
  add constraint profiles_email_size check (char_length(email) <= 1024),
  add constraint profiles_phone_size check (char_length(phone) <= 1024),
  add column display_name_lookup text unique check (display_name_lookup ~ '^[0-9a-f]{64}$'),
  add column email_lookup text check (email_lookup ~ '^[0-9a-f]{64}$'),
  add column phone_lookup text check (phone_lookup ~ '^[0-9a-f]{64}$');

drop index public.profiles_display_name_unique;
drop index public.profiles_email_unique;
drop index public.profiles_phone_unique;
create unique index profiles_email_lookup_unique on public.profiles (email_lookup) where email_lookup is not null;
create unique index profiles_phone_lookup_unique on public.profiles (phone_lookup) where phone_lookup is not null;

-- Invitații -------------------------------------------------------------------

alter table public.invitations
  drop constraint invitations_email_check,
  add constraint invitations_email_size check (char_length(email) <= 1024),
  add column email_lookup text check (email_lookup ~ '^[0-9a-f]{64}$');

drop index public.invitations_email_idx;
create index invitations_email_lookup_idx on public.invitations (email_lookup);

-- Validări comune -------------------------------------------------------------

-- O valoare personală validă este fie absentă (cu index absent), fie criptată și însoțită de indexul HMAC.
create function public.is_sealed_pair(p_value text, p_lookup text, p_required boolean)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case
    when p_value is null and p_lookup is null then not p_required
    else coalesce(
      p_value ~ '^pd1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$' and char_length(p_value) <= 1024
        and p_lookup ~ '^[0-9a-f]{64}$',
      false
    )
  end;
$$;

create function public.is_sealed_value(p_value text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_value ~ '^pd1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$' and char_length(p_value) <= 1024, false);
$$;

create function public.assert_personal_data_sealed()
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.profiles p
    where p.display_name_lookup is null
      or (p.email is not null and p.email_lookup is null)
      or (p.phone is not null and p.phone_lookup is null)
  ) or exists (select 1 from public.invitations i where i.email_lookup is null) then
    raise exception 'Datele personale existente trebuie criptate din consola developer' using errcode = '55000';
  end if;
end;
$$;

-- Autentificare ---------------------------------------------------------------

-- Pentru e-mail, telefon și nume, `p_value` este indexul HMAC calculat de server.
create or replace function public.resolve_login(p_kind text, p_value text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select p.id
  from public.profiles p
  where p.is_active
    and not p.is_env_developer
    and case p_kind
      when 'account_id' then p.account_id::text = p_value
      when 'email' then p.email_lookup = p_value
      when 'phone' then p.phone_lookup = p_value
      when 'name' then p.display_name_lookup = p_value
      else false
    end
  limit 1;
$$;

drop function public.ensure_env_developer(text);

create function public.ensure_env_developer(p_display_name text, p_display_name_lookup text)
returns table (profile_id uuid, auth_user_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_profile public.profiles;
begin
  if not public.is_sealed_pair(p_display_name, p_display_name_lookup, true) then
    raise exception 'Nume invalid' using errcode = '22023';
  end if;

  select * into v_profile from public.profiles where is_env_developer for update;
  if not found then
    insert into public.profiles (display_name, display_name_lookup, is_developer, is_env_developer)
    values (p_display_name, p_display_name_lookup, true, true)
    returning * into v_profile;
  elsif v_profile.display_name_lookup is distinct from p_display_name_lookup
    or not v_profile.is_developer or not v_profile.is_active then
    update public.profiles
    set display_name = p_display_name, display_name_lookup = p_display_name_lookup, is_developer = true, is_active = true
    where id = v_profile.id
    returning * into v_profile;
  end if;
  return query select v_profile.id, v_profile.auth_user_id;
end;
$$;

-- Creare manuală ----------------------------------------------------------------

drop function public.create_profile(text, text, text, public.user_role);

create function public.create_profile(
  p_display_name text,
  p_display_name_lookup text,
  p_email text,
  p_email_lookup text,
  p_phone text,
  p_phone_lookup text,
  p_role public.user_role
)
returns table (profile_id uuid, account_id bigint)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor public.profiles;
  v_profile public.profiles;
begin
  select * into v_actor from public.profiles where id = (select public.current_profile_id());
  if not found or not public.profile_has_function(v_actor.id, 'utilizatori.creare_manuala') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_role <> 'enorias' and not v_actor.is_developer then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if not public.is_sealed_pair(p_display_name, p_display_name_lookup, true)
    or not public.is_sealed_pair(p_email, p_email_lookup, false)
    or not public.is_sealed_pair(p_phone, p_phone_lookup, false) then
    raise exception 'Date personale necriptate sau invalide' using errcode = '22023';
  end if;
  perform public.assert_personal_data_sealed();

  insert into public.profiles (display_name, display_name_lookup, email, email_lookup, phone, phone_lookup, role)
  values (p_display_name, p_display_name_lookup, p_email, p_email_lookup, p_phone, p_phone_lookup, p_role)
  returning * into v_profile;

  return query select v_profile.id, v_profile.account_id;
end;
$$;

-- Invitații -------------------------------------------------------------------

-- Invitațiile acceptate, revocate sau expirate se păstrează 30 de zile (pentru verificări), apoi se șterg.
create function public.purge_stale_invitations()
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.invitations
  where coalesce(accepted_at, revoked_at, expires_at) < now() - interval '30 days';
$$;

drop function public.create_invitation(text, text, public.user_role, integer);

create function public.create_invitation(
  p_email text,
  p_email_lookup text,
  p_token_hash text,
  p_role public.user_role,
  p_valid_days integer
)
returns table (invitation_id uuid, expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor public.profiles;
  v_invitation public.invitations;
begin
  select * into v_actor from public.profiles where id = (select public.current_profile_id());
  if not found or not public.profile_has_function(v_actor.id, 'utilizatori.invitare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_role <> 'enorias' and not v_actor.is_developer then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_valid_days not between 1 and 30 or not public.is_sealed_pair(p_email, p_email_lookup, true) then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  perform public.purge_stale_invitations();
  perform public.assert_personal_data_sealed();
  if exists (select 1 from public.profiles where email_lookup = p_email_lookup) then
    raise exception 'E-mailul este deja folosit' using errcode = '23505';
  end if;

  update public.invitations i
  set revoked_at = now()
  where i.email_lookup = p_email_lookup and i.accepted_at is null and i.revoked_at is null;

  insert into public.invitations (email, email_lookup, token_hash, role, invited_by, expires_at)
  values (p_email, p_email_lookup, p_token_hash, p_role, v_actor.id, now() + make_interval(days => p_valid_days))
  returning * into v_invitation;

  return query select v_invitation.id, v_invitation.expires_at;
end;
$$;

create or replace function public.revoke_invitation(p_invitation uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.has_function('utilizatori.invitare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  update public.invitations set revoked_at = now()
  where id = p_invitation and accepted_at is null and revoked_at is null
    and (invited_by = (select public.current_profile_id()) or public.can_view_all_profiles());
end;
$$;

drop policy invitations_select on public.invitations;
create policy invitations_select on public.invitations
for select to authenticated
using (
  public.has_function('utilizatori.invitare')
  and (invited_by = (select public.current_profile_id()) or public.can_view_all_profiles())
);

drop function public.accept_invitation(text, text, text);

create function public.accept_invitation(
  p_token_hash text,
  p_display_name text,
  p_display_name_lookup text,
  p_phone text,
  p_phone_lookup text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invitation public.invitations;
  v_profile uuid;
begin
  if not public.is_sealed_pair(p_display_name, p_display_name_lookup, true)
    or not public.is_sealed_pair(p_phone, p_phone_lookup, false) then
    raise exception 'Date personale necriptate sau invalide' using errcode = '22023';
  end if;

  select * into v_invitation from public.invitations
  where token_hash = p_token_hash and accepted_at is null and revoked_at is null and expires_at > now()
  for update;
  if not found then
    raise exception 'Invitație invalidă sau expirată' using errcode = '22023';
  end if;
  perform public.assert_personal_data_sealed();

  insert into public.profiles (display_name, display_name_lookup, email, email_lookup, phone, phone_lookup, role)
  values (p_display_name, p_display_name_lookup, v_invitation.email, v_invitation.email_lookup, p_phone, p_phone_lookup, v_invitation.role)
  returning id into v_profile;

  update public.invitations set accepted_at = now(), accepted_profile = v_profile where id = v_invitation.id;
  return v_profile;
end;
$$;

-- Asocierea calendarelor de spovedanie cu profilul preotului ------------------

alter table public.confession_priests
  add column profile_id uuid unique references public.profiles (id) on delete set null;

-- Asocierea existentă (după numele vizual, încă necriptat) devine explicită.
update public.confession_priests c
set profile_id = (
  select p.id from public.profiles p
  where p.role = 'preot' and p.is_active
    and regexp_replace(lower(btrim(p.display_name)), '^pr[.]?[[:space:]]+', '')
      = regexp_replace(lower(btrim(c.display_name)), '^pr[.]?[[:space:]]+', '')
  order by p.created_at
  limit 1
);

create or replace function public.confession_owner(p_priest_key text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select p.id
  from public.confession_priests c
  join public.profiles p on p.id = c.profile_id and p.role = 'preot' and p.is_active
  where c.priest_key = p_priest_key;
$$;

create function public.confession_priest_links()
returns table (priest_key text, priest_name text, profile_id uuid, profile_display_name text, account_id bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.profiles where id = (select public.current_profile_id()) and is_developer) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query
  select c.priest_key, c.display_name, p.id, p.display_name, p.account_id
  from public.confession_priests c
  left join public.profiles p on p.id = c.profile_id
  order by c.display_name;
end;
$$;

create function public.set_confession_priest_profile(p_priest_key text, p_profile uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.profiles where id = (select public.current_profile_id()) and is_developer) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_profile is not null and not exists (
    select 1 from public.profiles where id = p_profile and role = 'preot' and is_active
  ) then
    raise exception 'Profilul trebuie să fie al unui preot activ' using errcode = '22023';
  end if;
  update public.confession_priests set profile_id = p_profile where priest_key = p_priest_key;
  if not found then
    raise exception 'Calendar inexistent' using errcode = '22023';
  end if;
end;
$$;

-- Criptarea datelor existente (doar developer) -------------------------------

create function public.personal_data_legacy_rows(p_limit integer)
returns table (source text, id uuid, account_id bigint, display_name text, email text, phone text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.profiles where profiles.id = (select public.current_profile_id()) and is_developer) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_limit is null or p_limit not between 1 and 200 then
    raise exception 'Limită invalidă' using errcode = '22023';
  end if;
  return query
  (
    select 'profil'::text, p.id, p.account_id, p.display_name, p.email, p.phone
    from public.profiles p
    where p.display_name_lookup is null
      or (p.email is not null and p.email_lookup is null)
      or (p.phone is not null and p.phone_lookup is null)
    order by p.created_at
    limit p_limit
  )
  union all
  (
    select 'invitatie'::text, i.id, null::bigint, null::text, i.email, null::text
    from public.invitations i
    where i.email_lookup is null
    order by i.created_at
    limit p_limit
  );
end;
$$;

create function public.seal_legacy_profile(
  p_profile uuid,
  p_display_name text,
  p_display_name_lookup text,
  p_email text,
  p_email_lookup text,
  p_phone text,
  p_phone_lookup text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_profile public.profiles;
begin
  if not exists (select 1 from public.profiles where id = (select public.current_profile_id()) and is_developer) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  select * into v_profile from public.profiles where id = p_profile for update;
  if not found
    or not public.is_sealed_pair(p_display_name, p_display_name_lookup, true)
    or not public.is_sealed_pair(p_email, p_email_lookup, false)
    or not public.is_sealed_pair(p_phone, p_phone_lookup, false)
    or (p_email is null) <> (v_profile.email is null)
    or (p_phone is null) <> (v_profile.phone is null) then
    raise exception 'Date invalide' using errcode = '22023';
  end if;
  update public.profiles
  set display_name = p_display_name, display_name_lookup = p_display_name_lookup,
      email = p_email, email_lookup = p_email_lookup,
      phone = p_phone, phone_lookup = p_phone_lookup
  where id = p_profile;
end;
$$;

create function public.seal_legacy_invitation(p_invitation uuid, p_email text, p_email_lookup text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.profiles where id = (select public.current_profile_id()) and is_developer) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if not public.is_sealed_pair(p_email, p_email_lookup, true) then
    raise exception 'Date invalide' using errcode = '22023';
  end if;
  update public.invitations set email = p_email, email_lookup = p_email_lookup where id = p_invitation;
  if not found then
    raise exception 'Invitație inexistentă' using errcode = '22023';
  end if;
end;
$$;

-- Privilegii ------------------------------------------------------------------

revoke execute on function
  public.is_sealed_pair(text, text, boolean),
  public.is_sealed_value(text),
  public.assert_personal_data_sealed(),
  public.ensure_env_developer(text, text),
  public.create_profile(text, text, text, text, text, text, public.user_role),
  public.purge_stale_invitations(),
  public.create_invitation(text, text, text, public.user_role, integer),
  public.accept_invitation(text, text, text, text, text),
  public.confession_priest_links(),
  public.set_confession_priest_profile(text, uuid),
  public.personal_data_legacy_rows(integer),
  public.seal_legacy_profile(uuid, text, text, text, text, text, text),
  public.seal_legacy_invitation(uuid, text, text)
from public, anon, authenticated;

grant execute on function
  public.create_profile(text, text, text, text, text, text, public.user_role),
  public.create_invitation(text, text, text, public.user_role, integer),
  public.confession_priest_links(),
  public.set_confession_priest_profile(text, uuid),
  public.personal_data_legacy_rows(integer),
  public.seal_legacy_profile(uuid, text, text, text, text, text, text),
  public.seal_legacy_invitation(uuid, text, text)
to authenticated;

grant execute on function
  public.ensure_env_developer(text, text),
  public.accept_invitation(text, text, text, text, text)
to service_role;
