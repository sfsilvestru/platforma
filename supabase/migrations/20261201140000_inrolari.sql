-- Înrolare în doi pași: cine are `utilizatori.invitare` adaugă persoana (e-mail obligatoriu, nume opțional), ceea ce
-- rezervă ID-ul contului într-un profil inactiv „în așteptarea înrolării”; apoi trimite (sau retrimite) invitația.
-- La acceptare, invitatul își alege numele și parola, iar profilul rezervat devine activ.
-- Conturile înrolate pot fi suspendate/reactivate; înrolările neacceptate pot fi șterse de cine le-a creat.
-- Invitațiile vechi (fără profil rezervat) rămân valabile până la expirare.

alter table public.profiles
  alter column display_name drop not null,
  add column enrollment_pending boolean not null default false,
  add column enrolled_by uuid references public.profiles (id) on delete set null,
  add column suspended_at timestamptz,
  add constraint profiles_display_name_required check (display_name is not null or enrollment_pending),
  add constraint profiles_enrollment_inactive check (not enrollment_pending or not is_active),
  add constraint profiles_suspended_inactive check (suspended_at is null or not is_active);

create index profiles_enrolled_by_idx on public.profiles (enrolled_by) where enrolled_by is not null;

alter table public.invitations
  add column profile_id uuid references public.profiles (id) on delete cascade;

create index invitations_profile_idx on public.invitations (profile_id) where profile_id is not null;

-- Profilurile rezervate fără nume nu sunt date necriptate.
create or replace function public.assert_personal_data_sealed()
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.profiles p
    where (p.display_name is not null and p.display_name_lookup is null)
      or (p.email is not null and p.email_lookup is null)
      or (p.phone is not null and p.phone_lookup is null)
  ) or exists (select 1 from public.invitations i where i.email_lookup is null) then
    raise exception 'Datele personale existente trebuie criptate din consola developer' using errcode = '55000';
  end if;
end;
$$;

create or replace function public.personal_data_legacy_rows(p_limit integer)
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
    where (p.display_name is not null and p.display_name_lookup is null)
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

-- Cine poate gestiona un cont din lista de înrolări: developerul (orice cont non-developer) sau cine are
-- `utilizatori.invitare`, pentru enoriașii înrolați de el (administratorii: pentru toți enoriașii înrolați).
create function public.can_manage_enrollment(p_target uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles actor
    join public.profiles target on target.id = p_target
    where actor.id = (select public.current_profile_id())
      and not target.is_developer
      and target.id <> actor.id
      and (
        actor.is_developer
        or (
          public.profile_has_function(actor.id, 'utilizatori.invitare')
          and target.role = 'enorias'
          and target.enrolled_by is not null
          and (target.enrolled_by = actor.id or actor.is_admin)
        )
      )
  );
$$;

