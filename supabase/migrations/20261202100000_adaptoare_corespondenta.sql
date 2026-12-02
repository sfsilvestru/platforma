-- Adaptoarele corespondenței (consola developer → Corespondență) și redirecționarea prin platformă.
-- * Trimiterea: un singur furnizor `email.*` activ (activarea unuia îi oprește pe ceilalți).
-- * DNS / Email Routing: adaptorul Cloudflare (`mail_dns.cloudflare`), opțional, pentru configurarea rutării și a
--   destinațiilor verificate, necesare doar redirecționării directe.
-- * Stocarea originalelor .eml: adaptoare `mail_storage.*`; unul este principal (mesajele noi), celelalte active rămân
--   disponibile pentru citirea și ștergerea mesajelor vechi.
-- * Redirecționarea mesajelor primite: implicit prin platformă (furnizorul de trimitere, de la adresa de redirecționare,
--   ex. platforma@), către adresa privată a preotului sau către adresele căsuței comune (mai multe, diferite de adresele
--   personale ale preoților). Din aceste adrese se poate răspunde prin adresa de redirecționare: mesajul pleacă în numele
--   căsuței preotului, respectiv al căsuței comune.

-- Integrări noi -------------------------------------------------------------------------------------------------------

alter table public.integration_configs drop constraint integration_configs_key_check;
alter table public.integration_configs add constraint integration_configs_key_check check (key in (
  'oauth.google', 'oauth.facebook', 'email.brevo', 'email.cloudflare', 'storage.cloudinary', 'storage.r2',
  'mail_dns.cloudflare', 'mail_storage.r2_binding', 'mail_storage.r2', 'mail_storage.s3'
));

-- Bindingul R2 al Workerului (`MAIL_STORAGE`) nu are setări și rămâne activ, ca până acum.
insert into public.integration_configs (key, enabled) values
  ('mail_dns.cloudflare', false),
  ('mail_storage.r2_binding', true),
  ('mail_storage.r2', false),
  ('mail_storage.s3', false);

-- Un singur furnizor de trimitere activ: se păstrează cel folosit până acum (salvat cel mai recent).
update public.integration_configs c
set enabled = false
where c.key like 'email.%' and c.enabled and c.key <> (
  select x.key from public.integration_configs x
  where x.key like 'email.%' and x.enabled and x.encrypted_config is not null
  order by x.updated_at desc limit 1
);

create function public.integration_without_config(p_key text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_key = 'mail_storage.r2_binding', false);
$$;

create or replace function public.developer_integration_configs()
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
  select c.key, c.enabled, c.encrypted_config is not null or public.integration_without_config(c.key), c.updated_at
  from public.integration_configs c
  order by c.key;
end;
$$;

create or replace function public.set_integration_config(p_key text, p_enabled boolean, p_encrypted_config text)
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
  if p_key is null
    or p_enabled is null
    or (p_encrypted_config is not null and (
      char_length(p_encrypted_config) > 16384
      or p_encrypted_config !~ '^v1\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+$'
    ))
    or (p_enabled and p_encrypted_config is null and not public.integration_without_config(p_key)) then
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
  if p_enabled and p_key like 'email.%' then
    update public.integration_configs set enabled = false, updated_at = now()
    where key like 'email.%' and key <> p_key and enabled;
  end if;
end;
$$;

create or replace function public.set_integration_enabled(p_key text, p_enabled boolean)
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
  if p_key is null or p_enabled is null then
    raise exception 'Configurare invalidă' using errcode = '22023';
  end if;
  update public.integration_configs
  set enabled = p_enabled,
      updated_by = (select public.current_profile_id()),
      updated_at = now()
  where key = p_key and (not p_enabled or encrypted_config is not null or public.integration_without_config(key));
  if not found then
    raise exception 'Integrarea trebuie configurată înainte de activare' using errcode = '22023';
  end if;
  if p_enabled and p_key like 'email.%' then
    update public.integration_configs set enabled = false, updated_at = now()
    where key like 'email.%' and key <> p_key and enabled;
  end if;
