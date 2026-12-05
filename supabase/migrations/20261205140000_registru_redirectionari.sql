-- Corespondența: corecturi și registrul adreselor de redirecționare.
-- * Supabase respinge prin pg-safeupdate (cereri PostgREST) orice UPDATE fără WHERE, inclusiv în funcții: setările
--   (tabel cu un singur rând) se actualizează explicit după cheie.
-- * Registrul adreselor de redirecționare (consola developer): adresele căsuței comune și adresele private ale preoților,
--   cu stare efectivă. Dezactivarea de către developer are prioritate: adresa (după index) rămâne blocată chiar dacă
--   titularul o elimină și o adaugă din nou sau Cloudflare o raportează verificată; doar developerul o reactivează.
-- * Preotul își alege o singură dată adresa personală (numepreot@domeniu); developerul o poate modifica.

-- Setări ---------------------------------------------------------------------------------------------------------------

create or replace function public.mail_admin_save_settings(p_domain text, p_relay_local text, p_inbound_enabled boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.mail_assert_developer();
  if p_inbound_enabled is null or (p_inbound_enabled and p_domain is null) then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  update public.mail_settings
  set domain = p_domain, relay_local = p_relay_local, inbound_enabled = p_inbound_enabled,
      updated_by = (select public.current_profile_id()), updated_at = now()
  where id;
end;
$$;

create or replace function public.mail_admin_save_adapters(p_forward_mode text, p_storage_primary text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.mail_assert_developer();
  if (p_forward_mode is not null and p_forward_mode not in ('platforma', 'direct'))
    or (p_storage_primary is not null and not starts_with(p_storage_primary, 'mail_storage.')) then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  update public.mail_settings
  set forward_mode = coalesce(p_forward_mode, forward_mode),
      storage_primary = coalesce(p_storage_primary, storage_primary),
      updated_by = (select public.current_profile_id()),
      updated_at = now()
  where id;
end;
$$;

-- Adrese dezactivate de developer --------------------------------------------------------------------------------------

create table public.mail_forward_blocks (
  address_lookup text primary key check (address_lookup ~ '^[0-9a-f]{64}$'),
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);

alter table public.mail_forward_blocks enable row level security;
revoke all on public.mail_forward_blocks from anon, authenticated;

create function public.mail_forward_blocked(p_lookup text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.mail_forward_blocks b where b.address_lookup = p_lookup);
$$;

-- Registrul: adresele căsuțelor comune (sursa: cine le-a adăugat) și adresele private ale preoților.
create function public.mail_admin_forward_registry()
returns table (
  source public.mailbox_kind,
  mailbox_id uuid,
  forward_id uuid,
  address text,
  owner_name text,
  owner_account_id bigint,
  added_by_developer boolean,
  owner_enabled boolean,
  verified boolean,
  blocked boolean,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform public.mail_assert_developer();
  return query
  select m.kind, m.id, f.id, f.address, p.display_name, p.account_id,
    coalesce(public.profile_has_function(f.added_by, 'dezvoltator.corespondenta'), false),
    true, f.verified, public.mail_forward_blocked(f.address_lookup), f.created_at
  from public.mailbox_forwards f
  join public.mailboxes m on m.id = f.mailbox_id
  left join public.profiles p on p.id = f.added_by
  union all
  select m.kind, m.id, null, m.forward_address, p.display_name, p.account_id,
    false, m.forward_enabled, m.forward_verified, public.mail_forward_blocked(m.forward_lookup), m.updated_at
  from public.mailboxes m
  join public.profiles p on p.id = m.owner_profile_id
  where m.kind = 'preot' and m.forward_address is not null
  order by 1, 11;
end;
$$;

-- Activare (confirmă adresa și ridică blocarea) sau dezactivare (blocare prioritară). `p_forward` identifică o adresă a
-- căsuței comune; fără el, adresa privată a căsuței preotului `p_mailbox`.
create function public.mail_admin_set_forward_state(p_mailbox uuid, p_forward uuid, p_active boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_lookup text;
begin
  perform public.mail_assert_developer();
  if p_active is null or (p_mailbox is null and p_forward is null) then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  if p_forward is not null then
    select address_lookup into v_lookup from public.mailbox_forwards where id = p_forward;
    if p_active then
      update public.mailbox_forwards set verified = true where id = p_forward;
    end if;
  else
    select forward_lookup into v_lookup from public.mailboxes where id = p_mailbox and kind = 'preot';
    if p_active then
      update public.mailboxes set forward_verified = true, updated_at = now()
      where id = p_mailbox and forward_lookup is not null;
    end if;
  end if;
  if v_lookup is null then
    raise exception 'Adresă inexistentă' using errcode = '22023';
  end if;
  if p_active then
    delete from public.mail_forward_blocks where address_lookup = v_lookup;
  else
    insert into public.mail_forward_blocks (address_lookup, created_by)
    values (v_lookup, (select public.current_profile_id()))
    on conflict (address_lookup) do nothing;
  end if;
end;
$$;

-- Developerul care elimină o adresă o elimină complet (inclusiv blocarea); ceilalți membri nu pot ocoli blocarea.
create or replace function public.mail_remove_forward(p_forward uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_mailbox uuid;
  v_lookup text;
begin
  select mailbox_id, address_lookup into v_mailbox, v_lookup from public.mailbox_forwards where id = p_forward;
  if v_mailbox is null or not public.mail_can_manage_forwards(v_actor, v_mailbox) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  delete from public.mailbox_forwards where id = p_forward;
  if public.profile_has_function(v_actor, 'dezvoltator.corespondenta') then
    delete from public.mail_forward_blocks where address_lookup = v_lookup;
  end if;
end;
$$;

-- Membrii căsuței comune văd adresele blocate ca neconfirmate.
create or replace function public.mail_forwards_list(p_mailbox uuid)
returns table (forward_id uuid, address text, verified boolean, created_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if not public.mail_can_manage_forwards((select public.current_profile_id()), p_mailbox) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query
  select f.id, f.address, f.verified and not public.mail_forward_blocked(f.address_lookup), f.created_at
  from public.mailbox_forwards f
  where f.mailbox_id = p_mailbox order by f.created_at;
end;
$$;

create or replace function public.mail_inbound_route(p_local_lookup text, p_sender_lookup text)
returns table (
  mailbox_id uuid,
  kind public.mailbox_kind,
  forward_addresses text[],
  contact_status public.mail_contact_status
)
language sql
stable
security definer
set search_path = ''
as $$
  select m.id, m.kind,
    case
      when m.kind = 'preot' then
        case when m.forward_enabled and m.forward_verified and not public.mail_forward_blocked(m.forward_lookup)
          then array[m.forward_address] else array[]::text[] end
      else coalesce((
        select array_agg(f.address order by f.created_at) from public.mailbox_forwards f
        where f.mailbox_id = m.id and f.verified and not public.mail_forward_blocked(f.address_lookup)
      ), array[]::text[])
    end,
    (select c.status from public.mail_contacts c
     where c.mailbox_id = m.id and c.profile_id is null and c.email_lookup = p_sender_lookup)
  from public.mailboxes m
  cross join public.mail_settings s
  where s.inbound_enabled and m.is_active and m.kind <> 'intern' and m.local_lookup = p_local_lookup;
$$;

create or replace function public.mail_relay_sender(p_forward_lookup text)
returns table (
  mailbox_id uuid,
  kind public.mailbox_kind,
  owner_profile_id uuid,
  owner_name text,
  mailbox_name text,
  local_part text
)
language sql
stable
security definer
set search_path = ''
as $$
  select m.id, m.kind, m.owner_profile_id, p.display_name, m.name, m.local_part
  from public.mailboxes m
  join public.profiles p on p.id = m.owner_profile_id and p.is_active
  cross join public.mail_settings s
  where s.inbound_enabled and m.kind = 'preot' and m.is_active and m.forward_verified and m.forward_lookup = p_forward_lookup
    and not public.mail_forward_blocked(p_forward_lookup)
  union all
  select m.id, m.kind, null, null, m.name, m.local_part
  from public.mailbox_forwards f
  join public.mailboxes m on m.id = f.mailbox_id
  cross join public.mail_settings s
  where s.inbound_enabled and m.kind = 'parohie' and m.is_active and f.verified and f.address_lookup = p_forward_lookup
    and not public.mail_forward_blocked(p_forward_lookup);
$$;

-- Preotul vede adresa privată blocată ca neconfirmată.
create or replace function public.mail_my_mailboxes()
returns table (
  mailbox_id uuid,
  kind public.mailbox_kind,
  name text,
  local_part text,
  owner_name text,
  owner_account_id bigint,
  is_owner boolean,
  forward_enabled boolean,
  forward_address text,
  forward_verified boolean,
  unread bigint,
  can_send_external boolean,
  can_broadcast boolean,
  domain text,
  relay_address text
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_actor uuid := (select public.current_profile_id());
begin
  if v_actor is null or not public.has_function('corespondenta.mesaje') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if not exists (select 1 from public.mailboxes where owner_profile_id = v_actor and kind in ('preot', 'intern')) then
    perform public.mail_internal_mailbox(v_actor);
  end if;

  return query
  select m.id, m.kind, m.name, m.local_part, p.display_name, p.account_id,
    m.owner_profile_id = v_actor,
    case when m.owner_profile_id = v_actor then m.forward_enabled else false end,
    case when m.owner_profile_id = v_actor then m.forward_address end,
    case when m.owner_profile_id = v_actor
      then m.forward_verified and not public.mail_forward_blocked(m.forward_lookup) else false end,
    (select count(*) from public.mail_messages x where x.mailbox_id = m.id and x.folder = 'inbox' and x.read_at is null),
    m.kind <> 'intern' and s.domain is not null,
    m.kind <> 'intern' and public.has_function('corespondenta.anunturi'),
    s.domain,
    case when m.kind = 'preot' and m.owner_profile_id = v_actor and s.inbound_enabled and s.domain is not null
      then s.relay_local || '@' || s.domain end
  from public.mailboxes m
  left join public.profiles p on p.id = m.owner_profile_id
  cross join public.mail_settings s
  where m.is_active and public.mail_profile_can_access(v_actor, m.id)
  order by case m.kind when 'preot' then 0 when 'parohie' then 1 else 2 end, m.created_at;
end;
$$;

-- Adresa personală a preotului -----------------------------------------------------------------------------------------

-- Preotul (rol activ, cu acces la corespondență) fără căsuță personală își poate alege adresa, după configurarea domeniului.
create function public.mail_address_claim_info()
returns table (can_claim boolean, domain text, relay_local text)
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
      p.role = 'preot' and p.is_active and public.has_function('corespondenta.mesaje') and s.domain is not null
      and not exists (select 1 from public.mailboxes m where m.owner_profile_id = p.id and m.kind = 'preot'),
      false),
    s.domain, s.relay_local
  from public.mail_settings s
  left join public.profiles p on p.id = (select public.current_profile_id());
$$;

create function public.mail_claim_address(p_local_part text, p_local_lookup text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if not coalesce((select i.can_claim from public.mail_address_claim_info() i), false) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if not public.is_sealed_pair(p_local_part, p_local_lookup, true) then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  insert into public.mailboxes (kind, owner_profile_id, local_part, local_lookup)
  values ('preot', (select public.current_profile_id()), p_local_part, p_local_lookup)
  returning id into v_id;
  return v_id;
end;
$$;

create function public.mail_admin_set_address(p_mailbox uuid, p_local_part text, p_local_lookup text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.mail_assert_developer();
  if not public.is_sealed_pair(p_local_part, p_local_lookup, true) then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  update public.mailboxes set local_part = p_local_part, local_lookup = p_local_lookup, updated_at = now()
  where id = p_mailbox and kind <> 'intern';
  if not found then
    raise exception 'Căsuță inexistentă' using errcode = '22023';
  end if;
end;
$$;

-- Drepturi -------------------------------------------------------------------------------------------------------------

revoke execute on function
  public.mail_forward_blocked(text),
  public.mail_admin_forward_registry(),
  public.mail_admin_set_forward_state(uuid, uuid, boolean),
  public.mail_address_claim_info(),
  public.mail_claim_address(text, text),
  public.mail_admin_set_address(uuid, text, text)
from public, anon, authenticated;

grant execute on function
  public.mail_admin_forward_registry(),
  public.mail_admin_set_forward_state(uuid, uuid, boolean),
  public.mail_address_claim_info(),
  public.mail_claim_address(text, text),
  public.mail_admin_set_address(uuid, text, text)
to authenticated;
