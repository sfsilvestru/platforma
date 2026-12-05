-- Cateheza copii: programe (grupe) gestionate de cei cu `cateheza_copii.gestionare`; înscrierea copiilor de către
-- administratorul familiei sau al grupului social (pentru membrii reprezentați) ori a enoriașului însuși; întâlniri
-- adăugate ca ciorne și publicate împreună, cu o notificare push per destinatar: copilul și membrii grupului din care
-- a fost ales la înscriere, cu excepția celor care au renunțat la notificările de cateheză ale membrilor.
-- Numele coordonatorului este o dată personală (text liber, criptat în Worker).

-- Funcțiile marcate `admin_implicit = false` nu sunt implicite pentru administratori: le acordă doar developerul.
alter table public.app_functions add column admin_implicit boolean not null default true;

insert into public.app_functions (key, kind, admin_implicit) values ('cateheza_copii.gestionare', 'administrare', false);

create or replace function public.profile_has_function(p_user uuid, p_key text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select case
      when not p.is_active then false
      when p.is_developer then true
      when not f.enabled then false
      when f.kind = 'baza' then true
      when f.kind = 'dezvoltare' then false
      when p.is_admin and f.admin_implicit then true
      else exists (
        select 1 from public.user_functions uf
        where uf.user_id = p.id and uf.function_key = f.key
      )
    end
    from public.profiles p
    join public.app_functions f on f.key = p_key
    where p.id = p_user
  ), false);
$$;

alter table public.push_outbox drop constraint push_outbox_topic_check;
alter table public.push_outbox add constraint push_outbox_topic_check
  check (topic in ('chemare', 'spovedanie', 'solicitare', 'cateheza'));

-- Tabele -------------------------------------------------------------------------

create table public.catechesis_programs (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(btrim(title)) between 2 and 120),
  coordinator text not null check (public.is_sealed_value(coordinator)),
  age_min smallint not null check (age_min between 0 and 18),
  age_max smallint not null check (age_max between 0 and 18),
  description text not null default '' check (char_length(description) <= 2000),
  enrollment_open boolean not null default true,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint catechesis_programs_ages check (age_min <= age_max)
);

create unique index catechesis_programs_title_unique on public.catechesis_programs (lower(btrim(title)));

-- `group_id` este grupul din care a fost ales copilul (null la înscrierea personală); îi stabilește pe cei care văd
-- înscrierea și primesc notificările.
create table public.catechesis_enrollments (
  id uuid primary key default gen_random_uuid(),
  program_id uuid not null references public.catechesis_programs (id) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  group_id uuid references public.groups (id) on delete set null,
  enrolled_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (program_id, profile_id)
);

create index catechesis_enrollments_profile_idx on public.catechesis_enrollments (profile_id);
create index catechesis_enrollments_group_idx on public.catechesis_enrollments (group_id);

-- Ora locală a parohiei (ca la spovedanie); `published_at` null = ciornă, nevăzută de enoriași.
create table public.catechesis_meetings (
  id uuid primary key default gen_random_uuid(),
  program_id uuid not null references public.catechesis_programs (id) on delete cascade,
  starts_at timestamp not null,
  ends_at timestamp not null,
  location text not null default '' check (char_length(location) <= 120),
  topic text not null default '' check (char_length(topic) <= 200),
  published_at timestamptz,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint catechesis_meetings_interval check (ends_at > starts_at and ends_at <= starts_at + interval '12 hours')
);

create index catechesis_meetings_program_idx on public.catechesis_meetings (program_id, starts_at);

-- Renunțarea la notificările de cateheză ale membrilor grupului: de la toți (`all_members`) sau doar de la cei aleși.
create table public.catechesis_push_optouts (
  profile_id uuid primary key references public.profiles (id) on delete cascade,
  all_members boolean not null,
  updated_at timestamptz not null default now()
);

