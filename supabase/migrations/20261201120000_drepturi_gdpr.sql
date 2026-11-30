-- Drepturile persoanei vizate (GDPR): exportul datelor proprii (art. 15, 20) și cererea de ștergere a contului
-- (art. 17), procesată de un administrator (`utilizatori.stergere`) sau de developer.
-- Administratorul unui grup poate exercita aceste drepturi pentru membrii creați de el fără acces propriu.

insert into public.app_functions (key, kind) values
  ('utilizatori.stergere', 'administrare');

create table public.account_deletion_requests (
  profile_id uuid primary key references public.profiles (id) on delete cascade,
  requested_by uuid references public.profiles (id) on delete set null,
  requested_at timestamptz not null default now()
);

alter table public.account_deletion_requests enable row level security;
revoke all on public.account_deletion_requests from anon, authenticated;

-- Persoana însăși sau reprezentantul unui membru fără acces propriu.
create function public.can_exercise_data_rights(p_profile uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_profile is not null and (
    p_profile = (select public.current_profile_id())
    or (
      public.can_represent(p_profile)
      and exists (select 1 from public.profiles where id = p_profile and auth_user_id is null)
    )
  );
$$;

create function public.personal_data_export(p_profile uuid)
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
        'preot', c.display_name, 'inceput', s.starts_at, 'sfarsit', s.ends_at,
        'loc', b.seat_number, 'creata_la', b.created_at
      ) order by s.starts_at), '[]'::jsonb)
      from public.confession_bookings b
      join public.confession_slots s on s.id = b.slot_id
      join public.confession_priests c on c.priest_key = s.priest_key
      where b.profile_id = p_profile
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
    'cerere_stergere', (select r.requested_at from public.account_deletion_requests r where r.profile_id = p_profile),
    'exportat_la', now()
  );
end;
$$;

create function public.account_deletion_requested_at(p_profile uuid)
returns timestamptz
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.can_exercise_data_rights(p_profile) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return (select requested_at from public.account_deletion_requests where profile_id = p_profile);
end;
$$;

create function public.request_account_deletion(p_profile uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.can_exercise_data_rights(p_profile) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if exists (select 1 from public.profiles where id = p_profile and is_developer) then
    raise exception 'Contul developer nu se șterge prin cerere' using errcode = '22023';
  end if;
  insert into public.account_deletion_requests (profile_id, requested_by)
  values (p_profile, (select public.current_profile_id()))
  on conflict (profile_id) do nothing;
end;
$$;

create function public.cancel_account_deletion(p_profile uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.can_exercise_data_rights(p_profile) then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  delete from public.account_deletion_requests where profile_id = p_profile;
end;
$$;

create function public.account_deletion_requests_list()
returns table (
  profile_id uuid,
  display_name text,
  account_id bigint,
  role public.user_role,
  has_own_access boolean,
  requested_at timestamptz,
  requested_by_self boolean,
  blocking_members bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.has_function('utilizatori.stergere') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  return query
  select p.id, p.display_name, p.account_id, p.role, p.auth_user_id is not null, r.requested_at,
    r.requested_by = p.id,
    (
      select count(*) from public.groups g
      join public.group_members m on m.group_id = g.id and m.profile_id <> g.owner_id and m.created_by_group
      join public.profiles member on member.id = m.profile_id and member.auth_user_id is null
      where g.owner_id = p.id
    )
  from public.account_deletion_requests r
  join public.profiles p on p.id = r.profile_id
  order by r.requested_at;
end;
$$;

-- Șterge profilul și datele legate (programări, funcții, grupuri administrate, invitații); întoarce contul tehnic
-- din furnizorul de autentificare, pe care serverul îl șterge apoi prin adaptor.
create function public.delete_profile_account(p_profile uuid)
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

  delete from public.invitations
  where accepted_profile = p_profile or (v_target.email_lookup is not null and email_lookup = v_target.email_lookup);
  delete from public.profiles where id = p_profile;
  return v_target.auth_user_id;
end;
$$;

revoke execute on function
  public.can_exercise_data_rights(uuid),
  public.personal_data_export(uuid),
  public.account_deletion_requested_at(uuid),
  public.request_account_deletion(uuid),
  public.cancel_account_deletion(uuid),
  public.account_deletion_requests_list(),
  public.delete_profile_account(uuid)
from public, anon, authenticated;

grant execute on function
  public.personal_data_export(uuid),
  public.account_deletion_requested_at(uuid),
  public.request_account_deletion(uuid),
  public.cancel_account_deletion(uuid),
  public.account_deletion_requests_list(),
  public.delete_profile_account(uuid)
to authenticated;
