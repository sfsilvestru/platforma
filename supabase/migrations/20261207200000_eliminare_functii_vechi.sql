-- Elimină funcțiile rămase fără interfață: dreptul de a acorda administrarea familiei, aprobarea grupurilor
-- sociale (acum în „Familii și grupuri sociale”) și cererile de ștergere (înlocuite de ștergerea făcută de enoriaș).

-- Grupul social este aprobat la creare; membrii invitați nu mai așteaptă și aprobarea parohiei, doar acordul lor.
update public.group_members set approved_at = now() where approved_at is null;

create or replace function public.invite_existing_to_group(p_group uuid, p_account_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_group public.groups := public.owned_active_group(p_group);
  v_actor uuid := (select public.current_profile_id());
  v_target public.profiles;
begin
  select * into v_target from public.profiles where account_id = p_account_id;
  if not found or not v_target.is_active or v_target.role <> 'enorias' or v_target.is_developer or v_target.id = v_actor then
    raise exception 'Cont invalid' using errcode = '22023';
  end if;
  if exists (select 1 from public.group_members where group_id = p_group and profile_id = v_target.id) then
    raise exception 'Membrul este deja în grup' using errcode = '23505';
  end if;
  if exists (select 1 from public.group_members where profile_id = v_target.id and group_kind = v_group.kind) then
    raise exception 'Membrul este deja într-un grup de acest tip' using errcode = '23505';
  end if;
  insert into public.group_members (group_id, profile_id, group_kind, added_by, approved_at)
  values (p_group, v_target.id, v_group.kind, v_actor, now());
end;
$$;

create or replace function public.delete_own_account(p_profile uuid)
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
  perform public.log_user_admin('autostergere', (select public.current_profile_id()), p_profile);
end;
$$;

create or replace function public.personal_data_export_owner_flag(p_profile uuid)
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
        'actualizat_la', p.updated_at,
        'sters_la', p.self_deleted_at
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
    'exportat_la', now()
  );
end;
$$;

drop function public.set_family_admin(bigint, boolean);
drop function public.family_admins_list();
drop function public.group_approvals();
drop function public.decide_group_request(uuid, boolean);
drop function public.decide_group_member(uuid, uuid, boolean);
drop function public.account_deletion_requests_list();
drop function public.request_account_deletion(uuid);
drop function public.cancel_account_deletion(uuid);
drop function public.account_deletion_requested_at(uuid);
drop function public.delete_profile_account(uuid);
drop table public.account_deletion_requests;

-- Acordările existente dispar odată cu funcțiile (cheie externă cu ștergere în cascadă).
delete from public.app_functions where key in ('familie.acordare', 'grupuri.aprobare', 'utilizatori.stergere');
