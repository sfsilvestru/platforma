-- Grupuri de utilizatori: Familie și Social.
-- * Familie: un enoriaș cu `familie.administrare` (acordată de un preot care are `familie.acordare` de la developer)
--   își creează familia, adaugă enoriași existenți (cu acordul lor) și creează membri noi, cu sau fără acces propriu,
--   în limita unei cote aprobate de un administrator (`grupuri.aprobare`).
-- * Social: orice enoriaș (`grupuri_sociale.solicitare`) poate solicita un grup; grupul, cota de conturi noi și fiecare
--   enoriaș existent adăugat se aprobă de un administrator, iar enoriașul adăugat trebuie să accepte.
-- Administratorul grupului poate programa la spovedanie, în numele lor, membrii activi ai grupului.
-- O persoană poate face parte dintr-o singură familie și din oricâte grupuri sociale.
-- Numele grupurilor sunt date personale: se stochează criptate (`pd1.`), ca numele vizuale.

insert into public.app_functions (key, kind) values
  ('familie.administrare', 'moderare'),
  ('familie.acordare', 'administrare'),
  ('grupuri_sociale.solicitare', 'baza'),
  ('grupuri.aprobare', 'administrare');

create type public.group_kind as enum ('familie', 'social');
create type public.group_status as enum ('in_asteptare', 'aprobat', 'respins');

create table public.groups (
  id uuid primary key default gen_random_uuid(),
  kind public.group_kind not null,
  name text not null check (public.is_sealed_value(name)),
  owner_id uuid not null references public.profiles (id) on delete cascade,
  status public.group_status not null,
  -- Numărul de conturi noi pe care administratorul grupului le poate crea (aprobat) și cererea curentă.
  member_quota_approved integer not null default 0 check (member_quota_approved between 0 and 50),
  member_quota_requested integer not null default 0 check (member_quota_requested between 0 and 50),
  decided_by uuid references public.profiles (id) on delete set null,
  decided_at timestamptz,
  created_at timestamptz not null default now()
);

create index groups_owner_idx on public.groups (owner_id);

create table public.group_members (
  group_id uuid not null references public.groups (id) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  group_kind public.group_kind not null,
  created_by_group boolean not null default false,
  added_by uuid references public.profiles (id) on delete set null,
  added_at timestamptz not null default now(),
  -- Acordul membrului (enoriașii existenți acceptă din profil) și aprobarea (necesară la grupurile sociale).
  consented_at timestamptz,
  approved_at timestamptz,
  approved_by uuid references public.profiles (id) on delete set null,
  primary key (group_id, profile_id)
);

create unique index group_members_single_family on public.group_members (profile_id) where group_kind = 'familie';
create index group_members_profile_idx on public.group_members (profile_id);

alter table public.groups enable row level security;
alter table public.group_members enable row level security;
revoke all on public.groups, public.group_members from anon, authenticated;

-- Acordarea dreptului de administrare a familiei ------------------------------