create function public.create_enrollment(
  p_email text,
  p_email_lookup text,
  p_display_name text,
  p_display_name_lookup text,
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
  if not found or not public.profile_has_function(v_actor.id, 'utilizatori.invitare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_role <> 'enorias' and not v_actor.is_developer then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if not public.is_sealed_pair(p_email, p_email_lookup, true)
    or not public.is_sealed_pair(p_display_name, p_display_name_lookup, false) then
    raise exception 'Date personale necriptate sau invalide' using errcode = '22023';
  end if;
  perform public.assert_personal_data_sealed();

  insert into public.profiles (
    display_name, display_name_lookup, email, email_lookup, role, is_active, enrollment_pending, enrolled_by
  )
  values (p_display_name, p_display_name_lookup, p_email, p_email_lookup, p_role, false, true, v_actor.id)
  returning * into v_profile;

  -- Invitațiile vechi pentru aceeași adresă nu mai trebuie să poată crea un al doilea cont.
  update public.invitations i set revoked_at = now()
  where i.profile_id is null and i.email_lookup = p_email_lookup and i.accepted_at is null and i.revoked_at is null;

  return query select v_profile.id, v_profile.account_id;
end;
$$;

create function public.send_enrollment_invitation(p_profile uuid, p_token_hash text, p_valid_days integer)
returns table (invitation_id uuid, email text, expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_target public.profiles;
  v_invitation public.invitations;
begin
  if not public.has_function('utilizatori.invitare') or not public.can_manage_enrollment(p_profile) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  select * into v_target from public.profiles where id = p_profile for update;
  if not v_target.enrollment_pending or v_target.suspended_at is not null
    or not public.is_sealed_pair(v_target.email, v_target.email_lookup, true)
    or p_valid_days is null or p_valid_days not between 1 and 30 then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  perform public.purge_stale_invitations();

  update public.invitations i set revoked_at = now()
  where i.profile_id = p_profile and i.accepted_at is null and i.revoked_at is null;

  insert into public.invitations (email, email_lookup, token_hash, role, invited_by, expires_at, profile_id)
  values (v_target.email, v_target.email_lookup, p_token_hash, v_target.role, v_actor,
    now() + make_interval(days => p_valid_days), p_profile)
  returning * into v_invitation;

  return query select v_invitation.id, v_invitation.email, v_invitation.expires_at;
end;
$$;

create function public.enrollments_list()
returns table (
  profile_id uuid,
  account_id bigint,
  invitation_id uuid,
  display_name text,
  email text,
  role public.user_role,
  pending boolean,
  suspended boolean,
  is_active boolean,
  sent_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_all boolean := public.can_view_all_profiles();
begin
  if not public.has_function('utilizatori.invitare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query
  select p.id, p.account_id, inv.id, p.display_name, p.email, p.role, p.enrollment_pending,
    p.suspended_at is not null, p.is_active, inv.created_at, inv.expires_at, p.created_at
  from public.profiles p
  left join lateral (
    select i.id, i.created_at, i.expires_at
    from public.invitations i
    where i.profile_id = p.id and i.accepted_at is null and i.revoked_at is null
    order by i.created_at desc
    limit 1
  ) inv on true
  where p.enrolled_by is not null and not p.is_developer and (p.enrolled_by = v_actor or v_all)
  union all
  select null::uuid, null::bigint, i.id, null::text, i.email, i.role, true, false, false, i.created_at, i.expires_at, i.created_at
  from public.invitations i
  where i.profile_id is null and i.accepted_at is null and i.revoked_at is null and i.expires_at > now()
    and (i.invited_by = v_actor or v_all)
  order by 12 desc
  limit 200;
end;
$$;

create function public.set_account_suspended(p_profile uuid, p_suspended boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_suspended is null or not public.can_manage_enrollment(p_profile) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_suspended then
    update public.profiles set suspended_at = now(), is_active = false where id = p_profile and suspended_at is null;
    update public.invitations set revoked_at = now()
    where profile_id = p_profile and accepted_at is null and revoked_at is null;
  else
    update public.profiles set suspended_at = null, is_active = not enrollment_pending
    where id = p_profile and suspended_at is not null;
  end if;
end;
$$;

-- Șterge o înrolare neacceptată (ID-ul rămâne consumat); întoarce contul tehnic, dacă invitatul apucase să-l creeze.
create function public.delete_enrollment(p_profile uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_target public.profiles;
begin
  if not public.can_manage_enrollment(p_profile) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  select * into v_target from public.profiles where id = p_profile for update;
  if not v_target.enrollment_pending then
    raise exception 'Contul a fost deja activat' using errcode = '22023';
  end if;
  delete from public.profiles where id = p_profile;
  return v_target.auth_user_id;
end;
$$;

drop function public.invitation_status(text);

create function public.invitation_status(p_token_hash text)
returns table (email text, expires_at timestamptz, profile_id uuid, display_name text)
language sql
stable
security definer
set search_path = ''
as $$
  select i.email, i.expires_at, i.profile_id, p.display_name
  from public.invitations i
  left join public.profiles p on p.id = i.profile_id
  where i.token_hash = p_token_hash and i.accepted_at is null and i.revoked_at is null and i.expires_at > now()
    and (i.profile_id is null or (p.enrollment_pending and p.suspended_at is null));
$$;

create or replace function public.accept_invitation(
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

  if v_invitation.profile_id is not null then
    update public.profiles
    set display_name = p_display_name, display_name_lookup = p_display_name_lookup,
        phone = p_phone, phone_lookup = p_phone_lookup,
        enrollment_pending = false, is_active = true
    where id = v_invitation.profile_id and enrollment_pending and suspended_at is null
    returning id into v_profile;
    if not found then
      raise exception 'Invitație invalidă sau expirată' using errcode = '22023';
    end if;
  else
    insert into public.profiles (display_name, display_name_lookup, email, email_lookup, phone, phone_lookup, role)
    values (p_display_name, p_display_name_lookup, v_invitation.email, v_invitation.email_lookup, p_phone, p_phone_lookup, v_invitation.role)
    returning id into v_profile;
  end if;

  update public.invitations set accepted_at = now(), accepted_profile = v_profile where id = v_invitation.id;
  return v_profile;
end;
$$;

-- Invitațiile se creează acum doar pentru profiluri rezervate.
drop function public.create_invitation(text, text, text, public.user_role, integer);

revoke execute on function
  public.can_manage_enrollment(uuid),
  public.create_enrollment(text, text, text, text, public.user_role),
  public.send_enrollment_invitation(uuid, text, integer),
  public.enrollments_list(),
  public.set_account_suspended(uuid, boolean),
  public.delete_enrollment(uuid),
  public.invitation_status(text)
from public, anon, authenticated;

grant execute on function
  public.create_enrollment(text, text, text, text, public.user_role),
  public.send_enrollment_invitation(uuid, text, integer),
  public.enrollments_list(),
  public.set_account_suspended(uuid, boolean),
  public.delete_enrollment(uuid)
to authenticated;

grant execute on function public.invitation_status(text) to service_role;