end;
$$;

-- Setări: modul de redirecționare și stocarea principală -------------------------------------------------------------

alter table public.mail_settings
  add column forward_mode text not null default 'platforma' check (forward_mode in ('platforma', 'direct')),
  add column storage_primary text references public.integration_configs (key)
    check (storage_primary is null or starts_with(storage_primary, 'mail_storage.'));

update public.mail_settings set storage_primary = 'mail_storage.r2_binding';

drop function public.mail_admin_settings();
create function public.mail_admin_settings()
returns table (
  domain text,
  relay_local text,
  inbound_enabled boolean,
  forward_mode text,
  storage_primary text,
  updated_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform public.mail_assert_developer();
  return query select s.domain, s.relay_local, s.inbound_enabled, s.forward_mode, s.storage_primary, s.updated_at
  from public.mail_settings s;
end;
$$;

-- Valorile `null` păstrează setarea existentă.
create function public.mail_admin_save_adapters(p_forward_mode text, p_storage_primary text)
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
      updated_at = now();
end;
$$;

drop function public.mail_inbound_settings();
create function public.mail_inbound_settings()
returns table (domain text, relay_local text, inbound_enabled boolean, forward_mode text)
language sql
stable
security definer
set search_path = ''
as $$
  select s.domain, s.relay_local, s.inbound_enabled, s.forward_mode from public.mail_settings s;
$$;

-- Adaptoarele de stocare active, cu cel principal primul (pentru server: configurația este criptată cu cheia Workerului).
create function public.mail_storage_adapters()
returns table (key text, encrypted_config text, is_primary boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select c.key, c.encrypted_config, c.key = s.storage_primary
  from public.integration_configs c
  cross join public.mail_settings s
  where starts_with(c.key, 'mail_storage.') and c.enabled
    and (c.encrypted_config is not null or public.integration_without_config(c.key))
  order by c.key = s.storage_primary desc, c.key;
$$;

-- Redirecționările căsuței comune -------------------------------------------------------------------------------------

create table public.mailbox_forwards (
  id uuid primary key default gen_random_uuid(),
  mailbox_id uuid not null references public.mailboxes (id) on delete cascade,
  address text not null,
  address_lookup text not null,
  -- Confirmată de developer (sau verificată în Cloudflare Email Routing, pentru redirecționarea directă).
  verified boolean not null default false,
  added_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint mailbox_forwards_address check (public.is_sealed_pair(address, address_lookup, true))
);

create unique index mailbox_forwards_lookup_key on public.mailbox_forwards (address_lookup);
create index mailbox_forwards_mailbox_idx on public.mailbox_forwards (mailbox_id);

alter table public.mailbox_forwards enable row level security;
revoke all on public.mailbox_forwards from anon, authenticated;

create function public.mail_can_manage_forwards(p_actor uuid, p_mailbox uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_actor is not null
    and exists (select 1 from public.mailboxes m where m.id = p_mailbox and m.kind = 'parohie')
    and (public.profile_has_function(p_actor, 'dezvoltator.corespondenta') or public.mail_profile_can_access(p_actor, p_mailbox));
$$;

create function public.mail_forwards_list(p_mailbox uuid)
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
  select f.id, f.address, f.verified, f.created_at from public.mailbox_forwards f
  where f.mailbox_id = p_mailbox order by f.created_at;
end;
$$;

-- Adresele căsuței comune sunt unice și diferite de adresele personale ale preoților (redirecționare sau profil):
-- adresa expeditorului stabilește în numele cărei căsuțe pleacă răspunsul.
create function public.mail_add_forward(p_mailbox uuid, p_address text, p_lookup text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_id uuid;
begin
  if not public.mail_can_manage_forwards(v_actor, p_mailbox) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if not public.is_sealed_pair(p_address, p_lookup, true) then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  if exists (select 1 from public.mailboxes m where m.forward_lookup = p_lookup)
    or exists (select 1 from public.profiles p where p.role = 'preot' and p.email_lookup = p_lookup)
    or exists (select 1 from public.mailbox_forwards f where f.address_lookup = p_lookup) then
    raise exception 'Adresa este deja folosită' using errcode = '23505';
  end if;
  if (select count(*) from public.mailbox_forwards f where f.mailbox_id = p_mailbox) >= 10 then
    raise exception 'Prea multe adrese' using errcode = '23514';
  end if;
  insert into public.mailbox_forwards (mailbox_id, address, address_lookup, verified, added_by)
  values (p_mailbox, p_address, p_lookup, public.profile_has_function(v_actor, 'dezvoltator.corespondenta'), v_actor)
  returning id into v_id;
  return v_id;
end;
$$;

create function public.mail_remove_forward(p_forward uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_mailbox uuid;
begin
  select mailbox_id into v_mailbox from public.mailbox_forwards where id = p_forward;
  if v_mailbox is null or not public.mail_can_manage_forwards((select public.current_profile_id()), v_mailbox) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  delete from public.mailbox_forwards where id = p_forward;
end;
$$;

create function public.mail_admin_forwards()
returns table (forward_id uuid, mailbox_id uuid, address text, verified boolean, created_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform public.mail_assert_developer();
  return query
  select f.id, f.mailbox_id, f.address, f.verified, f.created_at from public.mailbox_forwards f order by f.created_at;
end;
$$;

create function public.mail_admin_verify_forward(p_forward uuid, p_verified boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.mail_assert_developer();
  if p_verified is null then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  update public.mailbox_forwards set verified = p_verified where id = p_forward;
  if not found then
    raise exception 'Adresă inexistentă' using errcode = '22023';
  end if;
end;
$$;

-- Marchează verificate adresele confirmate de Cloudflare Email Routing (după index); întoarce numărul de adrese marcate.
create function public.mail_admin_mark_verified(p_lookups text[])
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_priests integer;
  v_parish integer;
begin
  perform public.mail_assert_developer();
  if p_lookups is null or cardinality(p_lookups) > 1000 then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  update public.mailboxes set forward_verified = true, updated_at = now()
  where kind = 'preot' and not forward_verified and forward_lookup = any (p_lookups);
  get diagnostics v_priests = row_count;
  update public.mailbox_forwards set verified = true
  where not verified and address_lookup = any (p_lookups);
  get diagnostics v_parish = row_count;
  return v_priests + v_parish;
end;
$$;

create or replace function public.mail_set_forwarding(p_mailbox uuid, p_enabled boolean, p_address text, p_lookup text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_box public.mailboxes;
begin
  select * into v_box from public.mailboxes where id = p_mailbox and kind = 'preot' and is_active;
  if not found or v_box.owner_profile_id is distinct from v_actor or not public.has_function('corespondenta.mesaje') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_enabled is null or not public.is_sealed_pair(p_address, p_lookup, p_enabled) then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  if p_lookup is not null and exists (select 1 from public.mailbox_forwards f where f.address_lookup = p_lookup) then
    raise exception 'Adresa este folosită de căsuța parohiei' using errcode = '23505';
  end if;
  update public.mailboxes
  set forward_enabled = p_enabled,
      forward_address = p_address,
      forward_lookup = p_lookup,
      forward_verified = forward_verified and forward_lookup is not distinct from p_lookup,
      updated_at = now()
  where id = p_mailbox;
end;
$$;

-- Recepție: toate adresele de redirecționare active ale căsuței.
drop function public.mail_inbound_route(text, text);
create function public.mail_inbound_route(p_local_lookup text, p_sender_lookup text)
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
        case when m.forward_enabled and m.forward_verified then array[m.forward_address] else array[]::text[] end
      else coalesce((
        select array_agg(f.address order by f.created_at) from public.mailbox_forwards f
        where f.mailbox_id = m.id and f.verified
      ), array[]::text[])
    end,
    (select c.status from public.mail_contacts c
     where c.mailbox_id = m.id and c.profile_id is null and c.email_lookup = p_sender_lookup)
  from public.mailboxes m
  cross join public.mail_settings s
  where s.inbound_enabled and m.is_active and m.kind <> 'intern' and m.local_lookup = p_local_lookup;
$$;

-- Expeditorul unui mesaj trimis la adresa de redirecționare: preotul cu adresa privată confirmată sau căsuța comună
-- căreia îi aparține adresa confirmată. Numele titularului este criptat; numele căsuței comune nu.
drop function public.mail_relay_sender(text);
create function public.mail_relay_sender(p_forward_lookup text)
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
  union all
  select m.id, m.kind, null, null, m.name, m.local_part
  from public.mailbox_forwards f
  join public.mailboxes m on m.id = f.mailbox_id
  cross join public.mail_settings s
  where s.inbound_enabled and m.kind = 'parohie' and m.is_active and f.verified and f.address_lookup = p_forward_lookup;
$$;

-- Trimiterea în numele căsuței comune, prin adresa de redirecționare, nu are utilizator: `p_actor` este null doar pentru
-- căsuța comună, iar funcțiile `*_as` rămân accesibile doar serverului. Variantele pentru sesiune cer un profil.
create or replace function public.mail_resolve_account_as(p_actor uuid, p_mailbox uuid, p_account bigint)
returns table (profile_id uuid, display_name text, email text, email_lookup text)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if p_actor is null then
    if not exists (select 1 from public.mailboxes m where m.id = p_mailbox and m.kind = 'parohie' and m.is_active) then
      raise exception 'Neautorizat' using errcode = '42501';
    end if;
  else
    perform public.mail_assert_access(p_actor, p_mailbox);
  end if;
  if (select kind from public.mailboxes where id = p_mailbox) = 'intern' then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query
  select p.id, p.display_name, p.email, p.email_lookup
  from public.profiles p
  where p.account_id = p_account and p.is_active and p.id is distinct from p_actor
    and public.profile_has_function(p.id, 'corespondenta.mesaje');
end;
$$;

create or replace function public.mail_resolve_account(p_mailbox uuid, p_account bigint)
returns table (profile_id uuid, display_name text, email text, email_lookup text)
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
  return query select * from public.mail_resolve_account_as(v_actor, p_mailbox, p_account);
end;
$$;

create or replace function public.mail_record_send_as(
  p_actor uuid,
  p_mailbox uuid,
  p_message uuid,
  p_object_key text,
  p_size integer,
  p_has_attachments boolean,
  p_subject text,
  p_sender_name text,
  p_party_name text,
  p_party_email text,
  p_party_lookup text,
  p_target_profile uuid,
  p_target_mailbox uuid,
  p_external boolean,
  p_rfc_message_id text,
  p_reply_to uuid,
  p_draft uuid
)
returns table (message_id uuid, recipient_message_id uuid, delivery public.mail_delivery)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_box public.mailboxes;
  v_target public.mailboxes;
  v_target_mailbox uuid;
  v_party_profile uuid := p_target_profile;
  v_thread uuid;
  v_reply_rfc text;
  v_recipient_thread uuid;
  v_recipient_id uuid;
  v_internal boolean;
  v_channel public.mail_channel;
  v_delivery public.mail_delivery;
  v_contact_profile uuid;
begin
  if p_actor is null then
    if not exists (select 1 from public.mailboxes m where m.id = p_mailbox and m.kind = 'parohie' and m.is_active) then
      raise exception 'Neautorizat' using errcode = '42501';
    end if;
  else
    perform public.mail_assert_access(p_actor, p_mailbox);
  end if;
  select * into v_box from public.mailboxes where id = p_mailbox;

  if p_message is null or not public.is_mail_object_key(p_object_key) or p_object_key <> 'mail/' || p_message::text
    or p_size is null or p_size not between 0 and 26214400 or p_has_attachments is null or p_external is null
    or not public.is_sealed_text(p_subject, 4096) or not public.is_sealed_text(p_sender_name, 1024)
    or (p_party_name is not null and not public.is_sealed_text(p_party_name, 1024))
    or not public.is_sealed_pair(p_party_email, p_party_lookup, p_external)
    or (p_target_profile is not null and p_target_mailbox is not null)
    or char_length(p_rfc_message_id) > 998 then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;

  if p_target_profile is not null then
    if v_box.kind = 'intern' or not exists (
      select 1 from public.profiles p where p.id = p_target_profile and p.is_active and p.id is distinct from p_actor
        and public.profile_has_function(p.id, 'corespondenta.mesaje')
    ) then
      raise exception 'Destinatar invalid' using errcode = '22023';
    end if;
    v_target_mailbox := public.mail_internal_mailbox(p_target_profile);
  elsif p_target_mailbox is not null then
    select * into v_target from public.mailboxes where id = p_target_mailbox and is_active;
    if not found or v_target.id = p_mailbox
      or (v_box.kind = 'intern' and v_target.kind = 'intern') then
      raise exception 'Destinatar invalid' using errcode = '22023';
    end if;
    v_target_mailbox := v_target.id;
    v_party_profile := v_target.owner_profile_id;
  end if;

  -- Destinatarii blocați sau marcați spam în agendă nu mai primesc mesaje.
  if p_party_lookup is not null and exists (
    select 1 from public.mail_contacts c
    where c.mailbox_id = p_mailbox and c.email_lookup = p_party_lookup and c.status <> 'activ'
  ) then
    raise exception 'Destinatar blocat' using errcode = '23514';
  end if;

  v_internal := v_target_mailbox is not null;
  if not v_internal and not p_external then
    raise exception 'Destinatar invalid' using errcode = '22023';
  end if;
  if p_external and (v_box.kind = 'intern' or (select domain from public.mail_settings) is null) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;

  -- Limite: 20 de mesaje externe și 60 interne pe oră pentru fiecare utilizator (fără utilizator: pentru căsuță).
  if p_external and (
    select count(*) from public.mail_messages m
    where (m.created_by = p_actor or (p_actor is null and m.created_by is null and m.mailbox_id = p_mailbox))
      and m.direction = 'trimis' and m.channel in ('extern', 'intern_extern')
      and m.created_at > now() - interval '1 hour'
  ) >= 20 then
    raise exception 'Limită de trimitere atinsă' using errcode = '54000';
  end if;
  if v_internal and (
    select count(*) from public.mail_messages m
    where (m.created_by = p_actor or (p_actor is null and m.created_by is null and m.mailbox_id = p_mailbox))
      and m.direction = 'trimis' and m.channel in ('intern', 'intern_extern')
      and m.created_at > now() - interval '1 hour'
  ) >= 60 then
    raise exception 'Limită de trimitere atinsă' using errcode = '54000';
  end if;

  if p_reply_to is not null then
    select m.thread_id, m.rfc_message_id into v_thread, v_reply_rfc
    from public.mail_messages m where m.id = p_reply_to and m.mailbox_id = p_mailbox;
  end if;
  v_thread := coalesce(v_thread, gen_random_uuid());
  v_channel := case when v_internal and p_external then 'intern_extern' when v_internal then 'intern' else 'extern' end;
  v_delivery := case when p_external then 'in_asteptare' else 'intern' end;

  if p_draft is not null then
    delete from public.mail_messages m where m.id = p_draft and m.mailbox_id = p_mailbox and m.folder = 'draft';
    if not found then
      raise exception 'Ciorna nu mai există' using errcode = '22023';
    end if;
  end if;

  insert into public.mail_messages (
    id, mailbox_id, folder, direction, channel, subject, party_name, party_email, party_lookup, party_profile_id,
    party_mailbox_id, object_key, size_bytes, has_attachments, rfc_message_id, thread_id, reply_to_id, read_at,
    delivery, created_by
  ) values (
    p_message, p_mailbox, 'sent', 'trimis', v_channel, p_subject, p_party_name, p_party_email, p_party_lookup,
    v_party_profile, v_target_mailbox, p_object_key, p_size, p_has_attachments, p_rfc_message_id, v_thread,
    p_reply_to, now(), v_delivery, p_actor
  );

  if v_internal then
    if v_reply_rfc is not null then
      select m.thread_id into v_recipient_thread from public.mail_messages m
      where m.mailbox_id = v_target_mailbox and m.rfc_message_id = v_reply_rfc limit 1;
    end if;
    insert into public.mail_messages (
      mailbox_id, folder, direction, channel, subject, party_name, party_profile_id, party_mailbox_id, object_key,
      size_bytes, has_attachments, rfc_message_id, thread_id, delivery, created_by
    ) values (
      v_target_mailbox, 'inbox', 'primit', v_channel, p_subject, p_sender_name,
      case when v_box.kind = 'parohie' then null else coalesce(v_box.owner_profile_id, p_actor) end,
      p_mailbox, p_object_key, p_size, p_has_attachments, p_rfc_message_id,
      coalesce(v_recipient_thread, gen_random_uuid()), 'intern', p_actor
    ) returning id into v_recipient_id;
    v_contact_profile := case when v_box.kind = 'parohie' then null else coalesce(v_box.owner_profile_id, p_actor) end;
    if v_contact_profile is not null then
      perform public.mail_touch_contact(v_target_mailbox, v_contact_profile, null, null, p_sender_name);
    end if;
  end if;

  if v_party_profile is not null then
    perform public.mail_touch_contact(p_mailbox, v_party_profile, p_party_email, p_party_lookup, p_party_name);
  elsif p_party_lookup is not null then
    perform public.mail_touch_contact(p_mailbox, null, p_party_email, p_party_lookup, p_party_name);
  end if;

  return query select p_message, v_recipient_id, v_delivery;
end;
$$;

create or replace function public.mail_record_send(
  p_mailbox uuid,
  p_message uuid,
  p_object_key text,
  p_size integer,
  p_has_attachments boolean,
  p_subject text,
  p_sender_name text,
  p_party_name text,
  p_party_email text,
  p_party_lookup text,
  p_target_profile uuid,
  p_target_mailbox uuid,
  p_external boolean,
  p_rfc_message_id text,
  p_reply_to uuid,
  p_draft uuid
)
returns table (message_id uuid, recipient_message_id uuid, delivery public.mail_delivery)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
begin
  if v_actor is null then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query select * from public.mail_record_send_as(
    v_actor, p_mailbox, p_message, p_object_key, p_size, p_has_attachments, p_subject,
    p_sender_name, p_party_name, p_party_email, p_party_lookup, p_target_profile, p_target_mailbox, p_external,
    p_rfc_message_id, p_reply_to, p_draft
  );
end;
$$;

-- Drepturi ------------------------------------------------------------------------------------------------------------

revoke execute on function
  public.integration_without_config(text),
  public.mail_admin_settings(),
  public.mail_admin_save_adapters(text, text),
  public.mail_inbound_settings(),
  public.mail_storage_adapters(),
  public.mail_can_manage_forwards(uuid, uuid),
  public.mail_forwards_list(uuid),
  public.mail_add_forward(uuid, text, text),
  public.mail_remove_forward(uuid),
  public.mail_admin_forwards(),
  public.mail_admin_verify_forward(uuid, boolean),
  public.mail_admin_mark_verified(text[]),
  public.mail_inbound_route(text, text),
  public.mail_relay_sender(text)
from public, anon, authenticated;

grant execute on function
  public.mail_admin_settings(),
  public.mail_admin_save_adapters(text, text),
  public.mail_forwards_list(uuid),
  public.mail_add_forward(uuid, text, text),
  public.mail_remove_forward(uuid),
  public.mail_admin_forwards(),
  public.mail_admin_verify_forward(uuid, boolean),
  public.mail_admin_mark_verified(text[])
to authenticated;

grant execute on function
  public.mail_inbound_settings(),
  public.mail_storage_adapters(),
  public.mail_inbound_route(text, text),
  public.mail_relay_sender(text)
to service_role;