create or replace function public.set_user_function(p_user uuid, p_key text, p_granted boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor public.profiles;
  v_target public.profiles;
  v_kind public.function_kind;
begin
  select * into v_actor from public.profiles where id = (select public.current_profile_id());
  if not found then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;

  select kind into v_kind from public.app_functions where key = p_key;
  if not found or v_kind not in ('moderare', 'administrare') then
    raise exception 'Funcția nu poate fi acordată explicit' using errcode = '22023';
  end if;

  select * into v_target from public.profiles where id = p_user;
  if not found then
    raise exception 'Utilizator inexistent' using errcode = '22023';
  end if;

  if p_granted and p_key = 'familie.acordare' and v_target.role <> 'preot' then
    raise exception 'Doar preoții pot acorda administrarea familiei' using errcode = '22023';
  end if;
  if p_granted and p_key = 'familie.administrare' and (v_target.role <> 'enorias' or v_target.is_developer) then
    raise exception 'Doar enoriașii pot administra o familie' using errcode = '22023';
  end if;

  if not v_actor.is_developer and not (
    case when p_key = 'familie.administrare' then
      v_actor.role = 'preot'
      and v_target.id <> v_actor.id
      and public.profile_has_function(v_actor.id, 'familie.acordare')
    else
      v_kind = 'moderare'
      and v_target.role = 'enorias'
      and v_target.id <> v_actor.id
      and public.profile_has_function(v_actor.id, 'privilegii.delegare_moderare')
    end
  ) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;

  if p_granted then
    insert into public.user_functions (user_id, function_key, granted_by)
    values (p_user, p_key, v_actor.id)
    on conflict (user_id, function_key) do nothing;
  else
    delete from public.user_functions where user_id = p_user and function_key = p_key;
  end if;
end;
$$;

-- Preotul identifică enoriașul după ID-ul contului, comunicat de acesta.
create function public.set_family_admin(p_account_id bigint, p_granted boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_target uuid;
begin
  if not public.has_function('familie.acordare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  select id into v_target from public.profiles where account_id = p_account_id and is_active;
  if not found then
    raise exception 'Cont inexistent' using errcode = '22023';
  end if;
  perform public.set_user_function(v_target, 'familie.administrare', p_granted);
end;
$$;

create function public.family_admins_list()
returns table (profile_id uuid, display_name text, account_id bigint, granted_at timestamptz, has_family boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.has_function('familie.acordare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query
  select p.id, p.display_name, p.account_id, uf.granted_at,
    exists (select 1 from public.groups g where g.owner_id = p.id and g.kind = 'familie')
  from public.user_functions uf
  join public.profiles p on p.id = uf.user_id
  where uf.function_key = 'familie.administrare'
  order by uf.granted_at desc;
end;
$$;

-- Starea grupurilor și reprezentarea -----------------------------------------

create function public.group_is_active(p_group uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.groups g
    join public.profiles owner on owner.id = g.owner_id and owner.is_active
    where g.id = p_group and g.status = 'aprobat'
      and public.profile_has_function(
        owner.id,
        case g.kind when 'familie' then 'familie.administrare' else 'grupuri_sociale.solicitare' end
      )
  );
$$;

create function public.profile_represents(p_actor uuid, p_profile uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(p_actor <> p_profile, false) and exists (
    select 1
    from public.groups g
    join public.group_members m on m.group_id = g.id
    join public.profiles target on target.id = m.profile_id and target.is_active and target.role = 'enorias'
    where g.owner_id = p_actor and m.profile_id = p_profile
      and m.consented_at is not null and m.approved_at is not null
      and public.group_is_active(g.id)
  );
$$;

create function public.can_represent(p_profile uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.profile_represents((select public.current_profile_id()), p_profile);
$$;

-- Grupul administrat de utilizatorul curent, activ; altfel eroare.
create function public.owned_active_group(p_group uuid)
returns public.groups
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_group public.groups;
begin
  select * into v_group from public.groups where id = p_group and owner_id = (select public.current_profile_id());
  if not found or not public.group_is_active(p_group) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return v_group;
end;
$$;

-- Crearea grupurilor ------------------------------------------------------------

create function public.create_family_group(p_name text, p_requested_quota integer)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor public.profiles;
  v_group uuid;
begin
  select * into v_actor from public.profiles where id = (select public.current_profile_id()) for update;
  if not found or v_actor.role <> 'enorias' or v_actor.is_developer
    or not public.profile_has_function(v_actor.id, 'familie.administrare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if not public.is_sealed_value(p_name) or p_requested_quota is null or p_requested_quota not between 0 and 20 then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  if exists (select 1 from public.group_members where profile_id = v_actor.id and group_kind = 'familie') then
    raise exception 'Faceți deja parte dintr-o familie' using errcode = '23505';
  end if;

  -- Dreptul acordat de preot ține loc de aprobare a familiei; cota de membri noi se aprobă separat.
  insert into public.groups (kind, name, owner_id, status, member_quota_requested)
  values ('familie', p_name, v_actor.id, 'aprobat', p_requested_quota)
  returning id into v_group;
  insert into public.group_members (group_id, profile_id, group_kind, added_by, consented_at, approved_at)
  values (v_group, v_actor.id, 'familie', v_actor.id, now(), now());
  return v_group;
end;
$$;

create function public.request_social_group(p_name text, p_requested_quota integer)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor public.profiles;
  v_group uuid;
begin
  select * into v_actor from public.profiles where id = (select public.current_profile_id()) for update;
  if not found or v_actor.role <> 'enorias' or v_actor.is_developer
    or not public.profile_has_function(v_actor.id, 'grupuri_sociale.solicitare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if not public.is_sealed_value(p_name) or p_requested_quota is null or p_requested_quota not between 0 and 20 then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  if (
    select count(*) from public.groups
    where owner_id = v_actor.id and kind = 'social' and status in ('in_asteptare', 'aprobat')
  ) >= 5 then
    raise exception 'Ați atins numărul maxim de grupuri sociale' using errcode = '23514';
  end if;

  insert into public.groups (kind, name, owner_id, status, member_quota_requested)
  values ('social', p_name, v_actor.id, 'in_asteptare', p_requested_quota)
  returning id into v_group;
  insert into public.group_members (group_id, profile_id, group_kind, added_by, consented_at, approved_at)
  values (v_group, v_actor.id, 'social', v_actor.id, now(), now());
  return v_group;
end;
$$;

create function public.request_group_quota(p_group uuid, p_quota integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_group public.groups := public.owned_active_group(p_group);
begin
  if p_quota is null or p_quota not between 1 and 50 or p_quota <= v_group.member_quota_approved then
    raise exception 'Cotă invalidă' using errcode = '22023';
  end if;
  update public.groups set member_quota_requested = p_quota where id = p_group;
end;
$$;

-- Membri ------------------------------------------------------------------------

create function public.invite_existing_to_group(p_group uuid, p_account_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_group public.groups := public.owned_active_group(p_group);
  v_target public.profiles;
begin
  select * into v_target from public.profiles where account_id = p_account_id;
  if not found or not v_target.is_active or v_target.role <> 'enorias' or v_target.is_developer
    or v_target.id = v_group.owner_id then
    raise exception 'Cont invalid' using errcode = '22023';
  end if;

  insert into public.group_members (group_id, profile_id, group_kind, added_by, approved_at)
  values (
    p_group, v_target.id, v_group.kind, v_group.owner_id,
    case when v_group.kind = 'familie' then now() end
  );
end;
$$;

create function public.create_group_member(
  p_group uuid,
  p_display_name text,
  p_display_name_lookup text,
  p_email text,
  p_email_lookup text,
  p_phone text,
  p_phone_lookup text
)
returns table (profile_id uuid, account_id bigint)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_group public.groups;
  v_profile public.profiles;
begin
  select * into v_group from public.groups
  where id = p_group and owner_id = (select public.current_profile_id())
  for update;
  if not found or not public.group_is_active(p_group) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if not public.is_sealed_pair(p_display_name, p_display_name_lookup, true)
    or not public.is_sealed_pair(p_email, p_email_lookup, false)
    or not public.is_sealed_pair(p_phone, p_phone_lookup, false) then
    raise exception 'Date personale necriptate sau invalide' using errcode = '22023';
  end if;
  if (
    select count(*) from public.group_members m where m.group_id = p_group and m.created_by_group
  ) >= v_group.member_quota_approved then
    raise exception 'Cota aprobată de membri noi a fost atinsă' using errcode = '23514';
  end if;
  perform public.assert_personal_data_sealed();

  insert into public.profiles (display_name, display_name_lookup, email, email_lookup, phone, phone_lookup, role)
  values (p_display_name, p_display_name_lookup, p_email, p_email_lookup, p_phone, p_phone_lookup, 'enorias')
  returning * into v_profile;
  insert into public.group_members (
    group_id, profile_id, group_kind, created_by_group, added_by, consented_at, approved_at
  )
  values (p_group, v_profile.id, v_group.kind, true, v_group.owner_id, now(), now());

  return query select v_profile.id, v_profile.account_id;
end;
$$;

create function public.respond_group_invitation(p_group uuid, p_accept boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
begin
  if v_actor is null or p_accept is null then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_accept then
    update public.group_members set consented_at = now()
    where group_id = p_group and profile_id = v_actor and consented_at is null;
  else
    delete from public.group_members
    where group_id = p_group and profile_id = v_actor and consented_at is null;
  end if;
  if not found then
    raise exception 'Invitație inexistentă' using errcode = '22023';
  end if;
end;
$$;

-- Retragerea acordului: membrul poate părăsi oricând grupul (administratorul grupului nu).
create function public.leave_group(p_group uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.group_members m
  using public.groups g
  where m.group_id = p_group and g.id = m.group_id
    and m.profile_id = (select public.current_profile_id())
    and g.owner_id <> m.profile_id;
  if not found then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
end;
$$;

-- Membrii creați fără acces propriu nu pot fi eliminați (ar rămâne fără reprezentant); pentru ei se cere ștergerea contului.
create function public.remove_group_member(p_group uuid, p_profile uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member public.group_members;
  v_has_access boolean;
begin
  if not exists (select 1 from public.groups where id = p_group and owner_id = (select public.current_profile_id())) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  select m.* into v_member from public.group_members m where m.group_id = p_group and m.profile_id = p_profile;
  if not found or p_profile = (select public.current_profile_id()) then
    raise exception 'Membru inexistent' using errcode = '22023';
  end if;
  select auth_user_id is not null into v_has_access from public.profiles where id = p_profile;
  if v_member.created_by_group and not v_has_access then
    raise exception 'Membrul nu are acces propriu' using errcode = '23514';
  end if;
  delete from public.group_members where group_id = p_group and profile_id = p_profile;
end;
$$;

-- Consultare --------------------------------------------------------------------

create function public.my_groups()
returns table (
  group_id uuid,
  kind public.group_kind,
  name text,
  status public.group_status,
  is_owner boolean,
  is_active boolean,
  quota_approved integer,
  quota_requested integer,
  created_members bigint,
  member_state text,
  owner_display_name text,
  owner_account_id bigint
)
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
  return query
  select g.id, g.kind, g.name, g.status, g.owner_id = v_actor, public.group_is_active(g.id),
    g.member_quota_approved, g.member_quota_requested,
    (select count(*) from public.group_members c where c.group_id = g.id and c.created_by_group),
    case
      when m.consented_at is null then 'acord'
      when m.approved_at is null then 'aprobare'
      else 'activ'
    end,
    owner.display_name, owner.account_id
  from public.group_members m
  join public.groups g on g.id = m.group_id
  join public.profiles owner on owner.id = g.owner_id
  where m.profile_id = v_actor
  order by g.kind, g.created_at;
end;
$$;

create function public.group_members_list(p_group uuid)
returns table (
  profile_id uuid,
  display_name text,
  account_id bigint,
  is_owner boolean,
  created_by_group boolean,
  has_own_access boolean,
  consented boolean,
  approved boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.groups where id = p_group and owner_id = (select public.current_profile_id()))
    and not public.has_function('grupuri.aprobare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query
  select p.id, p.display_name, p.account_id, g.owner_id = p.id, m.created_by_group,
    p.auth_user_id is not null, m.consented_at is not null, m.approved_at is not null
  from public.group_members m
  join public.groups g on g.id = m.group_id
  join public.profiles p on p.id = m.profile_id
  where m.group_id = p_group
  order by g.owner_id = p.id desc, m.added_at;
end;
$$;

create function public.represented_members()
returns table (
  profile_id uuid,
  display_name text,
  account_id bigint,
  has_own_access boolean,
  group_kind public.group_kind,
  group_name text
)
language sql
stable
security definer
set search_path = ''
as $$
  select distinct on (p.id) p.id, p.display_name, p.account_id, p.auth_user_id is not null, g.kind, g.name
  from public.groups g
  join public.group_members m on m.group_id = g.id
  join public.profiles p on p.id = m.profile_id
  where g.owner_id = (select public.current_profile_id())
    and public.profile_represents(g.owner_id, p.id)
  order by p.id, g.kind;
$$;

-- Aprobări --------------------------------------------------------------------

create function public.group_approvals()
returns table (
  item_type text,
  group_id uuid,
  group_kind public.group_kind,
  group_name text,
  owner_display_name text,
  owner_account_id bigint,
  member_id uuid,
  member_display_name text,
  member_account_id bigint,
  quota_approved integer,
  quota_requested integer,
  requested_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.has_function('grupuri.aprobare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query
  select case when g.status = 'in_asteptare' then 'grup' else 'cota' end,
    g.id, g.kind, g.name, owner.display_name, owner.account_id,
    null::uuid, null::text, null::bigint, g.member_quota_approved, g.member_quota_requested, g.created_at
  from public.groups g
  join public.profiles owner on owner.id = g.owner_id
  where g.status = 'in_asteptare'
    or (g.status = 'aprobat' and g.member_quota_requested > g.member_quota_approved)
  union all
  select 'membru', g.id, g.kind, g.name, owner.display_name, owner.account_id,
    p.id, p.display_name, p.account_id, null::integer, null::integer, m.added_at
  from public.group_members m
  join public.groups g on g.id = m.group_id and g.status = 'aprobat'
  join public.profiles owner on owner.id = g.owner_id
  join public.profiles p on p.id = m.profile_id
  where m.approved_at is null
  order by 12;
end;
$$;

-- Decide asupra unui grup în așteptare sau, pentru un grup aprobat, asupra cererii de cotă.
create function public.decide_group_request(p_group uuid, p_approve boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_group public.groups;
begin
  if not public.has_function('grupuri.aprobare') or p_approve is null then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  select * into v_group from public.groups where id = p_group for update;
  if not found then
    raise exception 'Grup inexistent' using errcode = '22023';
  end if;
  if v_group.owner_id = v_actor then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;

  if v_group.status = 'in_asteptare' then
    update public.groups
    set status = case when p_approve then 'aprobat'::public.group_status else 'respins'::public.group_status end,
        member_quota_approved = case when p_approve then member_quota_requested else member_quota_approved end,
        decided_by = v_actor, decided_at = now()
    where id = p_group;
  elsif v_group.status = 'aprobat' and v_group.member_quota_requested > v_group.member_quota_approved then
    update public.groups
    set member_quota_approved = case when p_approve then member_quota_requested else member_quota_approved end,
        member_quota_requested = case when p_approve then member_quota_requested else member_quota_approved end,
        decided_by = v_actor, decided_at = now()
    where id = p_group;
  else
    raise exception 'Nu există o cerere în așteptare' using errcode = '22023';
  end if;
end;
$$;

create function public.decide_group_member(p_group uuid, p_profile uuid, p_approve boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
begin
  if not public.has_function('grupuri.aprobare') or p_approve is null
    or exists (select 1 from public.groups where id = p_group and owner_id = v_actor) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_approve then
    update public.group_members set approved_at = now(), approved_by = v_actor
    where group_id = p_group and profile_id = p_profile and approved_at is null;
  else
    delete from public.group_members
    where group_id = p_group and profile_id = p_profile and approved_at is null;
  end if;
  if not found then
    raise exception 'Cerere inexistentă' using errcode = '22023';
  end if;
end;
$$;

-- Programare la spovedanie în numele unui membru -------------------------------

-- Verifică dreptul de a acționa pentru `p_profile` și întoarce profilul (enoriaș activ cu acces la programare).
create function public.confession_subject(p_profile uuid)
returns public.profiles
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_subject public.profiles;
begin
  if not public.has_function('spovedanie.programare') or not public.can_represent(p_profile) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  select * into v_subject from public.profiles where id = p_profile and is_active and role = 'enorias';
  if not found or not public.profile_has_function(p_profile, 'spovedanie.programare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return v_subject;
end;
$$;

create function public.confession_assignment_for(p_profile uuid)
returns table (
  assigned_priest_key text,
  assigned_priest_name text,
  minimum_booking_interval_days integer,
  upcoming_other_bookings bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_subject public.profiles := public.confession_subject(p_profile);
begin
  return query
  select v_subject.confession_priest_key, priest.display_name,
    coalesce(priest.minimum_booking_interval_days, 5),
    (
      select count(*)
      from public.confession_bookings booking
      join public.confession_slots slot on slot.id = booking.slot_id
      where booking.profile_id = v_subject.id
        and slot.starts_at > (now() at time zone 'Europe/Bucharest')
        and (v_subject.confession_priest_key is null or slot.priest_key <> v_subject.confession_priest_key)
    )
  from (select 1) as one
  left join public.confession_priests priest on priest.priest_key = v_subject.confession_priest_key;
end;
$$;

create function public.set_confession_priest_for(p_profile uuid, p_priest_key text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_subject public.profiles := public.confession_subject(p_profile);
  v_cancelled integer;
begin
  if not exists (select 1 from public.confession_priests where priest_key = p_priest_key) then
    raise exception 'Preot invalid' using errcode = '22023';
  end if;
  perform 1 from public.profiles where id = v_subject.id for update;

  with removed as (
    delete from public.confession_bookings booking
    using public.confession_slots slot
    where booking.slot_id = slot.id
      and booking.profile_id = v_subject.id
      and slot.priest_key <> p_priest_key
      and slot.starts_at > (now() at time zone 'Europe/Bucharest')
    returning booking.id
  )
  select count(*)::integer into v_cancelled from removed;

  update public.profiles set confession_priest_key = p_priest_key where id = v_subject.id;
  return v_cancelled;
end;
$$;

-- Sesiunile de la duhovnicul membrului, cu locurile libere și programarea membrului (fără identitatea altora).
create function public.confession_sessions_for(p_profile uuid, p_from date, p_until date)
returns table (
  slot_id uuid,
  starts_at timestamp,
  ends_at timestamp,
  seat_count integer,
  minutes_per_seat integer,
  free_seats integer,
  blocked boolean,
  restricted boolean,
  member_booking_id uuid,
  member_seat_number integer
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_subject public.profiles := public.confession_subject(p_profile);
  v_minimum_days integer;
begin
  if p_from is null or p_until is null or p_until < p_from or p_until - p_from > 31 then
    raise exception 'Interval invalid' using errcode = '22023';
  end if;
  if v_subject.confession_priest_key is null then
    return;
  end if;
  select c.minimum_booking_interval_days into v_minimum_days
  from public.confession_priests c where c.priest_key = v_subject.confession_priest_key;

  return query
  select s.id, s.starts_at, s.ends_at, s.seat_count, s.minutes_per_seat,
    s.seat_count - (select count(*)::integer from public.confession_bookings b where b.slot_id = s.id),
    exists (
      select 1 from public.confession_blocks block
      where block.priest_key = s.priest_key and block.starts_at < s.ends_at and block.ends_at > s.starts_at
    ),
    exists (
      select 1
      from public.confession_bookings booking
      join public.confession_slots other on other.id = booking.slot_id
      where booking.profile_id = v_subject.id
        and other.priest_key = s.priest_key
        and other.id <> s.id
        and other.starts_at::date between s.starts_at::date - (v_minimum_days - 1) and s.starts_at::date + (v_minimum_days - 1)
    ),
    mine.id, mine.seat_number
  from public.confession_slots s
  left join public.confession_bookings mine on mine.slot_id = s.id and mine.profile_id = v_subject.id
  where s.priest_key = v_subject.confession_priest_key
    and s.starts_at < (p_until + 1)::timestamp
    and s.ends_at > p_from::timestamp
    and s.starts_at > (now() at time zone 'Europe/Bucharest')
  order by s.starts_at;
end;
$$;

create function public.book_first_confession_seat_for(p_profile uuid, p_slot uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_subject public.profiles := public.confession_subject(p_profile);
  v_slot public.confession_slots;
  v_seat_number integer;
begin
  select * into v_slot from public.confession_slots where id = p_slot for update;
  if not found or v_slot.starts_at <= (now() at time zone 'Europe/Bucharest') then
    raise exception 'Interval indisponibil' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.confession_blocks block
    where block.priest_key = v_slot.priest_key
      and block.starts_at < v_slot.ends_at and block.ends_at > v_slot.starts_at
  ) then
    raise exception 'Interval indisponibil' using errcode = '23P01';
  end if;
  if exists (select 1 from public.confession_bookings where slot_id = p_slot and profile_id = v_subject.id) then
    raise exception 'Membrul are deja o programare în acest interval' using errcode = '23505';
  end if;

  select candidate.seat_number into v_seat_number
  from generate_series(1, v_slot.seat_count) as candidate(seat_number)
  where not exists (
    select 1 from public.confession_bookings booking
    where booking.slot_id = p_slot and booking.seat_number = candidate.seat_number
  )
  order by candidate.seat_number
  limit 1;
  if v_seat_number is null then
    raise exception 'Nu mai sunt locuri disponibile' using errcode = '23505';
  end if;

  -- Triggerul `confession_bookings_schedule_days` aplică duhovnicul asignat și intervalul minim al membrului.
  insert into public.confession_bookings (slot_id, profile_id, seat_number)
  values (p_slot, v_subject.id, v_seat_number);
  return v_seat_number;
end;
$$;

create or replace function public.cancel_confession_booking(p_booking uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.confession_bookings b
  using public.confession_slots s
  where b.id = p_booking and b.slot_id = s.id
    and (
      b.profile_id = (select public.current_profile_id())
      or public.can_manage_confession(s.priest_key)
      or (public.has_function('spovedanie.programare') and public.can_represent(b.profile_id))
    );
  if not found then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
end;
$$;

-- Privilegii ------------------------------------------------------------------

revoke execute on function
  public.set_family_admin(bigint, boolean),
  public.family_admins_list(),
  public.group_is_active(uuid),
  public.profile_represents(uuid, uuid),
  public.can_represent(uuid),
  public.owned_active_group(uuid),
  public.create_family_group(text, integer),
  public.request_social_group(text, integer),
  public.request_group_quota(uuid, integer),
  public.invite_existing_to_group(uuid, bigint),
  public.create_group_member(uuid, text, text, text, text, text, text),
  public.respond_group_invitation(uuid, boolean),
  public.leave_group(uuid),
  public.remove_group_member(uuid, uuid),
  public.my_groups(),
  public.group_members_list(uuid),
  public.represented_members(),
  public.group_approvals(),
  public.decide_group_request(uuid, boolean),
  public.decide_group_member(uuid, uuid, boolean),
  public.confession_subject(uuid),
  public.confession_assignment_for(uuid),
  public.set_confession_priest_for(uuid, text),
  public.confession_sessions_for(uuid, date, date),
  public.book_first_confession_seat_for(uuid, uuid)
from public, anon, authenticated;

grant execute on function
  public.set_family_admin(bigint, boolean),
  public.family_admins_list(),
  public.can_represent(uuid),
  public.create_family_group(text, integer),
  public.request_social_group(text, integer),
  public.request_group_quota(uuid, integer),
  public.invite_existing_to_group(uuid, bigint),
  public.create_group_member(uuid, text, text, text, text, text, text),
  public.respond_group_invitation(uuid, boolean),
  public.leave_group(uuid),
  public.remove_group_member(uuid, uuid),
  public.my_groups(),
  public.group_members_list(uuid),
  public.represented_members(),
  public.group_approvals(),
  public.decide_group_request(uuid, boolean),
  public.decide_group_member(uuid, uuid, boolean),
  public.confession_assignment_for(uuid),
  public.set_confession_priest_for(uuid, text),
  public.confession_sessions_for(uuid, date, date),
  public.book_first_confession_seat_for(uuid, uuid)
to authenticated;