create table public.catechesis_push_optout_members (
  profile_id uuid not null references public.catechesis_push_optouts (profile_id) on delete cascade,
  member_id uuid not null references public.profiles (id) on delete cascade,
  primary key (profile_id, member_id)
);

alter table public.catechesis_programs enable row level security;
alter table public.catechesis_enrollments enable row level security;
alter table public.catechesis_meetings enable row level security;
alter table public.catechesis_push_optouts enable row level security;
alter table public.catechesis_push_optout_members enable row level security;
revoke all on public.catechesis_programs, public.catechesis_enrollments, public.catechesis_meetings,
  public.catechesis_push_optouts, public.catechesis_push_optout_members
from anon, authenticated;

-- Reguli comune ---------------------------------------------------------------------

-- Cine vede înscrierea și primește notificările ei: copilul și, dacă a fost ales dintr-un grup activ din care face
-- încă parte, administratorul și membrii acceptați ai acelui grup (conturi active).
create function public.catechesis_audience(p_enrollment uuid)
returns table (profile_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  select e.profile_id
  from public.catechesis_enrollments e
  join public.profiles p on p.id = e.profile_id and p.is_active
  where e.id = p_enrollment
  union
  select x.id
  from public.catechesis_enrollments e
  join public.groups g on g.id = e.group_id
  join public.group_members child on child.group_id = g.id and child.profile_id = e.profile_id
    and child.consented_at is not null and child.approved_at is not null
  cross join lateral (
    select g.owner_id as id
    union
    select m.profile_id from public.group_members m
    where m.group_id = g.id and m.consented_at is not null and m.approved_at is not null
  ) x
  join public.profiles p on p.id = x.id and p.is_active
  where e.id = p_enrollment and public.group_is_active(g.id);
$$;

create function public.catechesis_push_muted(p_recipient uuid, p_child uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_recipient <> p_child and exists (
    select 1 from public.catechesis_push_optouts o
    where o.profile_id = p_recipient
      and (o.all_members or exists (
        select 1 from public.catechesis_push_optout_members om
        where om.profile_id = o.profile_id and om.member_id = p_child
      ))
  );
$$;

create function public.catechesis_require_manager()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
begin
  if v_actor is null or not public.has_function('cateheza_copii.gestionare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return v_actor;
end;
$$;

create function public.catechesis_require_viewer()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
begin
  if v_actor is null or not public.has_function('cateheza_copii.vizualizare') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return v_actor;
end;
$$;

-- Enoriași --------------------------------------------------------------------------

create function public.catechesis_programs_list()
returns table (
  program_id uuid,
  title text,
  coordinator text,
  age_min smallint,
  age_max smallint,
  description text,
  enrollment_open boolean,
  enrolled_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.catechesis_require_viewer();
  return query
  select c.id, c.title, c.coordinator, c.age_min, c.age_max, c.description, c.enrollment_open,
    (select count(*) from public.catechesis_enrollments e where e.program_id = c.id)
  from public.catechesis_programs c
  order by c.age_min, c.age_max, c.title;
end;
$$;

-- Persoanele pe care utilizatorul le poate înscrie: el însuși (enoriaș) și membrii pe care îi reprezintă, câte un rând
-- pentru fiecare grup administrat din care fac parte.
create function public.catechesis_enrollable_people()
returns table (
  profile_id uuid,
  display_name text,
  group_id uuid,
  group_kind public.group_kind,
  group_name text,
  enrolled_programs uuid[]
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.catechesis_require_viewer();
begin
  return query
  select p.id, p.display_name, null::uuid, null::public.group_kind, null::text,
    coalesce((select array_agg(e.program_id) from public.catechesis_enrollments e where e.profile_id = p.id), '{}')
  from public.profiles p
  where p.id = v_actor and p.role = 'enorias'
  union all
  select p.id, p.display_name, g.id, g.kind, g.name,
    coalesce((select array_agg(e.program_id) from public.catechesis_enrollments e where e.profile_id = p.id), '{}')
  from public.groups g
  join public.group_members m on m.group_id = g.id and m.consented_at is not null and m.approved_at is not null
  join public.profiles p on p.id = m.profile_id and p.is_active and p.role = 'enorias'
  where g.owner_id = v_actor and m.profile_id <> v_actor
    and public.group_is_active(g.id)
    and public.profile_has_function(p.id, 'cateheza_copii.vizualizare');
end;
$$;

create function public.enroll_catechesis(p_program uuid, p_profile uuid, p_group uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.catechesis_require_viewer();
  v_open boolean;
  v_id uuid;
begin
  select c.enrollment_open into v_open from public.catechesis_programs c where c.id = p_program for share;
  if not found or p_profile is null then
    raise exception 'Program inexistent' using errcode = '22023';
  end if;

  if p_profile = v_actor then
    if p_group is not null or not exists (
      select 1 from public.profiles p where p.id = v_actor and p.role = 'enorias'
    ) then
      raise exception 'Neautorizat' using errcode = '42501';
    end if;
  elsif p_group is null or not exists (
    select 1
    from public.groups g
    join public.group_members m on m.group_id = g.id and m.profile_id = p_profile
      and m.consented_at is not null and m.approved_at is not null
    join public.profiles p on p.id = m.profile_id and p.is_active and p.role = 'enorias'
    where g.id = p_group and g.owner_id = v_actor and public.group_is_active(g.id)
      and public.profile_has_function(p.id, 'cateheza_copii.vizualizare')
  ) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;

  if not v_open then
    raise exception 'Nu se mai fac înscrieri' using errcode = '23514';
  end if;

  insert into public.catechesis_enrollments (program_id, profile_id, group_id, enrolled_by)
  values (p_program, p_profile, p_group, v_actor)
  returning id into v_id;
  return v_id;
end;
$$;

-- Retragerea: copilul, administratorul grupului din care a fost ales, cine îl reprezintă sau gestionarul.
create function public.cancel_catechesis_enrollment(p_enrollment uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select public.current_profile_id());
  v_enrollment public.catechesis_enrollments;
begin
  if v_actor is null then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  select * into v_enrollment from public.catechesis_enrollments e where e.id = p_enrollment;
  if not found then
    raise exception 'Înscriere inexistentă' using errcode = '22023';
  end if;
  if not (
    v_enrollment.profile_id = v_actor
    or public.has_function('cateheza_copii.gestionare')
    or public.profile_represents(v_actor, v_enrollment.profile_id)
    or exists (
      select 1 from public.groups g
      where g.id = v_enrollment.group_id and g.owner_id = v_actor and public.group_is_active(g.id)
    )
  ) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  delete from public.catechesis_enrollments e where e.id = p_enrollment;
end;
$$;

-- Înscrierile vizibile utilizatorului, fiecare cu următoarea întâlnire publicată (în desfășurare sau viitoare).
create function public.my_catechesis()
returns table (
  enrollment_id uuid,
  program_id uuid,
  title text,
  coordinator text,
  profile_id uuid,
  display_name text,
  is_self boolean,
  can_cancel boolean,
  next_starts_at timestamp,
  next_ends_at timestamp,
  next_location text,
  next_topic text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.catechesis_require_viewer();
  v_now timestamp := (now() at time zone 'Europe/Bucharest');
begin
  return query
  select e.id, c.id, c.title, c.coordinator, p.id, p.display_name, p.id = v_actor,
    coalesce(p.id = v_actor or (g.owner_id = v_actor and public.group_is_active(g.id))
      or public.profile_represents(v_actor, p.id), false),
    n.starts_at, n.ends_at, n.location, n.topic
  from public.catechesis_enrollments e
  join public.catechesis_programs c on c.id = e.program_id
  join public.profiles p on p.id = e.profile_id
  left join public.groups g on g.id = e.group_id
  left join lateral (
    select mt.starts_at, mt.ends_at, mt.location, mt.topic
    from public.catechesis_meetings mt
    where mt.program_id = c.id and mt.published_at is not null and mt.ends_at > v_now
    order by mt.starts_at
    limit 1
  ) n on true
  where exists (select 1 from public.catechesis_audience(e.id) a where a.profile_id = v_actor)
  order by c.age_min, c.title;
end;
$$;

-- Membrii ale căror notificări de cateheză le primește utilizatorul (prin grup) și alegerea lui.
create function public.catechesis_notification_settings()
returns table (member_id uuid, display_name text, muted boolean, opted_out boolean, all_members boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.catechesis_require_viewer();
  v_optout public.catechesis_push_optouts;
begin
  select * into v_optout from public.catechesis_push_optouts o where o.profile_id = v_actor;
  return query
  select p.id, p.display_name,
    public.catechesis_push_muted(v_actor, p.id),
    v_optout.profile_id is not null,
    coalesce(v_optout.all_members, false)
  from public.profiles p
  where p.id <> v_actor and p.id in (
    select e.profile_id from public.catechesis_enrollments e
    where exists (select 1 from public.catechesis_audience(e.id) a where a.profile_id = v_actor)
  );
end;
$$;

-- Fără membri aleși, renunțarea se aplică tuturor membrilor.
create function public.set_catechesis_notification_optout(p_enabled boolean, p_members uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.catechesis_require_viewer();
  v_members uuid[] := coalesce(p_members, '{}');
begin
  if p_enabled is null or cardinality(v_members) > 50 then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  if not p_enabled then
    delete from public.catechesis_push_optouts o where o.profile_id = v_actor;
    return;
  end if;
  if exists (
    select 1 from unnest(v_members) as chosen(id)
    where chosen.id not in (select s.member_id from public.catechesis_notification_settings() s)
  ) then
    raise exception 'Membru invalid' using errcode = '22023';
  end if;
  insert into public.catechesis_push_optouts (profile_id, all_members)
  values (v_actor, cardinality(v_members) = 0)
  on conflict (profile_id) do update set all_members = excluded.all_members, updated_at = now();
  delete from public.catechesis_push_optout_members om where om.profile_id = v_actor;
  insert into public.catechesis_push_optout_members (profile_id, member_id)
  select distinct v_actor, chosen.id from unnest(v_members) as chosen(id);
end;
$$;

-- Gestionare ------------------------------------------------------------------------

create function public.catechesis_programs_admin()
returns table (
  program_id uuid,
  title text,
  coordinator text,
  age_min smallint,
  age_max smallint,
  description text,
  enrollment_open boolean,
  enrolled_count bigint,
  draft_count bigint,
  upcoming_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_now timestamp := (now() at time zone 'Europe/Bucharest');
begin
  perform public.catechesis_require_manager();
  return query
  select c.id, c.title, c.coordinator, c.age_min, c.age_max, c.description, c.enrollment_open,
    (select count(*) from public.catechesis_enrollments e where e.program_id = c.id),
    (select count(*) from public.catechesis_meetings m where m.program_id = c.id and m.published_at is null),
    (select count(*) from public.catechesis_meetings m
     where m.program_id = c.id and m.published_at is not null and m.ends_at > v_now)
  from public.catechesis_programs c
  order by c.age_min, c.age_max, c.title;
end;
$$;

create function public.save_catechesis_program(
  p_program uuid,
  p_title text,
  p_coordinator text,
  p_age_min integer,
  p_age_max integer,
  p_description text,
  p_enrollment_open boolean
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.catechesis_require_manager();
  v_id uuid;
begin
  if not public.is_sealed_value(p_coordinator) or p_enrollment_open is null then
    raise exception 'Date invalide' using errcode = '22023';
  end if;
  if p_program is null then
    insert into public.catechesis_programs (title, coordinator, age_min, age_max, description, enrollment_open, created_by)
    values (btrim(p_title), p_coordinator, p_age_min, p_age_max, coalesce(p_description, ''), p_enrollment_open, v_actor)
    returning id into v_id;
  else
    update public.catechesis_programs c
    set title = btrim(p_title), coordinator = p_coordinator, age_min = p_age_min, age_max = p_age_max,
      description = coalesce(p_description, ''), enrollment_open = p_enrollment_open, updated_at = now()
    where c.id = p_program
    returning c.id into v_id;
    if v_id is null then
      raise exception 'Program inexistent' using errcode = '22023';
    end if;
  end if;
  return v_id;
end;
$$;

create function public.delete_catechesis_program(p_program uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.catechesis_require_manager();
  delete from public.catechesis_programs c where c.id = p_program;
  if not found then
    raise exception 'Program inexistent' using errcode = '22023';
  end if;
end;
$$;

create function public.catechesis_enrollments_admin(p_program uuid)
returns table (
  enrollment_id uuid,
  profile_id uuid,
  display_name text,
  account_id bigint,
  group_kind public.group_kind,
  group_name text,
  has_access boolean,
  enrolled_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.catechesis_require_manager();
  return query
  select e.id, p.id, p.display_name, p.account_id, g.kind, g.name, p.auth_user_id is not null, e.created_at
  from public.catechesis_enrollments e
  join public.profiles p on p.id = e.profile_id
  left join public.groups g on g.id = e.group_id
  where e.program_id = p_program
  order by e.created_at;
end;
$$;

create function public.catechesis_meetings_admin(p_program uuid)
returns table (
  meeting_id uuid,
  starts_at timestamp,
  ends_at timestamp,
  location text,
  topic text,
  published_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.catechesis_require_manager();
  return query
  select m.id, m.starts_at, m.ends_at, m.location, m.topic, m.published_at
  from public.catechesis_meetings m
  where m.program_id = p_program
  order by m.starts_at;
end;
$$;

-- O întâlnire nouă este ciornă până la publicare; modificarea uneia publicate se vede imediat, fără notificare.
create function public.save_catechesis_meeting(
  p_meeting uuid,
  p_program uuid,
  p_starts_at timestamp,
  p_ends_at timestamp,
  p_location text,
  p_topic text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.catechesis_require_manager();
  v_id uuid;
begin
  if p_starts_at is null or p_ends_at is null then
    raise exception 'Interval invalid' using errcode = '22023';
  end if;
  if p_meeting is null then
    if not exists (select 1 from public.catechesis_programs c where c.id = p_program) then
      raise exception 'Program inexistent' using errcode = '22023';
    end if;
    insert into public.catechesis_meetings (program_id, starts_at, ends_at, location, topic, created_by)
    values (p_program, p_starts_at, p_ends_at, coalesce(btrim(p_location), ''), coalesce(btrim(p_topic), ''), v_actor)
    returning id into v_id;
  else
    update public.catechesis_meetings m
    set starts_at = p_starts_at, ends_at = p_ends_at,
      location = coalesce(btrim(p_location), ''), topic = coalesce(btrim(p_topic), '')
    where m.id = p_meeting and m.program_id = p_program
    returning m.id into v_id;
    if v_id is null then
      raise exception 'Întâlnire inexistentă' using errcode = '22023';
    end if;
  end if;
  return v_id;
end;
$$;

create function public.delete_catechesis_meeting(p_meeting uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.catechesis_require_manager();
  delete from public.catechesis_meetings m where m.id = p_meeting;
  if not found then
    raise exception 'Întâlnire inexistentă' using errcode = '22023';
  end if;
end;
$$;

-- Publică ciornele programului și pune în coadă câte o notificare push pentru fiecare destinatar (copilul și membrii
-- grupului lui care nu au renunțat), dacă cel puțin o întâlnire publicată nu s-a încheiat.
create function public.publish_catechesis_meetings(p_program uuid)
returns table (published integer, recipients integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := public.catechesis_require_manager();
  v_now timestamp := (now() at time zone 'Europe/Bucharest');
  v_published integer;
  v_upcoming integer;
  v_recipients integer := 0;
begin
  if not exists (select 1 from public.catechesis_programs c where c.id = p_program) then
    raise exception 'Program inexistent' using errcode = '22023';
  end if;
  with updated as (
    update public.catechesis_meetings m set published_at = now()
    where m.program_id = p_program and m.published_at is null
    returning m.ends_at
  )
  select count(*), count(*) filter (where u.ends_at > v_now) into v_published, v_upcoming from updated u;

  if v_upcoming > 0 then
    insert into public.push_outbox (profile_id, topic, created_by)
    select distinct a.profile_id, 'cateheza', v_actor
    from public.catechesis_enrollments e
    cross join lateral public.catechesis_audience(e.id) a
    where e.program_id = p_program
      and not public.catechesis_push_muted(a.profile_id, e.profile_id)
      and public.push_has_subscription(a.profile_id);
    get diagnostics v_recipients = row_count;
  end if;
  return query select v_published, v_recipients;
end;
$$;

-- Exportul datelor personale include înscrierile la cateheză și renunțarea la notificări --------------------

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
    'cateheza_copii', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'program', c.title, 'inscris_la', e.created_at,
        'inscriere', case when e.group_id is null then 'personală' else 'din grup' end
      ) order by e.created_at), '[]'::jsonb)
      from public.catechesis_enrollments e
      join public.catechesis_programs c on c.id = e.program_id
      where e.profile_id = p_profile
    ),
    'notificari_cateheza_membri', (
      select jsonb_build_object(
        'renuntat', true,
        'de_la_toti', o.all_members,
        'membri_alesi', (select count(*) from public.catechesis_push_optout_members om where om.profile_id = o.profile_id),
        'actualizat_la', o.updated_at
      )
      from public.catechesis_push_optouts o where o.profile_id = p_profile
    ),
    'cerere_stergere', (select r.requested_at from public.account_deletion_requests r where r.profile_id = p_profile),
    'exportat_la', now()
  );
end;
$$;

revoke execute on function
  public.catechesis_audience(uuid),
  public.catechesis_push_muted(uuid, uuid),
  public.catechesis_require_manager(),
  public.catechesis_require_viewer(),
  public.catechesis_programs_list(),
  public.catechesis_enrollable_people(),
  public.enroll_catechesis(uuid, uuid, uuid),
  public.cancel_catechesis_enrollment(uuid),
  public.my_catechesis(),
  public.catechesis_notification_settings(),
  public.set_catechesis_notification_optout(boolean, uuid[]),
  public.catechesis_programs_admin(),
  public.save_catechesis_program(uuid, text, text, integer, integer, text, boolean),
  public.delete_catechesis_program(uuid),
  public.catechesis_enrollments_admin(uuid),
  public.catechesis_meetings_admin(uuid),
  public.save_catechesis_meeting(uuid, uuid, timestamp, timestamp, text, text),
  public.delete_catechesis_meeting(uuid),
  public.publish_catechesis_meetings(uuid)
from public, anon, authenticated;

grant execute on function
  public.catechesis_programs_list(),
  public.catechesis_enrollable_people(),
  public.enroll_catechesis(uuid, uuid, uuid),
  public.cancel_catechesis_enrollment(uuid),
  public.my_catechesis(),
  public.catechesis_notification_settings(),
  public.set_catechesis_notification_optout(boolean, uuid[]),
  public.catechesis_programs_admin(),
  public.save_catechesis_program(uuid, text, text, integer, integer, text, boolean),
  public.delete_catechesis_program(uuid),
  public.catechesis_enrollments_admin(uuid),
  public.catechesis_meetings_admin(uuid),
  public.save_catechesis_meeting(uuid, uuid, timestamp, timestamp, text, text),
  public.delete_catechesis_meeting(uuid),
  public.publish_catechesis_meetings(uuid)
to authenticated;
