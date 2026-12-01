-- Corespondență: căsuțe de e-mail (comună a parohiei, personale ale preoților), mesagerie internă cu enoriașii,
-- agendă de contacte, anunțuri către toți enoriașii și șabloane gestionate de developer.
-- * Originalul fiecărui mesaj (.eml) se păstrează criptat în stocarea de obiecte (azi R2), cu cheia Workerului
--   `MAIL_ENCRYPTION_KEY`; aici se păstrează doar indexul (`object_key`) și metadatele, criptate în Worker (`pd1.`).
-- * Mai multe rânduri pot referi același obiect (mesaj intern: copia expeditorului și a destinatarului; anunț).
--   Obiectele rămase fără referință intră în `mail_object_trash` și sunt șterse din stocare de Worker.
-- * Accesul la o căsuță: titularul (preot / căsuța internă proprie) și membrii asignați de developer.
-- * Recepția externă, coada anunțurilor și curățarea stocării rulează în Worker cu cheia secretă (`service_role`).

insert into public.app_functions (key, kind) values
  ('corespondenta.mesaje', 'baza'),
  ('corespondenta.anunturi', 'administrare'),
  ('dezvoltator.corespondenta', 'dezvoltare');

-- Furnizor de trimitere Cloudflare (Email Service), alternativ la Brevo -----------------------------------------------

alter table public.integration_configs drop constraint integration_configs_key_check;
alter table public.integration_configs add constraint integration_configs_key_check check (key in (
  'oauth.google', 'oauth.facebook', 'email.brevo', 'email.cloudflare', 'storage.cloudinary', 'storage.r2'
));
insert into public.integration_configs (key) values ('email.cloudflare');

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
  if p_key not in ('oauth.google', 'oauth.facebook', 'email.brevo', 'email.cloudflare', 'storage.cloudinary', 'storage.r2')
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
  if p_key not in ('oauth.google', 'oauth.facebook', 'email.brevo', 'email.cloudflare', 'storage.cloudinary', 'storage.r2')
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

-- Tipuri și tabele ------------------------------------------------------------------------------------------------------

create type public.mailbox_kind as enum ('parohie', 'preot', 'intern');
create type public.mail_direction as enum ('primit', 'trimis');
create type public.mail_channel as enum ('extern', 'intern', 'intern_extern', 'anunt');
create type public.mail_delivery as enum ('fara', 'intern', 'in_asteptare', 'acceptat', 'esuat', 'incert');
create type public.mail_contact_status as enum ('activ', 'blocat', 'spam');

-- Texte criptate mai lungi decât câmpurile de profil (subiecte, etichete, liste).
create function public.is_sealed_text(p_value text, p_max integer)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_value ~ '^pd1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$' and char_length(p_value) <= p_max, false);
$$;

create function public.is_mail_folder_id(p_value text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_value ~ '^[a-z0-9][a-z0-9_-]{0,63}$', false);
$$;

create function public.is_mail_object_key(p_value text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_value ~ '^mail/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$', false);
$$;

