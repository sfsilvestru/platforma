-- 1) Unicitatea numelor de grup ignoră și diacriticele: indexurile vechi se recalculează din consola developer.
-- 2) Redenumirea familiilor/grupurilor de către administratorii lor sau de către managerii globali (fără aprobare).
-- 3) Editarea datelor unui utilizator din lista de administrare; non-developerii văd și modifică doar enoriași.
-- 4) Ștergerea contului de către enoriaș: cont inactiv 30 de zile (numele rămân rezervate), reactivabil doar de developer,
--    apoi șters definitiv de sarcina programată a Workerului.

update public.groups set name_lookup = null where name_lookup is not null;

create function public.assert_group_name_free(p_name text, p_name_lookup text, p_group uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_sealed_pair(p_name, p_name_lookup, true) then
    raise exception 'Nume invalid' using errcode = '22023';
  end if;
  if exists (select 1 from public.groups where name_lookup = p_name_lookup and id is distinct from p_group) then
    raise exception 'Există deja o familie sau un grup social cu acest nume' using errcode = 'GN001';
  end if;
end;
$$;
revoke execute on function public.assert_group_name_free(text, text, uuid) from public, anon, authenticated;

create function public.rename_group(p_group uuid, p_name text, p_name_lookup text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.group_is_admin(p_group, (select public.current_profile_id())) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  perform public.assert_group_name_free(p_name, p_name_lookup, p_group);
  update public.groups set name = p_name, name_lookup = p_name_lookup where id = p_group;
end;
$$;

create function public.group_management_rename_group(p_group uuid, p_name text, p_name_lookup text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.has_function('grupuri.gestionare') then raise exception 'Neautorizat' using errcode = '42501'; end if;
  perform public.assert_group_name_free(p_name, p_name_lookup, p_group);
  update public.groups set name = p_name, name_lookup = p_name_lookup where id = p_group;
  if not found then raise exception 'Grup inexistent' using errcode = '22023'; end if;
end;
$$;

revoke execute on function public.rename_group(uuid, text, text), public.group_management_rename_group(uuid, text, text)
from public, anon, authenticated;
grant execute on function public.rename_group(uuid, text, text), public.group_management_rename_group(uuid, text, text)
to authenticated;

-- Jurnal: acțiuni noi.
alter table public.user_admin_log drop constraint user_admin_log_action_check;
alter table public.user_admin_log add constraint user_admin_log_action_check check (
  action in ('creare', 'inrolare', 'invitatie', 'anunt', 'acceptare', 'suspendare', 'reactivare', 'stergere',
    'modificare', 'autostergere')
);

alter table public.profiles add column self_deleted_at timestamptz;

drop function public.managed_users_list();
create function public.managed_users_list()
returns table (
  profile_id uuid,
  account_id bigint,
  invitation_id uuid,
  display_name text,
  last_name text,
  first_name text,
  email text,
  phone text,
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
  select p.id, p.account_id, inv.id, p.display_name, p.last_name, p.first_name, p.email, p.phone, p.role, p.is_admin,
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
  where not p.is_developer and p.self_deleted_at is null and (v_actor.is_developer or p.role = 'enorias')
  union all
  select null::uuid, null::bigint, i.id, null::text, null::text, null::text, i.email, null::text, i.role, false, true, false, false,
    false, null::timestamptz, null::timestamptz, i.created_at, i.expires_at, i.created_at, false
  from public.invitations i
  where i.profile_id is null and i.accepted_at is null and i.revoked_at is null and i.expires_at > now()
    and (i.invited_by = v_actor.id or v_all) and (v_actor.is_developer or i.role = 'enorias')
  order by 19 desc
  limit 500;
end;
$$;
revoke execute on function public.managed_users_list() from public, anon, authenticated;
grant execute on function public.managed_users_list() to authenticated;

create function public.managed_update_profile(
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
  v_actor public.profiles;
  v_target public.profiles;
begin
  select * into v_actor from public.profiles where id = (select public.current_profile_id());
  if not found or not (
    public.profile_has_function(v_actor.id, 'utilizatori.creare_manuala')
    or public.profile_has_function(v_actor.id, 'utilizatori.invitare')
  ) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if not public.is_sealed_pair(p_display_name, p_display_name_lookup, false)
    or (p_last_name is not null and not public.is_sealed_value(p_last_name))
    or (p_first_name is not null and not public.is_sealed_value(p_first_name))
    or not public.is_sealed_pair(p_email, p_email_lookup, false)
    or not public.is_sealed_pair(p_phone, p_phone_lookup, false) then
    raise exception 'Date personale necriptate sau invalide' using errcode = '22023';
  end if;
  select * into v_target from public.profiles where id = p_profile for update;
  if not found or v_target.is_developer or v_target.id = v_actor.id or v_target.self_deleted_at is not null then
    raise exception 'Cont invalid' using errcode = '22023';
  end if;
  if not v_actor.is_developer and v_target.role <> 'enorias' then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if v_target.enrollment_pending and p_email_lookup is null then
    raise exception 'Înrolarea cere o adresă de e-mail' using errcode = '22023';
  end if;
  if not v_target.enrollment_pending and p_display_name_lookup is null then
    raise exception 'Numele vizual este obligatoriu' using errcode = '22023';
  end if;
  if v_target.role = 'preot' and p_email_lookup is not null
    and p_email_lookup is distinct from v_target.email_lookup
    and exists (select 1 from public.mailbox_forwards f where f.address_lookup = p_email_lookup) then
    raise exception 'Adresa este deja folosită' using errcode = '23505';
  end if;
  perform public.assert_personal_data_sealed();
  update public.profiles
  set display_name = p_display_name, display_name_lookup = p_display_name_lookup,
      last_name = p_last_name, first_name = p_first_name,
      email = p_email, email_lookup = p_email_lookup,
      phone = p_phone, phone_lookup = p_phone_lookup
  where id = p_profile;
  perform public.log_user_admin('modificare', v_actor.id, p_profile);
end;
$$;
revoke execute on function public.managed_update_profile(uuid, text, text, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.managed_update_profile(uuid, text, text, text, text, text, text, text, text) to authenticated;

create function public.developer_function_holders(p_keys text[])
returns table (profile_id uuid, function_key text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.profiles p where p.id = (select public.current_profile_id()) and p.is_developer) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query select uf.user_id, uf.function_key from public.user_functions uf where uf.function_key = any(p_keys);
end;
$$;
revoke execute on function public.developer_function_holders(text[]) from public, anon, authenticated;
grant execute on function public.developer_function_holders(text[]) to authenticated;

-- Ștergerea contului de către enoriaș (sau de reprezentant, pentru un membru fără acces propriu).
create function public.delete_own_account(p_profile uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_target public.profiles;
begin
  if not public.can_exercise_data_rights(p_profile) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  select * into v_target from public.profiles where id = p_profile for update;
  if not found or v_target.is_developer or v_target.role <> 'enorias' or v_target.self_deleted_at is not null then
    raise exception 'Cont invalid' using errcode = '22023';
  end if;
  update public.profiles set self_deleted_at = now(), is_active = false where id = p_profile;
  update public.invitations set revoked_at = now()
  where profile_id = p_profile and accepted_at is null and revoked_at is null;
  delete from public.account_deletion_requests where profile_id = p_profile;
  perform public.log_user_admin('autostergere', (select public.current_profile_id()), p_profile);
end;
$$;
revoke execute on function public.delete_own_account(uuid) from public, anon, authenticated;
grant execute on function public.delete_own_account(uuid) to authenticated;

create function public.developer_deleted_accounts()
returns table (
  profile_id uuid,
  account_id bigint,
  display_name text,
  has_own_access boolean,
  deleted_at timestamptz,
  purge_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.profiles p where p.id = (select public.current_profile_id()) and p.is_developer) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query
  select p.id, p.account_id, p.display_name, p.auth_user_id is not null, p.self_deleted_at, p.self_deleted_at + interval '30 days'
  from public.profiles p where p.self_deleted_at is not null
  order by p.self_deleted_at desc;
end;
$$;

create function public.developer_reactivate_account(p_profile uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
begin
  if not exists (select 1 from public.profiles p where p.id = v_actor and p.is_developer) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  update public.profiles set self_deleted_at = null, is_active = true where id = p_profile and self_deleted_at is not null;
  if not found then raise exception 'Cont invalid' using errcode = '22023'; end if;
  perform public.log_user_admin('reactivare', v_actor, p_profile);
end;
$$;

-- Ștergerea definitivă a unui cont șters de utilizator; întoarce contul tehnic de eliminat prin adaptor.
create function public.purge_deleted_profile(p_profile uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_target public.profiles;
  v_group uuid;
  v_successor uuid;
begin
  select * into v_target from public.profiles where id = p_profile and self_deleted_at is not null for update;
  if not found then return null; end if;
  for v_group in select g.id from public.groups g where g.owner_id = p_profile for update loop
    select m.profile_id into v_successor from public.group_members m
    join public.profiles p on p.id = m.profile_id and p.is_active and p.role in ('enorias', 'preot')
    where m.group_id = v_group and m.profile_id <> p_profile and m.is_admin
      and m.consented_at is not null and m.approved_at is not null
    order by m.added_at limit 1;
    if found then update public.groups set owner_id = v_successor where id = v_group;
    else delete from public.groups where id = v_group; end if;
  end loop;
  delete from public.invitations
  where accepted_profile = p_profile or (v_target.email_lookup is not null and email_lookup = v_target.email_lookup);
  delete from public.profiles where id = p_profile;
  return v_target.auth_user_id;
end;
$$;
revoke execute on function public.purge_deleted_profile(uuid) from public, anon, authenticated;

create function public.developer_purge_deleted_account(p_profile uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
begin
  if not exists (select 1 from public.profiles p where p.id = v_actor and p.is_developer) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profiles where id = p_profile and self_deleted_at is not null) then
    raise exception 'Cont invalid' using errcode = '22023';
  end if;
  perform public.log_user_admin('stergere', v_actor, p_profile);
  return public.purge_deleted_profile(p_profile);
end;
$$;

create function public.purge_self_deleted_accounts(p_limit integer)
returns table (auth_user_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_profile uuid;
  v_auth uuid;
begin
  for v_profile in
    select p.id from public.profiles p
    where p.self_deleted_at < now() - interval '30 days'
    order by p.self_deleted_at limit greatest(1, least(coalesce(p_limit, 20), 100))
  loop
    v_auth := public.purge_deleted_profile(v_profile);
    if v_auth is not null then
      auth_user_id := v_auth;
      return next;
    end if;
  end loop;
end;
$$;

revoke execute on function public.developer_deleted_accounts(), public.developer_reactivate_account(uuid),
  public.developer_purge_deleted_account(uuid), public.purge_self_deleted_accounts(integer)
from public, anon, authenticated;
grant execute on function public.developer_deleted_accounts(), public.developer_reactivate_account(uuid),
  public.developer_purge_deleted_account(uuid)
to authenticated;
grant execute on function public.purge_self_deleted_accounts(integer) to service_role;

-- Cererile vechi de ștergere ale enoriașilor devin conturi șterse (30 de zile, reactivabile de developer).
update public.profiles p set self_deleted_at = r.requested_at, is_active = false
from public.account_deletion_requests r
where r.profile_id = p.id and not p.is_developer and p.role = 'enorias';
delete from public.account_deletion_requests r using public.profiles p
where p.id = r.profile_id and p.self_deleted_at is not null;
