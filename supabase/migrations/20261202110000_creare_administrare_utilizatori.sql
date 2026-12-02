-- Creare și administrare utilizatori.
-- * Numele de familie și prenumele (criptate în Worker, fără index de căutare) completează numele vizual.
-- * Cine are `utilizatori.creare_manuala` sau `utilizatori.invitare` vede toți utilizatorii (fără developeri) și îi
--   gestionează (suspendare, ștergere): developerul pe toți, ceilalți doar enoriașii.
-- * Conturile create cu parolă inițială și e-mail pot primi un anunț (numele vizual și ID-ul; parola se află de la
--   parohie). Înrolările cer la acceptare numele vizual, numele de familie și prenumele.
-- * Jurnalul `user_admin_log` păstrează cine a creat, înrolat, invitat, suspendat sau șters pe cine (ID-uri de cont).
-- * Fiecare utilizator își modifică datele personale din profil; numele vizual, e-mailul și telefonul (identificatori
--   de autentificare) doar după verificarea parolei curente, deci doar prin server.

alter table public.profiles
  add column last_name text constraint profiles_last_name_size check (char_length(last_name) <= 1024),
  add column first_name text constraint profiles_first_name_size check (char_length(first_name) <= 1024),
  add column invitation_accepted_at timestamptz,
  add column account_notice_sent_at timestamptz;

update public.profiles p
set invitation_accepted_at = coalesce(
  (select max(i.accepted_at) from public.invitations i where i.accepted_profile = p.id),
  p.updated_at
)
where not p.enrollment_pending
  and (p.enrolled_by is not null or exists (select 1 from public.invitations i where i.accepted_profile = p.id));

-- Jurnal --------------------------------------------------------------------------

create table public.user_admin_log (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  action text not null check (
    action in ('creare', 'inrolare', 'invitatie', 'anunt', 'acceptare', 'suspendare', 'reactivare', 'stergere')
  ),
  actor_id uuid references public.profiles (id) on delete set null,
  actor_account_id bigint,
  -- Fără cheie externă: rândul rămâne după ștergerea contului.
  target_id uuid,
  target_account_id bigint
);

create index user_admin_log_created_idx on public.user_admin_log (created_at desc);

alter table public.user_admin_log enable row level security;
revoke all on public.user_admin_log from anon, authenticated;

create function public.log_user_admin(p_action text, p_actor uuid, p_target uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.user_admin_log (action, actor_id, actor_account_id, target_id, target_account_id)
  values (
    p_action, p_actor, (select account_id from public.profiles where id = p_actor),
    p_target, (select account_id from public.profiles where id = p_target)
  );
$$;

-- Jurnalul este vizibil developerului și administratorilor.
create function public.user_admin_log_list(p_limit integer)
returns table (
  created_at timestamptz,
  action text,
  actor_account_id bigint,
  actor_display_name text,
  target_account_id bigint,
  target_display_name text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.can_view_all_profiles() then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_limit is null or p_limit not between 1 and 500 then
    raise exception 'Limită invalidă' using errcode = '22023';
  end if;
  return query
  select l.created_at, l.action, l.actor_account_id, actor.display_name, l.target_account_id, target.display_name
  from public.user_admin_log l
  left join public.profiles actor on actor.id = l.actor_id
  left join public.profiles target on target.id = l.target_id
  order by l.created_at desc, l.id desc
  limit p_limit;
end;
$$;

-- Gestionare ----------------------------------------------------------------------

create or replace function public.can_manage_enrollment(p_target uuid)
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
        public.profile_has_function(actor.id, 'utilizatori.creare_manuala')
        or public.profile_has_function(actor.id, 'utilizatori.invitare')
      )
      and (actor.is_developer or target.role = 'enorias')
  );
$$;

drop function public.create_profile(text, text, text, text, text, text, public.user_role);

