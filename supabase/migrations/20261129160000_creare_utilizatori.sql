-- Crearea utilizatorilor: manual (de către developer sau moderatori cu `utilizatori.creare_manuala`)
-- și prin invitație pe e-mail (`utilizatori.invitare`). Contul tehnic de autentificare este creat
-- de server prin adaptor, după crearea profilului.

-- Creare manuală ------------------------------------------------------------

create function public.create_profile(
  p_display_name text,
  p_email text,
  p_phone text,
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
  -- Rolul de preot este ales doar de developer.
  if p_role <> 'enorias' and not v_actor.is_developer then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;

  insert into public.profiles (display_name, email, phone, role)
  values (btrim(p_display_name), nullif(lower(btrim(p_email)), ''), nullif(btrim(p_phone), ''), p_role)
  returning * into v_profile;

  return query select v_profile.id, v_profile.account_id;
end;
$$;

-- Elimină un profil creat recent care nu a primit cont tehnic (crearea contului a eșuat). Doar server.
create function public.discard_unlinked_profile(p_profile uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.profiles
  where id = p_profile and auth_user_id is null and not is_env_developer and created_at > now() - interval '1 hour';
$$;

-- Invitații ----------------------------------------------------------------

create table public.invitations (
  id uuid primary key default gen_random_uuid(),
  email text not null check (email = lower(email) and email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
  -- Hash SHA-256 al tokenului din link; tokenul nu se stochează.
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  role public.user_role not null default 'enorias',
  invited_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  accepted_at timestamptz,
  accepted_profile uuid references public.profiles (id) on delete set null,
  revoked_at timestamptz
);

create index invitations_email_idx on public.invitations (email);

create function public.create_invitation(p_email text, p_token_hash text, p_role public.user_role, p_valid_days integer)
returns table (invitation_id uuid, expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor public.profiles;
  v_email text := lower(btrim(p_email));
  v_invitation public.invitations;
begin
  select * into v_actor from public.profiles where id = (select public.current_profile_id());
  if not found or not public.profile_has_function(v_actor.id, 'utilizatori.invitare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_role <> 'enorias' and not v_actor.is_developer then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_valid_days not between 1 and 30 then
    raise exception 'Durată invalidă' using errcode = '22023';
  end if;
  if exists (select 1 from public.profiles where email = v_email) then
    raise exception 'E-mailul este deja folosit' using errcode = '23505';
  end if;

  -- O singură invitație activă pe adresă: cele anterioare sunt revocate.
  update public.invitations i
  set revoked_at = now()
  where i.email = v_email and i.accepted_at is null and i.revoked_at is null;

  insert into public.invitations (email, token_hash, role, invited_by, expires_at)
  values (v_email, p_token_hash, p_role, v_actor.id, now() + make_interval(days => p_valid_days))
  returning * into v_invitation;

  return query select v_invitation.id, v_invitation.expires_at;
end;
$$;

create function public.revoke_invitation(p_invitation uuid)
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
  where id = p_invitation and accepted_at is null and revoked_at is null;
end;
$$;

-- Starea unei invitații după token, pentru pagina publică de acceptare. Doar server.
create function public.invitation_status(p_token_hash text)
returns table (email text, expires_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select i.email, i.expires_at from public.invitations i
  where i.token_hash = p_token_hash and i.accepted_at is null and i.revoked_at is null and i.expires_at > now();
$$;

create function public.accept_invitation(p_token_hash text, p_display_name text, p_phone text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invitation public.invitations;
  v_profile uuid;
begin
  select * into v_invitation from public.invitations
  where token_hash = p_token_hash and accepted_at is null and revoked_at is null and expires_at > now()
  for update;
  if not found then
    raise exception 'Invitație invalidă sau expirată' using errcode = '22023';
  end if;

  insert into public.profiles (display_name, email, phone, role)
  values (btrim(p_display_name), v_invitation.email, nullif(btrim(p_phone), ''), v_invitation.role)
  returning id into v_profile;

  update public.invitations set accepted_at = now(), accepted_profile = v_profile where id = v_invitation.id;
  return v_profile;
end;
$$;

-- Anulează acceptarea dacă nu s-a putut crea contul tehnic, ca invitația să poată fi refolosită. Doar server.
create function public.rollback_invitation_acceptance(p_profile uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.invitations set accepted_at = null, accepted_profile = null
  where accepted_profile = p_profile;
  perform public.discard_unlinked_profile(p_profile);
end;
$$;

alter table public.invitations enable row level security;
revoke all on public.invitations from anon, authenticated;
grant select (id, email, role, invited_by, created_at, expires_at, accepted_at, revoked_at)
  on public.invitations to authenticated;

create policy invitations_select on public.invitations
for select to authenticated
using (public.has_function('utilizatori.invitare'));

revoke execute on function
  public.create_profile(text, text, text, public.user_role),
  public.discard_unlinked_profile(uuid),
  public.create_invitation(text, text, public.user_role, integer),
  public.revoke_invitation(uuid),
  public.invitation_status(text),
  public.accept_invitation(text, text, text),
  public.rollback_invitation_acceptance(uuid)
from public, anon, authenticated;

grant execute on function
  public.create_profile(text, text, text, public.user_role),
  public.create_invitation(text, text, public.user_role, integer),
  public.revoke_invitation(uuid)
to authenticated;

grant execute on function
  public.discard_unlinked_profile(uuid),
  public.invitation_status(text),
  public.accept_invitation(text, text, text),
  public.rollback_invitation_acceptance(uuid)
to service_role;
