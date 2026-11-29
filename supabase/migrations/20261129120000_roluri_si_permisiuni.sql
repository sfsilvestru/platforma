-- Fundația pentru conturi, roluri și funcții (privilegii).
-- Regulile de acces sunt aplicate în baza de date. Identitatea curentă se obține doar prin
-- public.current_profile_id(), singurul punct care depinde de furnizorul de autentificare.

create type public.user_role as enum ('enorias', 'preot');
create type public.function_kind as enum ('baza', 'moderare', 'administrare', 'dezvoltare');

-- Profiluri ----------------------------------------------------------------

create table public.profiles (
  id uuid primary key default gen_random_uuid(),
  -- ID-ul unic al contului, vizibil utilizatorului; nu se modifică și nu se reutilizează.
  account_id bigint generated always as identity (start with 100001) unique,
  -- Contul tehnic din furnizorul de autentificare (azi Supabase Auth), gestionat de adaptor.
  auth_user_id uuid unique references auth.users (id) on delete set null,
  display_name text not null check (char_length(btrim(display_name)) between 2 and 80),
  email text check (email = lower(email) and email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
  phone text check (phone ~ '^\+[1-9][0-9]{7,14}$'),
  role public.user_role not null default 'enorias',
  is_admin boolean not null default false,
  -- Se setează doar prin SQL sau pentru contul developer definit în variabilele Workerului.
  is_developer boolean not null default false,
  is_env_developer boolean not null default false,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint profiles_admin_only_preot check (not is_admin or role = 'preot'),
  constraint profiles_env_developer check (not is_env_developer or is_developer)
);

-- Numele vizual, e-mailul și telefonul sunt identificatori de autentificare, deci unici.
create unique index profiles_display_name_unique on public.profiles (lower(btrim(display_name)));
create unique index profiles_email_unique on public.profiles (email) where email is not null;
create unique index profiles_phone_unique on public.profiles (phone) where phone is not null;
create unique index profiles_single_env_developer on public.profiles (is_env_developer) where is_env_developer;

create function public.profiles_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.id <> old.id or new.account_id <> old.account_id then
    raise exception 'ID-ul contului nu poate fi modificat' using errcode = '22023';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

create trigger profiles_before_update
before update on public.profiles
for each row execute function public.profiles_before_update();

create function public.current_profile_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select p.id from public.profiles p
  where p.auth_user_id = (select auth.uid()) and p.is_active;
$$;

-- Catalogul de funcții (sincronizat cu src/lib/permissions/catalog.ts) ----

create table public.app_functions (
  key text primary key check (key ~ '^[a-z0-9_]+(\.[a-z0-9_]+)+$'),
  kind public.function_kind not null,
  enabled boolean not null default true,
  created_at timestamptz not null default now()
);

insert into public.app_functions (key, kind) values
  ('avizier.vizualizare', 'baza'),
  ('spovedanie.programare', 'baza'),
  ('cateheza_copii.vizualizare', 'baza'),
  ('cateheza_adulti.vizualizare', 'baza'),
  ('pomelnic.trimitere', 'baza'),
  ('avizier.anunturi_gestionare', 'moderare'),
  ('program.editare', 'moderare'),
  ('spovedanie.gestionare', 'moderare'),
  ('cateheza.gestionare', 'moderare'),
  ('pomelnic.gestionare', 'moderare'),
  ('utilizatori.creare_manuala', 'moderare'),
  ('utilizatori.invitare', 'administrare'),
  ('privilegii.delegare_moderare', 'administrare'),
  ('dezvoltator.panou', 'dezvoltare'),
  ('dezvoltator.privilegii', 'dezvoltare'),
  ('dezvoltator.functii', 'dezvoltare');

-- Funcții acordate explicit ----------------------------------------------

create table public.user_functions (
  user_id uuid not null references public.profiles (id) on delete cascade,
  function_key text not null references public.app_functions (key) on delete cascade,
  granted_by uuid references public.profiles (id) on delete set null,
  granted_at timestamptz not null default now(),
  primary key (user_id, function_key)
);

create index user_functions_function_key_idx on public.user_functions (function_key);

create function public.user_functions_validate()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.app_functions f
    where f.key = new.function_key and f.kind in ('moderare', 'administrare')
  ) then
    raise exception 'Funcția % nu poate fi acordată explicit', new.function_key using errcode = '22023';
  end if;
  return new;