create function public.create_profile(
  p_display_name text,
  p_display_name_lookup text,
  p_last_name text,
  p_first_name text,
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
    or not public.is_sealed_pair(p_phone, p_phone_lookup, false)
    or (p_last_name is not null and not public.is_sealed_value(p_last_name))
    or (p_first_name is not null and not public.is_sealed_value(p_first_name)) then
    raise exception 'Date personale necriptate sau invalide' using errcode = '22023';
  end if;
  perform public.assert_personal_data_sealed();

  insert into public.profiles (
    display_name, display_name_lookup, last_name, first_name, email, email_lookup, phone, phone_lookup, role, enrolled_by
  )
  values (
    p_display_name, p_display_name_lookup, p_last_name, p_first_name, p_email, p_email_lookup, p_phone, p_phone_lookup,
    p_role, v_actor.id
  )
  returning * into v_profile;

  perform public.log_user_admin('creare', v_actor.id, v_profile.id);
  return query select v_profile.id, v_profile.account_id;
end;
$$;

drop function public.create_enrollment(text, text, text, text, public.user_role);

create function public.create_enrollment(
  p_email text,
  p_email_lookup text,
  p_display_name text,
  p_display_name_lookup text,
  p_last_name text,
  p_first_name text,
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
  if not found or not public.profile_has_function(v_actor.id, 'utilizatori.invitare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_role <> 'enorias' and not v_actor.is_developer then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if not public.is_sealed_pair(p_email, p_email_lookup, true)
    or not public.is_sealed_pair(p_display_name, p_display_name_lookup, false)
    or not public.is_sealed_pair(p_phone, p_phone_lookup, false)
    or (p_last_name is not null and not public.is_sealed_value(p_last_name))
    or (p_first_name is not null and not public.is_sealed_value(p_first_name)) then
    raise exception 'Date personale necriptate sau invalide' using errcode = '22023';
  end if;
  perform public.assert_personal_data_sealed();

  insert into public.profiles (
    display_name, display_name_lookup, last_name, first_name, email, email_lookup, phone, phone_lookup, role,
    is_active, enrollment_pending, enrolled_by
  )
  values (
    p_display_name, p_display_name_lookup, p_last_name, p_first_name, p_email, p_email_lookup, p_phone, p_phone_lookup,
    p_role, false, true, v_actor.id
  )
  returning * into v_profile;

  -- Invitațiile vechi pentru aceeași adresă nu mai trebuie să poată crea un al doilea cont.
  update public.invitations i set revoked_at = now()
  where i.profile_id is null and i.email_lookup = p_email_lookup and i.accepted_at is null and i.revoked_at is null;

  perform public.log_user_admin('inrolare', v_actor.id, v_profile.id);
  return query select v_profile.id, v_profile.account_id;
end;
$$;

create or replace function public.send_enrollment_invitation(p_profile uuid, p_token_hash text, p_valid_days integer)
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

  perform public.log_user_admin('invitatie', v_actor, p_profile);
  return query select v_invitation.id, v_invitation.email, v_invitation.expires_at;
end;
$$;

-- Anunțul pentru un cont creat cu parolă inițială: adresa și numele se întorc criptate, pentru trimitere din Worker.
create function public.account_notice_target(p_profile uuid)
returns table (email text, display_name text, account_id bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.has_function('utilizatori.invitare') or not public.can_manage_enrollment(p_profile) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query
  select p.email, p.display_name, p.account_id
  from public.profiles p
  where p.id = p_profile and p.is_active and not p.enrollment_pending and p.invitation_accepted_at is null
    and p.auth_user_id is not null and public.is_sealed_pair(p.email, p.email_lookup, true);
  if not found then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
end;
$$;

create function public.record_account_notice(p_profile uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.has_function('utilizatori.invitare') or not public.can_manage_enrollment(p_profile) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  update public.profiles set account_notice_sent_at = now() where id = p_profile and is_active;
  if not found then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  perform public.log_user_admin('anunt', (select public.current_profile_id()), p_profile);
end;
$$;

drop function public.enrollments_list();

create function public.managed_users_list()
returns table (
  profile_id uuid,
  account_id bigint,
  invitation_id uuid,
  display_name text,
  last_name text,
  first_name text,
  email text,
  role public.user_role,
  is_admin boolean,
  pending boolean,
  suspended boolean,
  is_active boolean,
  has_access boolean,
  invitation_accepted_at timestamptz,
  notice_sent_at timestamptz,
  sent_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz,
  can_manage boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor public.profiles;
  v_all boolean := public.can_view_all_profiles();
begin
  select * into v_actor from public.profiles where id = (select public.current_profile_id());
  if not found or not (
    public.profile_has_function(v_actor.id, 'utilizatori.creare_manuala')
    or public.profile_has_function(v_actor.id, 'utilizatori.invitare')
  ) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query
  select p.id, p.account_id, inv.id, p.display_name, p.last_name, p.first_name, p.email, p.role, p.is_admin,
    p.enrollment_pending, p.suspended_at is not null, p.is_active, p.auth_user_id is not null,
    p.invitation_accepted_at, p.account_notice_sent_at, inv.created_at, inv.expires_at, p.created_at,
    p.id <> v_actor.id and (v_actor.is_developer or p.role = 'enorias')
  from public.profiles p
  left join lateral (
    select i.id, i.created_at, i.expires_at
    from public.invitations i
    where i.profile_id = p.id and i.accepted_at is null and i.revoked_at is null
    order by i.created_at desc
    limit 1
  ) inv on true
  where not p.is_developer
  union all
  select null::uuid, null::bigint, i.id, null::text, null::text, null::text, i.email, i.role, false, true, false, false,
    false, null::timestamptz, null::timestamptz, i.created_at, i.expires_at, i.created_at, false
  from public.invitations i
  where i.profile_id is null and i.accepted_at is null and i.revoked_at is null and i.expires_at > now()
    and (i.invited_by = v_actor.id or v_all)
  order by 18 desc
  limit 500;
end;
$$;

create or replace function public.set_account_suspended(p_profile uuid, p_suspended boolean)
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
    if found then
      perform public.log_user_admin('suspendare', (select public.current_profile_id()), p_profile);
    end if;
    update public.invitations set revoked_at = now()
    where profile_id = p_profile and accepted_at is null and revoked_at is null;
  else
    update public.profiles set suspended_at = null, is_active = not enrollment_pending
    where id = p_profile and suspended_at is not null;
    if found then
      perform public.log_user_admin('reactivare', (select public.current_profile_id()), p_profile);
    end if;
  end if;
end;
$$;

-- Șterge orice cont gestionabil (înrolat sau activ) cu datele legate; întoarce contul tehnic, pe care serverul îl
-- șterge apoi prin adaptor. Un cont care administrează membri fără acces propriu se șterge după aceștia.
create function public.delete_managed_account(p_profile uuid)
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
  if exists (
    select 1 from public.groups g
    join public.group_members m on m.group_id = g.id and m.profile_id <> g.owner_id and m.created_by_group
    join public.profiles member on member.id = m.profile_id and member.auth_user_id is null
    where g.owner_id = p_profile
  ) then
    raise exception 'Contul administrează membri fără acces propriu' using errcode = '23514';
  end if;

  perform public.log_user_admin('stergere', (select public.current_profile_id()), p_profile);
  delete from public.invitations
  where profile_id = p_profile or accepted_profile = p_profile
    or (v_target.email_lookup is not null and email_lookup = v_target.email_lookup);
  delete from public.profiles where id = p_profile;
  return v_target.auth_user_id;
end;
$$;

drop function public.delete_enrollment(uuid);

-- Profilul eliminat după eșecul creării contului tehnic nu a existat efectiv: nici în jurnal.
create or replace function public.discard_unlinked_profile(p_profile uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.profiles
  where id = p_profile and auth_user_id is null and not is_env_developer and created_at > now() - interval '1 hour';
  if found then
    delete from public.user_admin_log where target_id = p_profile;
  end if;
end;
$$;

create or replace function public.delete_profile_account(p_profile uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor public.profiles;
  v_target public.profiles;
begin
  select * into v_actor from public.profiles where id = (select public.current_profile_id());
  if not found or not public.profile_has_function(v_actor.id, 'utilizatori.stergere') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  select * into v_target from public.profiles where id = p_profile for update;
  if not found or v_target.is_developer or v_target.id = v_actor.id then
    raise exception 'Cont invalid' using errcode = '22023';
  end if;
  if not v_actor.is_developer and (
    v_target.role <> 'enorias'
    or not exists (select 1 from public.account_deletion_requests where profile_id = p_profile)
  ) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if exists (
    select 1 from public.groups g
    join public.group_members m on m.group_id = g.id and m.profile_id <> g.owner_id and m.created_by_group
    join public.profiles member on member.id = m.profile_id and member.auth_user_id is null
    where g.owner_id = p_profile
  ) then
    raise exception 'Contul administrează membri fără acces propriu' using errcode = '23514';
  end if;

  perform public.log_user_admin('stergere', v_actor.id, p_profile);
  delete from public.invitations
  where accepted_profile = p_profile or (v_target.email_lookup is not null and email_lookup = v_target.email_lookup);
  delete from public.profiles where id = p_profile;
  return v_target.auth_user_id;
end;
$$;

-- Invitația -------------------------------------------------------------------------

drop function public.invitation_status(text);

create function public.invitation_status(p_token_hash text)
returns table (
  email text,
  expires_at timestamptz,
  profile_id uuid,
  display_name text,
  last_name text,
  first_name text,
  phone text
)
language sql
stable
security definer
set search_path = ''
as $$
  select i.email, i.expires_at, i.profile_id, p.display_name, p.last_name, p.first_name, p.phone
  from public.invitations i
  left join public.profiles p on p.id = i.profile_id
  where i.token_hash = p_token_hash and i.accepted_at is null and i.revoked_at is null and i.expires_at > now()
    and (i.profile_id is null or (p.enrollment_pending and p.suspended_at is null));
$$;

drop function public.accept_invitation(text, text, text, text, text);

create function public.accept_invitation(
  p_token_hash text,
  p_display_name text,
  p_display_name_lookup text,
  p_last_name text,
  p_first_name text,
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
    or not public.is_sealed_value(p_last_name)
    or not public.is_sealed_value(p_first_name)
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
        last_name = p_last_name, first_name = p_first_name,
        phone = p_phone, phone_lookup = p_phone_lookup,
        enrollment_pending = false, is_active = true, invitation_accepted_at = now()
    where id = v_invitation.profile_id and enrollment_pending and suspended_at is null
    returning id into v_profile;
    if not found then
      raise exception 'Invitație invalidă sau expirată' using errcode = '22023';
    end if;
  else
    insert into public.profiles (
      display_name, display_name_lookup, last_name, first_name, email, email_lookup, phone, phone_lookup, role,
      invitation_accepted_at
    )
    values (
      p_display_name, p_display_name_lookup, p_last_name, p_first_name, v_invitation.email, v_invitation.email_lookup,
      p_phone, p_phone_lookup, v_invitation.role, now()
    )
    returning id into v_profile;
  end if;

  update public.invitations set accepted_at = now(), accepted_profile = v_profile where id = v_invitation.id;
  perform public.log_user_admin('acceptare', v_profile, v_profile);
  return v_profile;
end;
$$;

-- Datele personale din profil -----------------------------------------------------

-- Cu sesiunea utilizatorului: toate datele, dar identificatorii de autentificare doar cu același index (corecturi de
-- scriere, majuscule); schimbarea lor trece prin `update_profile_identity`, după verificarea parolei.
create function public.update_my_personal_data(
  p_display_name text,
  p_display_name_lookup text,
  p_last_name text,
  p_first_name text,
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
  v_target public.profiles;
begin
  select * into v_target from public.profiles where id = (select public.current_profile_id()) for update;
  if not found then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if not public.is_sealed_pair(p_display_name, p_display_name_lookup, true)
    or not public.is_sealed_value(p_last_name)
    or not public.is_sealed_value(p_first_name)
    or not public.is_sealed_pair(p_email, p_email_lookup, false)
    or not public.is_sealed_pair(p_phone, p_phone_lookup, false) then
    raise exception 'Date personale necriptate sau invalide' using errcode = '22023';
  end if;
  if p_display_name_lookup is distinct from v_target.display_name_lookup
    or p_email_lookup is distinct from v_target.email_lookup
    or p_phone_lookup is distinct from v_target.phone_lookup then
    raise exception 'Schimbarea identificatorilor cere parola curentă' using errcode = '42501';
  end if;
  update public.profiles
  set display_name = p_display_name, last_name = p_last_name, first_name = p_first_name, email = p_email, phone = p_phone
  where id = v_target.id;
end;
$$;

-- Toate datele personale, inclusiv identificatorii de autentificare. Doar server, după ce acesta a verificat
-- sesiunea titularului și parola lui curentă.
create function public.update_profile_identity(
  p_profile uuid,
  p_display_name text,
  p_display_name_lookup text,
  p_last_name text,
  p_first_name text,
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
  v_target public.profiles;
begin
  if not public.is_sealed_pair(p_display_name, p_display_name_lookup, true)
    or not public.is_sealed_value(p_last_name)
    or not public.is_sealed_value(p_first_name)
    or not public.is_sealed_pair(p_email, p_email_lookup, false)
    or not public.is_sealed_pair(p_phone, p_phone_lookup, false) then
    raise exception 'Date personale necriptate sau invalide' using errcode = '22023';
  end if;
  select * into v_target from public.profiles where id = p_profile and is_active for update;
  if not found then
    raise exception 'Cont invalid' using errcode = '22023';
  end if;
  -- Numele developerului principal vine din variabilele Workerului.
  if v_target.is_env_developer and p_display_name_lookup is distinct from v_target.display_name_lookup then
    raise exception 'Numele developerului nu se modifică din profil' using errcode = '22023';
  end if;
  if v_target.role = 'preot' and p_email_lookup is not null
    and p_email_lookup is distinct from v_target.email_lookup
    and exists (select 1 from public.mailbox_forwards f where f.address_lookup = p_email_lookup) then
    raise exception 'Adresa este deja folosită' using errcode = '23505';
  end if;

  update public.profiles
  set display_name = p_display_name, display_name_lookup = p_display_name_lookup,
      last_name = p_last_name, first_name = p_first_name,
      email = p_email, email_lookup = p_email_lookup,
      phone = p_phone, phone_lookup = p_phone_lookup
  where id = p_profile;
end;
$$;

-- Exportul datelor personale include numele de familie și prenumele -----------------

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
        'nume_familie', p.last_name,
        'prenume', p.first_name,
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
        'preot', c.display_name,
        'inceput', coalesce(s.starts_at, b.starts_at),
        'sfarsit', coalesce(s.ends_at, b.ends_at),
        'loc', b.seat_number, 'creata_la', b.created_at,
        'activa', s.id is not null, 'sesiune_stearsa_la', b.inactivated_at,
        'prezenta', case
          when a.attendee_profile_id is not null or a.attendee_name is not null then 'loc preluat de altă persoană'
          else a.status
        end,
        'notificari', (
          select coalesce(jsonb_agg(jsonb_build_object(
            'tip', n.kind, 'intarziere_minute', n.delay_minutes, 'trimisa_la', n.created_at, 'vazuta_la', n.seen_at
          ) order by n.created_at), '[]'::jsonb)
          from public.confession_notices n where n.booking_id = b.id
        )
      ) order by coalesce(s.starts_at, b.starts_at)), '[]'::jsonb)
      from public.confession_bookings b
      left join public.confession_slots s on s.id = b.slot_id
      left join public.confession_priests c on c.priest_key = coalesce(s.priest_key, b.priest_key)
      left join public.confession_attendance a on a.booking_id = b.id
      where b.profile_id = p_profile
    ),
    'prezente_spovedanie_in_locul_altcuiva', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'preot', c.display_name, 'inceput', s.starts_at, 'sfarsit', s.ends_at,
        'loc', a.seat_number, 'stare', a.status, 'consemnata_la', a.marked_at
      ) order by s.starts_at), '[]'::jsonb)
      from public.confession_attendance a
      join public.confession_slots s on s.id = a.slot_id
      join public.confession_priests c on c.priest_key = s.priest_key
      where a.attendee_profile_id = p_profile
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

-- Privilegii --------------------------------------------------------------------------

revoke execute on function
  public.log_user_admin(text, uuid, uuid),
  public.user_admin_log_list(integer),
  public.create_profile(text, text, text, text, text, text, text, text, public.user_role),
  public.create_enrollment(text, text, text, text, text, text, text, text, public.user_role),
  public.account_notice_target(uuid),
  public.record_account_notice(uuid),
  public.managed_users_list(),
  public.delete_managed_account(uuid),
  public.invitation_status(text),
  public.accept_invitation(text, text, text, text, text, text, text),
  public.update_my_personal_data(text, text, text, text, text, text, text, text),
  public.update_profile_identity(uuid, text, text, text, text, text, text, text, text)
from public, anon, authenticated;

grant execute on function
  public.user_admin_log_list(integer),
  public.create_profile(text, text, text, text, text, text, text, text, public.user_role),
  public.create_enrollment(text, text, text, text, text, text, text, text, public.user_role),
  public.account_notice_target(uuid),
  public.record_account_notice(uuid),
  public.managed_users_list(),
  public.delete_managed_account(uuid),
  public.update_my_personal_data(text, text, text, text, text, text, text, text)
to authenticated;

grant execute on function
  public.invitation_status(text),
  public.accept_invitation(text, text, text, text, text, text, text),
  public.update_profile_identity(uuid, text, text, text, text, text, text, text, text)
to service_role;