create table public.mail_settings (
  id boolean primary key default true check (id),
  -- Domeniul public al adreselor (ex. bisericasfantulsilvestru.ro); nu este dată personală.
  domain text check (domain is null or (char_length(domain) <= 253
    and domain ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$')),
  -- Adresa la care preoții scriu din căsuța privată, cu destinatarul în subiect: [ID cont] sau [adresă].
  relay_local text not null default 'platforma' check (relay_local ~ '^[a-z0-9]([a-z0-9._-]{0,62}[a-z0-9])?$'),
  inbound_enabled boolean not null default false,
  updated_by uuid references public.profiles (id) on delete set null,
  updated_at timestamptz not null default now()
);

insert into public.mail_settings default values;

create table public.mailboxes (
  id uuid primary key default gen_random_uuid(),
  kind public.mailbox_kind not null,
  owner_profile_id uuid references public.profiles (id) on delete cascade,
  -- Numele căsuței comune (ex. „Parohia Sfântul Silvestru”); căsuțele personale folosesc numele titularului.
  name text check (name is null or char_length(btrim(name)) between 2 and 120),
  -- Partea locală a adresei, criptată, cu index HMAC pentru recepție.
  local_part text,
  local_lookup text,
  forward_enabled boolean not null default false,
  forward_address text,
  forward_lookup text,
  -- Developerul confirmă adresa după verificarea ei ca destinație în Cloudflare Email Routing.
  forward_verified boolean not null default false,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint mailboxes_owner check ((kind = 'parohie') = (owner_profile_id is null)),
  constraint mailboxes_name check ((kind = 'parohie') = (name is not null)),
  constraint mailboxes_address check (
    ((kind = 'intern') = (local_part is null)) and public.is_sealed_pair(local_part, local_lookup, kind <> 'intern')
  ),
  constraint mailboxes_forward check (
    public.is_sealed_pair(forward_address, forward_lookup, false)
    and (kind = 'preot' or forward_address is null)
    and (forward_address is not null or not (forward_enabled or forward_verified))
  )
);

create unique index mailboxes_local_lookup_key on public.mailboxes (local_lookup) where local_lookup is not null;
create unique index mailboxes_owner_kind_key on public.mailboxes (owner_profile_id, kind) where owner_profile_id is not null;
create unique index mailboxes_forward_lookup_key on public.mailboxes (forward_lookup) where forward_lookup is not null;

create table public.mailbox_members (
  mailbox_id uuid not null references public.mailboxes (id) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  added_by uuid references public.profiles (id) on delete set null,
  added_at timestamptz not null default now(),
  primary key (mailbox_id, profile_id)
);

create index mailbox_members_profile_idx on public.mailbox_members (profile_id);

create table public.mail_folders (
  mailbox_id uuid not null references public.mailboxes (id) on delete cascade,
  id text not null check (public.is_mail_folder_id(id) and id not in ('inbox', 'draft', 'sent', 'archive', 'deleted')),
  name text not null check (public.is_sealed_text(name, 1024)),
  created_at timestamptz not null default now(),
  primary key (mailbox_id, id)
);

create table public.mail_messages (
  id uuid primary key default gen_random_uuid(),
  mailbox_id uuid not null references public.mailboxes (id) on delete cascade,
  folder text not null default 'inbox' check (public.is_mail_folder_id(folder)),
  direction public.mail_direction not null,
  channel public.mail_channel not null,
  subject text not null check (public.is_sealed_text(subject, 4096)),
  -- Interlocutorul: nume (criptat ca `display_name`), adresă (criptată ca `email`), index, profil și căsuță internă.
  party_name text check (party_name is null or public.is_sealed_text(party_name, 1024)),
  party_email text,
  party_lookup text,
  party_profile_id uuid references public.profiles (id) on delete set null,
  party_mailbox_id uuid references public.mailboxes (id) on delete set null,
  object_key text not null check (public.is_mail_object_key(object_key)),
  size_bytes integer not null check (size_bytes between 0 and 26214400),
  has_attachments boolean not null default false,
  rfc_message_id text check (char_length(rfc_message_id) <= 998),
  thread_id uuid not null default gen_random_uuid(),
  reply_to_id uuid references public.mail_messages (id) on delete set null,
  content_hash text check (content_hash ~ '^[0-9a-f]{64}$'),
  -- Ciorne: destinatarul și modul de livrare, criptate (JSON).
  draft_spec text check (draft_spec is null or public.is_sealed_text(draft_spec, 4096)),
  read_at timestamptz,
  delivery public.mail_delivery not null default 'fara',
  delivery_error text check (char_length(delivery_error) <= 200),
  delivery_attempts integer not null default 0 check (delivery_attempts between 0 and 10),
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint mail_messages_party check (public.is_sealed_pair(party_email, party_lookup, false)),
  constraint mail_messages_draft check ((folder = 'draft') = (draft_spec is not null))
);

create index mail_messages_list_idx on public.mail_messages (mailbox_id, folder, created_at desc, id desc);
create index mail_messages_object_idx on public.mail_messages (object_key);
create index mail_messages_thread_idx on public.mail_messages (mailbox_id, rfc_message_id);
create index mail_messages_party_profile_idx on public.mail_messages (mailbox_id, party_profile_id);
create index mail_messages_party_lookup_idx on public.mail_messages (mailbox_id, party_lookup);
create index mail_messages_created_by_idx on public.mail_messages (created_by, created_at);
create unique index mail_messages_hash_key on public.mail_messages (mailbox_id, content_hash) where content_hash is not null;

create table public.mail_contacts (
  id uuid primary key default gen_random_uuid(),
  mailbox_id uuid not null references public.mailboxes (id) on delete cascade,
  email text,
  email_lookup text,
  name text check (name is null or public.is_sealed_text(name, 1024)),
  profile_id uuid references public.profiles (id) on delete cascade,
  status public.mail_contact_status not null default 'activ',
  -- Etichete private (JSON criptat); se filtrează în Worker.
  categories text check (categories is null or public.is_sealed_text(categories, 8192)),
  last_activity_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint mail_contacts_email check (public.is_sealed_pair(email, email_lookup, false)),
  constraint mail_contacts_identity check (email_lookup is not null or profile_id is not null)
);

create unique index mail_contacts_profile_key on public.mail_contacts (mailbox_id, profile_id) where profile_id is not null;
create unique index mail_contacts_email_key on public.mail_contacts (mailbox_id, email_lookup) where profile_id is null;

create table public.mail_templates (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 2 and 80),
  subject text not null default '' check (char_length(subject) <= 300),
  body text not null default '' check (char_length(body) <= 20000),
  updated_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index mail_templates_name_key on public.mail_templates (lower(btrim(name)));

-- Coada trimiterilor externe ale anunțurilor (procesată de Worker în loturi).
create table public.mail_outbox (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references public.mail_messages (id) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  from_name text not null check (public.is_sealed_text(from_name, 1024)),
  status text not null default 'in_asteptare' check (status in ('in_asteptare', 'trimitere', 'acceptat', 'esuat', 'incert')),
  attempts integer not null default 0,
  last_error text check (char_length(last_error) <= 200),
  claimed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (message_id, profile_id)
);

create index mail_outbox_status_idx on public.mail_outbox (status, created_at);

create table public.mail_object_trash (
  object_key text primary key check (public.is_mail_object_key(object_key)),
  queued_at timestamptz not null default now()
);

alter table public.mail_settings enable row level security;
alter table public.mailboxes enable row level security;
alter table public.mailbox_members enable row level security;
alter table public.mail_folders enable row level security;
alter table public.mail_messages enable row level security;
alter table public.mail_contacts enable row level security;
alter table public.mail_templates enable row level security;
alter table public.mail_outbox enable row level security;
alter table public.mail_object_trash enable row level security;
revoke all on public.mail_settings, public.mailboxes, public.mailbox_members, public.mail_folders, public.mail_messages,
  public.mail_contacts, public.mail_templates, public.mail_outbox, public.mail_object_trash from anon, authenticated;

-- Obiectele fără referință intră la curățare (ștergere sau înlocuirea obiectului unei ciorne).
create function public.mail_messages_release_object()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and new.object_key = old.object_key then
    return null;
  end if;
  if not exists (select 1 from public.mail_messages m where m.object_key = old.object_key) then
    insert into public.mail_object_trash (object_key) values (old.object_key) on conflict do nothing;
  end if;
  return null;
end;
$$;

create trigger mail_messages_release_object
after delete or update of object_key on public.mail_messages
for each row execute function public.mail_messages_release_object();

-- Acces ---------------------------------------------------------------------------------------------------------------

create function public.mail_profile_can_access(p_profile uuid, p_mailbox uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.profile_has_function(p_profile, 'corespondenta.mesaje') and exists (
    select 1 from public.mailboxes m
    where m.id = p_mailbox and m.is_active and (
      m.owner_profile_id = p_profile
      or (m.kind <> 'intern' and exists (
        select 1 from public.mailbox_members mm where mm.mailbox_id = m.id and mm.profile_id = p_profile
      ))
    )
  );
$$;

create function public.mail_assert_access(p_profile uuid, p_mailbox uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_profile is null or not public.mail_profile_can_access(p_profile, p_mailbox) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
end;
$$;

-- Căsuța în care un profil primește mesajele interne: cea personală de preot, altfel cea internă (creată la nevoie).
create function public.mail_internal_mailbox(p_profile uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  select id into v_id from public.mailboxes where owner_profile_id = p_profile and kind = 'preot' and is_active;
  if found then
    return v_id;
  end if;
  select id into v_id from public.mailboxes where owner_profile_id = p_profile and kind = 'intern';
  if found then
    return v_id;
  end if;
  insert into public.mailboxes (kind, owner_profile_id) values ('intern', p_profile)
  on conflict (owner_profile_id, kind) where owner_profile_id is not null do nothing
  returning id into v_id;
  if v_id is null then
    select id into v_id from public.mailboxes where owner_profile_id = p_profile and kind = 'intern';
  end if;
  return v_id;
end;
$$;

create function public.mail_assert_folder(p_mailbox uuid, p_folder text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_folder is null or not (
    p_folder in ('inbox', 'sent', 'archive', 'deleted')
    or exists (select 1 from public.mail_folders f where f.mailbox_id = p_mailbox and f.id = p_folder)
  ) then
    raise exception 'Folder invalid' using errcode = '22023';
  end if;
end;
$$;

-- Creează sau actualizează contactul din agendă (doar căsuțele parohiei și ale preoților au agendă).
create function public.mail_touch_contact(
  p_mailbox uuid,
  p_profile uuid,
  p_email text,
  p_email_lookup text,
  p_name text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if (select kind from public.mailboxes where id = p_mailbox) = 'intern'
    or (p_profile is null and p_email_lookup is null) then
    return null;
  end if;
  if p_profile is not null then
    select id into v_id from public.mail_contacts where mailbox_id = p_mailbox and profile_id = p_profile;
  else
    select id into v_id from public.mail_contacts where mailbox_id = p_mailbox and profile_id is null and email_lookup = p_email_lookup;
  end if;
  if v_id is null then
    insert into public.mail_contacts (mailbox_id, profile_id, email, email_lookup, name)
    values (p_mailbox, p_profile, p_email, p_email_lookup, p_name)
    returning id into v_id;
  else
    update public.mail_contacts
    set last_activity_at = now(),
        name = coalesce(p_name, name),
        email = case when p_email_lookup is not null then p_email else email end,
        email_lookup = coalesce(p_email_lookup, email_lookup)
    where id = v_id;
  end if;
  return v_id;
end;
$$;

-- Căsuțele utilizatorului ---------------------------------------------------------------------------------------------

create function public.mail_my_mailboxes()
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
    case when m.owner_profile_id = v_actor then m.forward_verified else false end,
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

-- Destinatarii interni disponibili enoriașilor: căsuțele preoților și cele ale parohiei.
create function public.mail_internal_recipients()
returns table (mailbox_id uuid, kind public.mailbox_kind, name text, owner_name text, owner_account_id bigint)
language plpgsql
stable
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
  return query
  select m.id, m.kind, m.name, p.display_name, p.account_id
  from public.mailboxes m
  left join public.profiles p on p.id = m.owner_profile_id
  where m.is_active and m.kind in ('parohie', 'preot')
    and (m.kind = 'parohie' or (p.is_active and p.role = 'preot'))
    and m.owner_profile_id is distinct from v_actor
  order by case m.kind when 'parohie' then 0 else 1 end, p.account_id;
end;
$$;

create function public.mail_resolve_account_as(p_actor uuid, p_mailbox uuid, p_account bigint)
returns table (profile_id uuid, display_name text, email text, email_lookup text)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform public.mail_assert_access(p_actor, p_mailbox);
  if (select kind from public.mailboxes where id = p_mailbox) = 'intern' then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query
  select p.id, p.display_name, p.email, p.email_lookup
  from public.profiles p
  where p.account_id = p_account and p.is_active and p.id <> p_actor
    and public.profile_has_function(p.id, 'corespondenta.mesaje');
end;
$$;

create function public.mail_resolve_account(p_mailbox uuid, p_account bigint)
returns table (profile_id uuid, display_name text, email text, email_lookup text)
language sql
stable
security definer
set search_path = ''
as $$
  select * from public.mail_resolve_account_as((select public.current_profile_id()), p_mailbox, p_account);
$$;

-- Listă, citire și organizare ----------------------------------------------------------------------------------------

create function public.mail_folder_summary(p_mailbox uuid)
returns table (folder text, total bigint, unread bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform public.mail_assert_access((select public.current_profile_id()), p_mailbox);
  return query
  select m.folder, count(*), count(*) filter (where m.read_at is null)
  from public.mail_messages m where m.mailbox_id = p_mailbox
  group by m.folder;
end;
$$;

create function public.mail_list(
  p_mailbox uuid,
  p_folder text,
  p_before_at timestamptz,
  p_before_id uuid,
  p_limit integer
)
returns table (
  id uuid,
  folder text,
  direction public.mail_direction,
  channel public.mail_channel,
  subject text,
  party_name text,
  party_email text,
  party_account_id bigint,
  has_attachments boolean,
  size_bytes integer,
  read_at timestamptz,
  delivery public.mail_delivery,
  delivery_error text,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform public.mail_assert_access((select public.current_profile_id()), p_mailbox);
  if p_limit is null or p_limit not between 1 and 500 or not public.is_mail_folder_id(p_folder)
    or ((p_before_at is null) <> (p_before_id is null)) then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  return query
  select m.id, m.folder, m.direction, m.channel, m.subject, m.party_name, m.party_email, p.account_id,
    m.has_attachments, m.size_bytes, m.read_at, m.delivery, m.delivery_error, m.created_at
  from public.mail_messages m
  left join public.profiles p on p.id = m.party_profile_id
  where m.mailbox_id = p_mailbox and m.folder = p_folder
    and (p_before_at is null or (m.created_at, m.id) < (p_before_at, p_before_id))
  order by m.created_at desc, m.id desc
  limit p_limit;
end;
$$;

create function public.mail_get(p_message uuid)
returns table (
  id uuid,
  mailbox_id uuid,
  folder text,
  direction public.mail_direction,
  channel public.mail_channel,
  subject text,
  party_name text,
  party_email text,
  party_lookup text,
  party_profile_id uuid,
  party_account_id bigint,
  party_mailbox_id uuid,
  party_mailbox_kind public.mailbox_kind,
  party_has_email boolean,
  object_key text,
  size_bytes integer,
  has_attachments boolean,
  rfc_message_id text,
  thread_id uuid,
  draft_spec text,
  read_at timestamptz,
  delivery public.mail_delivery,
  delivery_error text,
  delivery_attempts integer,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_mailbox uuid;
begin
  select m.mailbox_id into v_mailbox from public.mail_messages m where m.id = p_message;
  if v_mailbox is null then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  perform public.mail_assert_access((select public.current_profile_id()), v_mailbox);
  return query
  select m.id, m.mailbox_id, m.folder, m.direction, m.channel, m.subject, m.party_name, m.party_email, m.party_lookup,
    m.party_profile_id, p.account_id, m.party_mailbox_id, pm.kind, p.email_lookup is not null,
    m.object_key, m.size_bytes, m.has_attachments, m.rfc_message_id, m.thread_id, m.draft_spec, m.read_at,
    m.delivery, m.delivery_error, m.delivery_attempts, m.created_at
  from public.mail_messages m
  left join public.profiles p on p.id = m.party_profile_id and p.is_active
  left join public.mailboxes pm on pm.id = m.party_mailbox_id and pm.is_active
  where m.id = p_message;
end;
$$;

create function public.mail_set_read(p_ids uuid[], p_read boolean)
returns table (id uuid, read_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_actor uuid := (select public.current_profile_id());
begin
  if p_read is null or p_ids is null or cardinality(p_ids) not between 1 and 100 then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  return query
  update public.mail_messages m
  set read_at = case when p_read then coalesce(m.read_at, now()) end, updated_at = now()
  where m.id = any (p_ids) and public.mail_profile_can_access(v_actor, m.mailbox_id)
  returning m.id, m.read_at;
end;
$$;

create function public.mail_move(p_ids uuid[], p_folder text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_mailbox uuid;
  v_count integer;
begin
  if p_ids is null or cardinality(p_ids) not between 1 and 100 then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  select distinct m.mailbox_id into v_mailbox from public.mail_messages m where m.id = any (p_ids);
  if (select count(distinct m.mailbox_id) from public.mail_messages m where m.id = any (p_ids)) <> 1 then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  perform public.mail_assert_access(v_actor, v_mailbox);
  perform public.mail_assert_folder(v_mailbox, p_folder);
  -- Ciornele pot fi doar șterse (mutate în Deleted își pierd specificația și devin mesaje obișnuite).
  update public.mail_messages m
  set folder = p_folder, draft_spec = null, updated_at = now()
  where m.id = any (p_ids) and m.mailbox_id = v_mailbox
    and (m.folder <> 'draft' or p_folder = 'deleted');
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Ștergerea definitivă: doar din Deleted sau ciorne.
create function public.mail_purge(p_ids uuid[])
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_count integer;
begin
  if p_ids is null or cardinality(p_ids) not between 1 and 100 then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  delete from public.mail_messages m
  where m.id = any (p_ids) and m.folder in ('deleted', 'draft') and public.mail_profile_can_access(v_actor, m.mailbox_id);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create function public.mail_folders_list(p_mailbox uuid)
returns table (id text, name text)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform public.mail_assert_access((select public.current_profile_id()), p_mailbox);
  return query select f.id, f.name from public.mail_folders f where f.mailbox_id = p_mailbox order by f.created_at;
end;
$$;

create function public.mail_create_folder(p_mailbox uuid, p_name text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id text := 'f-' || substr(md5(gen_random_uuid()::text), 1, 10);
begin
  perform public.mail_assert_access((select public.current_profile_id()), p_mailbox);
  if not public.is_sealed_text(p_name, 1024) then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  if (select count(*) from public.mail_folders where mailbox_id = p_mailbox) >= 30 then
    raise exception 'Prea multe foldere' using errcode = '23514';
  end if;
  insert into public.mail_folders (mailbox_id, id, name) values (p_mailbox, v_id, p_name);
  return v_id;
end;
$$;

create function public.mail_delete_folder(p_mailbox uuid, p_folder text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.mail_assert_access((select public.current_profile_id()), p_mailbox);
  update public.mail_messages set folder = 'inbox', updated_at = now() where mailbox_id = p_mailbox and folder = p_folder;
  delete from public.mail_folders where mailbox_id = p_mailbox and id = p_folder;
  if not found then
    raise exception 'Folder inexistent' using errcode = '22023';
  end if;
end;
$$;

-- Trimitere ------------------------------------------------------------------------------------------------------------

-- Înregistrează un mesaj trimis (după ce Workerul a salvat obiectul criptat). Livrarea internă creează copia
-- destinatarului (același obiect); livrarea externă rămâne `in_asteptare` până la răspunsul furnizorului.
create function public.mail_record_send_as(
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
  perform public.mail_assert_access(p_actor, p_mailbox);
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
      select 1 from public.profiles p where p.id = p_target_profile and p.is_active and p.id <> p_actor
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

  -- Limite: 20 de mesaje externe și 60 interne pe oră pentru fiecare utilizator.
  if p_external and (
    select count(*) from public.mail_messages m
    where m.created_by = p_actor and m.direction = 'trimis' and m.channel in ('extern', 'intern_extern')
      and m.created_at > now() - interval '1 hour'
  ) >= 20 then
    raise exception 'Limită de trimitere atinsă' using errcode = '54000';
  end if;
  if v_internal and (
    select count(*) from public.mail_messages m
    where m.created_by = p_actor and m.direction = 'trimis' and m.channel in ('intern', 'intern_extern')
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

create function public.mail_record_send(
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
begin
  return query select * from public.mail_record_send_as(
    (select public.current_profile_id()), p_mailbox, p_message, p_object_key, p_size, p_has_attachments, p_subject,
    p_sender_name, p_party_name, p_party_email, p_party_lookup, p_target_profile, p_target_mailbox, p_external,
    p_rfc_message_id, p_reply_to, p_draft
  );
end;
$$;

create function public.mail_save_draft(
  p_mailbox uuid,
  p_draft uuid,
  p_message uuid,
  p_object_key text,
  p_size integer,
  p_has_attachments boolean,
  p_subject text,
  p_party_name text,
  p_draft_spec text,
  p_reply_to uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
begin
  perform public.mail_assert_access(v_actor, p_mailbox);
  if p_message is null or p_object_key is distinct from 'mail/' || p_message::text
    or p_size is null or p_size not between 0 and 26214400 or p_has_attachments is null
    or not public.is_sealed_text(p_subject, 4096) or not public.is_sealed_text(p_draft_spec, 4096)
    or (p_party_name is not null and not public.is_sealed_text(p_party_name, 1024)) then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  if p_draft is not null then
    update public.mail_messages
    set object_key = p_object_key, size_bytes = p_size, has_attachments = p_has_attachments, subject = p_subject,
        party_name = p_party_name, draft_spec = p_draft_spec, updated_at = now()
    where id = p_draft and mailbox_id = p_mailbox and folder = 'draft';
    if not found then
      raise exception 'Ciorna nu mai există' using errcode = '22023';
    end if;
    return p_draft;
  end if;
  if (select count(*) from public.mail_messages where mailbox_id = p_mailbox and folder = 'draft') >= 200 then
    raise exception 'Prea multe ciorne' using errcode = '23514';
  end if;
  insert into public.mail_messages (
    id, mailbox_id, folder, direction, channel, subject, party_name, object_key, size_bytes, has_attachments,
    reply_to_id, draft_spec, read_at, created_by
  ) values (
    p_message, p_mailbox, 'draft', 'trimis', 'intern', p_subject, p_party_name, p_object_key, p_size, p_has_attachments,
    (select m.id from public.mail_messages m where m.id = p_reply_to and m.mailbox_id = p_mailbox), p_draft_spec, now(), v_actor
  );
  return p_message;
end;
$$;

-- Rezultatul trimiterii externe (doar din `in_asteptare`).
create function public.mail_set_delivery(p_message uuid, p_status public.mail_delivery, p_error text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_mailbox uuid;
begin
  select mailbox_id into v_mailbox from public.mail_messages where id = p_message;
  perform public.mail_assert_access((select public.current_profile_id()), v_mailbox);
  if p_status not in ('acceptat', 'esuat', 'incert') or char_length(p_error) > 200 then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  update public.mail_messages
  set delivery = p_status, delivery_error = p_error, delivery_attempts = delivery_attempts + 1, updated_at = now()
  where id = p_message and delivery = 'in_asteptare';
  if not found then
    raise exception 'Starea livrării s-a schimbat' using errcode = '22023';
  end if;
end;
$$;

-- Retrimitere explicită a unui mesaj extern eșuat sau incert (poate produce duplicate dacă rezultatul era incert).
create function public.mail_retry_delivery(p_message uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_mailbox uuid;
begin
  select mailbox_id into v_mailbox from public.mail_messages where id = p_message;
  perform public.mail_assert_access((select public.current_profile_id()), v_mailbox);
  update public.mail_messages
  set delivery = 'in_asteptare', delivery_error = null, updated_at = now()
  where id = p_message and direction = 'trimis' and delivery in ('esuat', 'incert') and party_lookup is not null
    and delivery_attempts < 5 and folder <> 'deleted';
  if not found then
    raise exception 'Mesajul nu poate fi retrimis' using errcode = '22023';
  end if;
end;
$$;

-- Anunț către toți enoriașii: o copie în căsuța internă a fiecărui utilizator activ (același obiect) și, opțional,
-- trimiterea externă către cei cu e-mail, prin coada procesată de Worker.
create function public.mail_record_broadcast(
  p_mailbox uuid,
  p_message uuid,
  p_object_key text,
  p_size integer,
  p_has_attachments boolean,
  p_subject text,
  p_sender_name text,
  p_party_name text,
  p_external boolean,
  p_rfc_message_id text
)
returns table (recipients integer, external_recipients integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_box public.mailboxes;
  v_recipients integer;
  v_external integer := 0;
begin
  perform public.mail_assert_access(v_actor, p_mailbox);
  select * into v_box from public.mailboxes where id = p_mailbox;
  if v_box.kind = 'intern' or not public.has_function('corespondenta.anunturi') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_message is null or p_object_key is distinct from 'mail/' || p_message::text
    or p_size is null or p_size not between 0 and 26214400 or p_has_attachments is null or p_external is null
    or not public.is_sealed_text(p_subject, 4096) or not public.is_sealed_text(p_sender_name, 1024)
    or not public.is_sealed_text(p_party_name, 1024) or char_length(p_rfc_message_id) > 998 then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  if p_external and (select domain from public.mail_settings) is null then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if (
    select count(*) from public.mail_messages m
    where m.created_by = v_actor and m.channel = 'anunt' and m.direction = 'trimis'
      and m.created_at > now() - interval '1 day'
  ) >= 5 then
    raise exception 'Limită de trimitere atinsă' using errcode = '54000';
  end if;

  insert into public.mail_messages (
    id, mailbox_id, folder, direction, channel, subject, party_name, object_key, size_bytes, has_attachments,
    rfc_message_id, read_at, delivery, created_by
  ) values (
    p_message, p_mailbox, 'sent', 'trimis', 'anunt', p_subject, p_party_name, p_object_key, p_size, p_has_attachments,
    p_rfc_message_id, now(), case when p_external then 'in_asteptare'::public.mail_delivery else 'intern' end, v_actor
  );

  with recipients as (
    select p.id, public.mail_internal_mailbox(p.id) as mailbox_id
    from public.profiles p
    where p.is_active and p.id <> v_actor and p.id is distinct from v_box.owner_profile_id
      and public.profile_has_function(p.id, 'corespondenta.mesaje')
  )
  insert into public.mail_messages (
    mailbox_id, folder, direction, channel, subject, party_name, party_profile_id, party_mailbox_id, object_key,
    size_bytes, has_attachments, rfc_message_id, delivery, created_by
  )
  select r.mailbox_id, 'inbox', 'primit', 'anunt', p_subject, p_sender_name,
    case when v_box.kind = 'parohie' then null else v_box.owner_profile_id end, p_mailbox, p_object_key,
    p_size, p_has_attachments, p_rfc_message_id, 'intern', v_actor
  from recipients r
  where r.mailbox_id <> p_mailbox;
  get diagnostics v_recipients = row_count;

  if p_external then
    insert into public.mail_outbox (message_id, profile_id, from_name)
    select p_message, p.id, p_sender_name
    from public.profiles p
    where p.is_active and p.email_lookup is not null and p.id <> v_actor
      and public.profile_has_function(p.id, 'corespondenta.mesaje');
    get diagnostics v_external = row_count;
    if v_external = 0 then
      update public.mail_messages set delivery = 'intern' where id = p_message;
    end if;
  end if;

  return query select v_recipients, v_external;
end;
$$;

create function public.mail_broadcast_progress(p_message uuid)
returns table (status text, total bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_mailbox uuid;
begin
  select mailbox_id into v_mailbox from public.mail_messages where id = p_message;
  perform public.mail_assert_access((select public.current_profile_id()), v_mailbox);
  return query select o.status, count(*) from public.mail_outbox o where o.message_id = p_message group by o.status;
end;
$$;

-- Agendă ---------------------------------------------------------------------------------------------------------------

create function public.mail_contacts_list(p_mailbox uuid)
returns table (
  id uuid,
  email text,
  name text,
  account_id bigint,
  status public.mail_contact_status,
  categories text,
  last_activity_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform public.mail_assert_access((select public.current_profile_id()), p_mailbox);
  return query
  select c.id, c.email, coalesce(c.name, p.display_name), p.account_id, c.status, c.categories, c.last_activity_at
  from public.mail_contacts c
  left join public.profiles p on p.id = c.profile_id
  where c.mailbox_id = p_mailbox
  order by c.last_activity_at desc
  limit 5000;
end;
$$;

create function public.mail_contact_activity(p_mailbox uuid, p_contacts uuid[])
returns table (contact_id uuid, direction public.mail_direction, channel public.mail_channel, created_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform public.mail_assert_access((select public.current_profile_id()), p_mailbox);
  if p_contacts is null or cardinality(p_contacts) > 100 then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  return query
  select c.id, e.direction, e.channel, e.created_at
  from public.mail_contacts c
  cross join lateral (
    select m.direction, m.channel, m.created_at from public.mail_messages m
    where m.mailbox_id = p_mailbox and m.folder <> 'draft'
      and ((c.profile_id is not null and m.party_profile_id = c.profile_id)
        or (c.profile_id is null and m.party_lookup = c.email_lookup))
    order by m.created_at desc
    limit 5
  ) e
  where c.mailbox_id = p_mailbox and c.id = any (p_contacts);
end;
$$;

create function public.mail_update_contact(p_contact uuid, p_action text, p_categories text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_mailbox uuid;
begin
  select mailbox_id into v_mailbox from public.mail_contacts where id = p_contact;
  perform public.mail_assert_access((select public.current_profile_id()), v_mailbox);
  if p_action = 'blocheaza' then
    update public.mail_contacts set status = 'blocat' where id = p_contact;
  elsif p_action = 'spam' then
    update public.mail_contacts set status = 'spam' where id = p_contact;
  elsif p_action = 'deblocheaza' then
    update public.mail_contacts set status = 'activ' where id = p_contact;
  elsif p_action = 'sterge' then
    delete from public.mail_contacts where id = p_contact;
  elsif p_action = 'categorii' and (p_categories is null or public.is_sealed_text(p_categories, 8192)) then
    update public.mail_contacts set categories = p_categories where id = p_contact;
  else
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
end;
$$;

-- Setările titularului: redirecționarea către o căsuță privată (ex. Gmail).
create function public.mail_set_forwarding(p_mailbox uuid, p_enabled boolean, p_address text, p_lookup text)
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
  update public.mailboxes
  set forward_enabled = p_enabled,
      forward_address = p_address,
      forward_lookup = p_lookup,
      forward_verified = forward_verified and forward_lookup is not distinct from p_lookup,
      updated_at = now()
  where id = p_mailbox;
end;
$$;

-- Șabloane ------------------------------------------------------------------------------------------------------------

create function public.mail_templates_list()
returns table (id uuid, name text, subject text, body text, updated_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_actor uuid := (select public.current_profile_id());
begin
  if v_actor is null or not (
    public.has_function('dezvoltator.corespondenta')
    or exists (
      select 1 from public.mailboxes m
      where m.kind <> 'intern' and m.is_active and public.mail_profile_can_access(v_actor, m.id)
    )
  ) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query select t.id, t.name, t.subject, t.body, t.updated_at from public.mail_templates t order by lower(t.name);
end;
$$;

-- Developer ------------------------------------------------------------------------------------------------------------

create function public.mail_assert_developer()
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.has_function('dezvoltator.corespondenta') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
end;
$$;

create function public.mail_admin_settings()
returns table (domain text, relay_local text, inbound_enabled boolean, updated_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform public.mail_assert_developer();
  return query select s.domain, s.relay_local, s.inbound_enabled, s.updated_at from public.mail_settings s;
end;
$$;

create function public.mail_admin_save_settings(p_domain text, p_relay_local text, p_inbound_enabled boolean)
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
      updated_by = (select public.current_profile_id()), updated_at = now();
end;
$$;

create function public.mail_admin_mailboxes()
returns table (
  mailbox_id uuid,
  kind public.mailbox_kind,
  name text,
  local_part text,
  owner_account_id bigint,
  owner_name text,
  is_active boolean,
  forward_enabled boolean,
  forward_address text,
  forward_verified boolean,
  members jsonb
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
  select m.id, m.kind, m.name, m.local_part, p.account_id, p.display_name, m.is_active, m.forward_enabled,
    m.forward_address, m.forward_verified,
    coalesce((
      select jsonb_agg(jsonb_build_object('account_id', mp.account_id, 'display_name', mp.display_name) order by mp.account_id)
      from public.mailbox_members mm join public.profiles mp on mp.id = mm.profile_id
      where mm.mailbox_id = m.id
    ), '[]'::jsonb)
  from public.mailboxes m
  left join public.profiles p on p.id = m.owner_profile_id
  where m.kind <> 'intern'
  order by m.kind, m.created_at;
end;
$$;

create function public.mail_admin_create_mailbox(
  p_kind public.mailbox_kind,
  p_name text,
  p_owner_account bigint,
  p_local_part text,
  p_local_lookup text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_id uuid;
begin
  perform public.mail_assert_developer();
  if p_kind = 'intern' or p_kind is null or not public.is_sealed_pair(p_local_part, p_local_lookup, true)
    or (p_kind = 'parohie' and (p_name is null or p_owner_account is not null))
    or (p_kind = 'preot' and (p_name is not null or p_owner_account is null)) then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  if p_kind = 'preot' then
    select id into v_owner from public.profiles where account_id = p_owner_account and is_active and role = 'preot';
    if v_owner is null then
      raise exception 'Contul nu aparține unui preot activ' using errcode = '22023';
    end if;
  end if;
  insert into public.mailboxes (kind, name, owner_profile_id, local_part, local_lookup)
  values (p_kind, btrim(p_name), v_owner, p_local_part, p_local_lookup)
  returning id into v_id;
  return v_id;
end;
$$;

create function public.mail_admin_update_mailbox(p_mailbox uuid, p_is_active boolean, p_forward_verified boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.mail_assert_developer();
  update public.mailboxes
  set is_active = coalesce(p_is_active, is_active),
      forward_verified = case when forward_address is null then false else coalesce(p_forward_verified, forward_verified) end,
      updated_at = now()
  where id = p_mailbox and kind <> 'intern';
  if not found then
    raise exception 'Căsuță inexistentă' using errcode = '22023';
  end if;
end;
$$;

create function public.mail_admin_set_member(p_mailbox uuid, p_account bigint, p_member boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_profile uuid;
begin
  perform public.mail_assert_developer();
  select id into v_profile from public.profiles where account_id = p_account and is_active;
  if v_profile is null or p_member is null
    or not exists (select 1 from public.mailboxes where id = p_mailbox and kind <> 'intern') then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  if p_member then
    insert into public.mailbox_members (mailbox_id, profile_id, added_by)
    values (p_mailbox, v_profile, (select public.current_profile_id()))
    on conflict do nothing;
  else
    delete from public.mailbox_members where mailbox_id = p_mailbox and profile_id = v_profile;
  end if;
end;
$$;

create function public.mail_admin_save_template(p_id uuid, p_name text, p_subject text, p_body text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  perform public.mail_assert_developer();
  if p_id is null then
    insert into public.mail_templates (name, subject, body, updated_by)
    values (btrim(p_name), coalesce(p_subject, ''), coalesce(p_body, ''), (select public.current_profile_id()))
    returning id into v_id;
    return v_id;
  end if;
  update public.mail_templates
  set name = btrim(p_name), subject = coalesce(p_subject, ''), body = coalesce(p_body, ''),
      updated_by = (select public.current_profile_id()), updated_at = now()
  where id = p_id;
  if not found then
    raise exception 'Șablon inexistent' using errcode = '22023';
  end if;
  return p_id;
end;
$$;

create function public.mail_admin_delete_template(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.mail_assert_developer();
  delete from public.mail_templates where id = p_id;
end;
$$;

-- Worker (cheia secretă): recepție, redirecționare, coada anunțurilor, curățarea stocării ------------------------

create function public.mail_inbound_settings()
returns table (domain text, relay_local text, inbound_enabled boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select s.domain, s.relay_local, s.inbound_enabled from public.mail_settings s;
$$;

create function public.mail_inbound_route(p_local_lookup text, p_sender_lookup text)
returns table (
  mailbox_id uuid,
  kind public.mailbox_kind,
  forward_address text,
  contact_status public.mail_contact_status
)
language sql
stable
security definer
set search_path = ''
as $$
  select m.id, m.kind,
    case when m.forward_enabled and m.forward_verified then m.forward_address end,
    (select c.status from public.mail_contacts c
     where c.mailbox_id = m.id and c.profile_id is null and c.email_lookup = p_sender_lookup)
  from public.mailboxes m
  cross join public.mail_settings s
  where s.inbound_enabled and m.is_active and m.kind <> 'intern' and m.local_lookup = p_local_lookup;
$$;

create function public.mail_ingest(
  p_mailbox uuid,
  p_message uuid,
  p_object_key text,
  p_size integer,
  p_has_attachments boolean,
  p_subject text,
  p_party_name text,
  p_party_email text,
  p_party_lookup text,
  p_rfc_message_id text,
  p_in_reply_to text,
  p_content_hash text,
  p_folder text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_thread uuid;
  v_id uuid;
begin
  if not exists (select 1 from public.mailboxes where id = p_mailbox and is_active and kind <> 'intern')
    or p_object_key is distinct from 'mail/' || p_message::text or p_size not between 0 and 26214400
    or not public.is_sealed_text(p_subject, 4096) or not public.is_sealed_pair(p_party_email, p_party_lookup, true)
    or (p_party_name is not null and not public.is_sealed_text(p_party_name, 1024))
    or p_folder not in ('inbox', 'deleted') or p_content_hash !~ '^[0-9a-f]{64}$'
    or char_length(p_rfc_message_id) > 998 or char_length(p_in_reply_to) > 998 then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  if exists (select 1 from public.mail_messages where mailbox_id = p_mailbox and content_hash = p_content_hash) then
    return null;
  end if;
  if p_in_reply_to is not null then
    select thread_id into v_thread from public.mail_messages
    where mailbox_id = p_mailbox and rfc_message_id = p_in_reply_to
    order by created_at desc limit 1;
  end if;
  insert into public.mail_messages (
    id, mailbox_id, folder, direction, channel, subject, party_name, party_email, party_lookup, object_key,
    size_bytes, has_attachments, rfc_message_id, thread_id, content_hash
  ) values (
    p_message, p_mailbox, p_folder, 'primit', 'extern', p_subject, p_party_name, p_party_email, p_party_lookup,
    p_object_key, p_size, p_has_attachments, p_rfc_message_id, coalesce(v_thread, gen_random_uuid()), p_content_hash
  ) returning id into v_id;
  perform public.mail_touch_contact(p_mailbox, null, p_party_email, p_party_lookup, p_party_name);
  return v_id;
end;
$$;

-- Expeditorul unui mesaj trimis la adresa de redirecționare: titularul căsuței cu adresa privată verificată.
create function public.mail_relay_sender(p_forward_lookup text)
returns table (mailbox_id uuid, owner_profile_id uuid, owner_name text, local_part text)
language sql
stable
security definer
set search_path = ''
as $$
  select m.id, m.owner_profile_id, p.display_name, m.local_part
  from public.mailboxes m
  join public.profiles p on p.id = m.owner_profile_id and p.is_active
  cross join public.mail_settings s
  where s.inbound_enabled and m.kind = 'preot' and m.is_active and m.forward_verified and m.forward_lookup = p_forward_lookup;
$$;

create function public.mail_set_delivery_server(p_message uuid, p_status public.mail_delivery, p_error text)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.mail_messages
  set delivery = p_status, delivery_error = left(p_error, 200), delivery_attempts = delivery_attempts + 1, updated_at = now()
  where id = p_message and delivery = 'in_asteptare' and p_status in ('acceptat', 'esuat', 'incert');
$$;

create function public.mail_outbox_claim(p_limit integer)
returns table (
  outbox_id uuid,
  message_id uuid,
  object_key text,
  subject text,
  from_name text,
  from_local_part text,
  rfc_message_id text,
  recipient_email text
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  -- Revendicările vechi rămase neconfirmate nu se reiau automat (risc de duplicate).
  update public.mail_outbox set status = 'incert', last_error = 'revendicare expirată'
  where status = 'trimitere' and claimed_at < now() - interval '30 minutes';

  return query
  with claimed as (
    update public.mail_outbox o
    set status = 'trimitere', claimed_at = now(), attempts = o.attempts + 1
    where o.id in (
      select x.id from public.mail_outbox x where x.status = 'in_asteptare'
      order by x.created_at limit least(greatest(coalesce(p_limit, 0), 0), 100)
      for update skip locked
    )
    returning o.*
  )
  select c.id, c.message_id, m.object_key, m.subject, c.from_name, b.local_part, m.rfc_message_id, p.email
  from claimed c
  join public.mail_messages m on m.id = c.message_id
  join public.mailboxes b on b.id = m.mailbox_id
  join public.profiles p on p.id = c.profile_id;
end;
$$;

create function public.mail_outbox_result(p_outbox uuid, p_status text, p_error text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_message uuid;
begin
  update public.mail_outbox
  set status = p_status, last_error = left(p_error, 200)
  where id = p_outbox and status = 'trimitere' and p_status in ('acceptat', 'esuat', 'incert')
  returning message_id into v_message;
  if v_message is not null and not exists (
    select 1 from public.mail_outbox where message_id = v_message and status in ('in_asteptare', 'trimitere')
  ) then
    update public.mail_messages
    set delivery = case
          when exists (select 1 from public.mail_outbox where message_id = v_message and status in ('esuat', 'incert'))
            then 'incert'::public.mail_delivery
          else 'acceptat'::public.mail_delivery
        end,
        updated_at = now()
    where id = v_message and delivery = 'in_asteptare';
  end if;
end;
$$;

create function public.mail_trash_claim(p_limit integer)
returns setof text
language sql
stable
security definer
set search_path = ''
as $$
  select t.object_key from public.mail_object_trash t
  where not exists (select 1 from public.mail_messages m where m.object_key = t.object_key)
  order by t.queued_at limit least(greatest(coalesce(p_limit, 0), 0), 500);
$$;

create function public.mail_trash_done(p_keys text[])
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.mail_object_trash where object_key = any (p_keys);
$$;

-- Privilegii ---------------------------------------------------------------------------------------------------------

revoke execute on function
  public.is_sealed_text(text, integer),
  public.is_mail_folder_id(text),
  public.is_mail_object_key(text),
  public.mail_messages_release_object(),
  public.mail_profile_can_access(uuid, uuid),
  public.mail_assert_access(uuid, uuid),
  public.mail_internal_mailbox(uuid),
  public.mail_assert_folder(uuid, text),
  public.mail_touch_contact(uuid, uuid, text, text, text),
  public.mail_my_mailboxes(),
  public.mail_internal_recipients(),
  public.mail_resolve_account_as(uuid, uuid, bigint),
  public.mail_resolve_account(uuid, bigint),
  public.mail_folder_summary(uuid),
  public.mail_list(uuid, text, timestamptz, uuid, integer),
  public.mail_get(uuid),
  public.mail_set_read(uuid[], boolean),
  public.mail_move(uuid[], text),
  public.mail_purge(uuid[]),
  public.mail_folders_list(uuid),
  public.mail_create_folder(uuid, text),
  public.mail_delete_folder(uuid, text),
  public.mail_record_send_as(uuid, uuid, uuid, text, integer, boolean, text, text, text, text, text, uuid, uuid, boolean, text, uuid, uuid),
  public.mail_record_send(uuid, uuid, text, integer, boolean, text, text, text, text, text, uuid, uuid, boolean, text, uuid, uuid),
  public.mail_save_draft(uuid, uuid, uuid, text, integer, boolean, text, text, text, uuid),
  public.mail_set_delivery(uuid, public.mail_delivery, text),
  public.mail_retry_delivery(uuid),
  public.mail_record_broadcast(uuid, uuid, text, integer, boolean, text, text, text, boolean, text),
  public.mail_broadcast_progress(uuid),
  public.mail_contacts_list(uuid),
  public.mail_contact_activity(uuid, uuid[]),
  public.mail_update_contact(uuid, text, text),
  public.mail_set_forwarding(uuid, boolean, text, text),
  public.mail_templates_list(),
  public.mail_assert_developer(),
  public.mail_admin_settings(),
  public.mail_admin_save_settings(text, text, boolean),
  public.mail_admin_mailboxes(),
  public.mail_admin_create_mailbox(public.mailbox_kind, text, bigint, text, text),
  public.mail_admin_update_mailbox(uuid, boolean, boolean),
  public.mail_admin_set_member(uuid, bigint, boolean),
  public.mail_admin_save_template(uuid, text, text, text),
  public.mail_admin_delete_template(uuid),
  public.mail_inbound_settings(),
  public.mail_inbound_route(text, text),
  public.mail_ingest(uuid, uuid, text, integer, boolean, text, text, text, text, text, text, text, text),
  public.mail_relay_sender(text),
  public.mail_set_delivery_server(uuid, public.mail_delivery, text),
  public.mail_outbox_claim(integer),
  public.mail_outbox_result(uuid, text, text),
  public.mail_trash_claim(integer),
  public.mail_trash_done(text[])
from public, anon, authenticated;

grant execute on function
  public.mail_my_mailboxes(),
  public.mail_internal_recipients(),
  public.mail_resolve_account(uuid, bigint),
  public.mail_folder_summary(uuid),
  public.mail_list(uuid, text, timestamptz, uuid, integer),
  public.mail_get(uuid),
  public.mail_set_read(uuid[], boolean),
  public.mail_move(uuid[], text),
  public.mail_purge(uuid[]),
  public.mail_folders_list(uuid),
  public.mail_create_folder(uuid, text),
  public.mail_delete_folder(uuid, text),
  public.mail_record_send(uuid, uuid, text, integer, boolean, text, text, text, text, text, uuid, uuid, boolean, text, uuid, uuid),
  public.mail_save_draft(uuid, uuid, uuid, text, integer, boolean, text, text, text, uuid),
  public.mail_set_delivery(uuid, public.mail_delivery, text),
  public.mail_retry_delivery(uuid),
  public.mail_record_broadcast(uuid, uuid, text, integer, boolean, text, text, text, boolean, text),
  public.mail_broadcast_progress(uuid),
  public.mail_contacts_list(uuid),
  public.mail_contact_activity(uuid, uuid[]),
  public.mail_update_contact(uuid, text, text),
  public.mail_set_forwarding(uuid, boolean, text, text),
  public.mail_templates_list(),
  public.mail_admin_settings(),
  public.mail_admin_save_settings(text, text, boolean),
  public.mail_admin_mailboxes(),
  public.mail_admin_create_mailbox(public.mailbox_kind, text, bigint, text, text),
  public.mail_admin_update_mailbox(uuid, boolean, boolean),
  public.mail_admin_set_member(uuid, bigint, boolean),
  public.mail_admin_save_template(uuid, text, text, text),
  public.mail_admin_delete_template(uuid)
to authenticated;

grant execute on function
  public.mail_resolve_account_as(uuid, uuid, bigint),
  public.mail_record_send_as(uuid, uuid, uuid, text, integer, boolean, text, text, text, text, text, uuid, uuid, boolean, text, uuid, uuid),
  public.mail_inbound_settings(),
  public.mail_inbound_route(text, text),
  public.mail_ingest(uuid, uuid, text, integer, boolean, text, text, text, text, text, text, text, text),
  public.mail_relay_sender(text),
  public.mail_set_delivery_server(uuid, public.mail_delivery, text),
  public.mail_outbox_claim(integer),
  public.mail_outbox_result(uuid, text, text),
  public.mail_trash_claim(integer),
  public.mail_trash_done(text[])
to service_role;