end;
$$;

create trigger user_functions_validate
before insert or update on public.user_functions
for each row execute function public.user_functions_validate();

-- Evaluarea permisiunilor -------------------------------------------------

create function public.profile_has_function(p_user uuid, p_key text)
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
      when p.is_admin then true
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

create function public.has_function(p_key text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.profile_has_function((select public.current_profile_id()), p_key);
$$;

create function public.my_functions()
returns setof text
language sql
stable
security definer
set search_path = ''
as $$
  select f.key from public.app_functions f
  where public.profile_has_function((select public.current_profile_id()), f.key)
  order by f.key;
$$;

create function public.my_profile()
returns table (
  id uuid,
  account_id bigint,
  display_name text,
  role public.user_role,
  is_admin boolean,
  is_developer boolean,
  is_active boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.account_id, p.display_name, p.role, p.is_admin, p.is_developer, p.is_active
  from public.profiles p
  where p.id = (select public.current_profile_id());
$$;

create function public.can_view_all_profiles()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = (select public.current_profile_id()) and (p.is_developer or p.is_admin)
  );
$$;

-- Operații de modificare (singura cale de scriere pentru clienți) --------

create function public.set_user_function(p_user uuid, p_key text, p_granted boolean)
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

  if not v_actor.is_developer and not (
    v_kind = 'moderare'
    and v_target.role = 'enorias'
    and v_target.id <> v_actor.id
    and public.profile_has_function(v_actor.id, 'privilegii.delegare_moderare')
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

create function public.set_user_access(p_user uuid, p_role public.user_role, p_is_admin boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.profiles where id = (select public.current_profile_id()) and is_developer
  ) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_is_admin and p_role <> 'preot' then
    raise exception 'Doar preoții pot primi titlul de administrator' using errcode = '22023';
  end if;

  update public.profiles set role = p_role, is_admin = p_is_admin where id = p_user;
  if not found then
    raise exception 'Utilizator inexistent' using errcode = '22023';
  end if;
end;
$$;

create function public.set_function_enabled(p_key text, p_enabled boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.profiles where id = (select public.current_profile_id()) and is_developer
  ) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;

  update public.app_functions set enabled = p_enabled where key = p_key;
  if not found then
    raise exception 'Funcție inexistentă' using errcode = '22023';
  end if;
end;
$$;

-- Row Level Security și privilegii ---------------------------------------

alter table public.profiles enable row level security;
alter table public.app_functions enable row level security;
alter table public.user_functions enable row level security;

revoke all on public.profiles, public.app_functions, public.user_functions from anon, authenticated;
grant select on public.profiles, public.app_functions, public.user_functions to authenticated;

create policy profiles_select on public.profiles
for select to authenticated
using (id = (select public.current_profile_id()) or public.can_view_all_profiles());

create policy app_functions_select on public.app_functions
for select to authenticated
using (true);

create policy user_functions_select on public.user_functions
for select to authenticated
using (user_id = (select public.current_profile_id()) or public.can_view_all_profiles());

revoke execute on function
  public.profiles_before_update(),
  public.current_profile_id(),
  public.user_functions_validate(),
  public.profile_has_function(uuid, text),
  public.has_function(text),
  public.my_functions(),
  public.my_profile(),
  public.can_view_all_profiles(),
  public.set_user_function(uuid, text, boolean),
  public.set_user_access(uuid, public.user_role, boolean),
  public.set_function_enabled(text, boolean)
from public, anon, authenticated;

grant execute on function
  public.current_profile_id(),
  public.has_function(text),
  public.my_functions(),
  public.my_profile(),
  public.can_view_all_profiles(),
  public.set_user_function(uuid, text, boolean),
  public.set_user_access(uuid, public.user_role, boolean),
  public.set_function_enabled(text, boolean)
to authenticated;
