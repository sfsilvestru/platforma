-- Snapshot-ul managerial include prenumele și numele (criptate), pentru identificare la hover/atingere.

create or replace function public.group_management_snapshot()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  if not public.has_function('grupuri.gestionare') then raise exception 'Neautorizat' using errcode = '42501'; end if;
  select jsonb_build_object(
    'groups', coalesce((
      select jsonb_agg(jsonb_build_object(
        'group_id', g.id, 'kind', g.kind, 'name', g.name, 'status', g.status,
        'is_enabled', g.is_enabled, 'owner_id', g.owner_id,
        'members', coalesce((
          select jsonb_agg(jsonb_build_object(
            'profile_id', p.id, 'account_id', p.account_id, 'display_name', p.display_name,
            'last_name', p.last_name, 'first_name', p.first_name,
            'has_own_access', p.auth_user_id is not null, 'is_admin', m.is_admin,
            'created_by_group', m.created_by_group, 'consented', m.consented_at is not null,
            'approved', m.approved_at is not null, 'delegate_all_admins', m.delegate_all_admins
          ) order by m.is_admin desc, m.added_at)
          from public.group_members m join public.profiles p on p.id = m.profile_id where m.group_id = g.id
        ), '[]'::jsonb)
      ) order by g.kind, g.created_at)
      from public.groups g
    ), '[]'::jsonb),
    'group_requests', coalesce((
      select jsonb_agg(jsonb_build_object(
        'group_id', g.id, 'kind', g.kind, 'name', g.name, 'owner_id', owner.id,
        'owner_name', owner.display_name, 'owner_account_id', owner.account_id, 'requested_at', g.created_at
      ) order by g.created_at)
      from public.groups g join public.profiles owner on owner.id = g.owner_id
      where g.status = 'in_asteptare'
    ), '[]'::jsonb),
    'users', coalesce((
      select jsonb_agg(jsonb_build_object(
        'profile_id', p.id, 'account_id', p.account_id, 'display_name', p.display_name,
        'last_name', p.last_name, 'first_name', p.first_name,
        'email', p.email, 'has_own_access', p.auth_user_id is not null,
        'family_group_id', (select m.group_id from public.group_members m where m.profile_id = p.id and m.group_kind = 'familie' limit 1),
        'social_group_id', (select m.group_id from public.group_members m where m.profile_id = p.id and m.group_kind = 'social' limit 1),
        'orphaned', p.auth_user_id is null and not exists (
          select 1 from public.group_members m join public.groups g on g.id = m.group_id
          where m.profile_id = p.id and m.consented_at is not null and m.approved_at is not null and public.group_is_active(g.id)
        )
      ) order by p.account_id)
      from public.profiles p where p.role in ('enorias', 'preot') and not p.is_developer and (p.is_active or p.enrollment_pending)
    ), '[]'::jsonb),
    'requests', coalesce((
      select jsonb_agg(jsonb_build_object(
        'request_id', r.id, 'requested_by', r.requested_by, 'requester_name', requester.display_name,
        'requester_account_id', requester.account_id, 'group_id', r.group_id, 'group_kind', r.group_kind,
        'group_name', r.group_name, 'display_name', r.display_name, 'last_name', r.last_name,
        'first_name', r.first_name, 'email', r.email, 'phone', r.phone, 'requested_at', r.requested_at,
        'status', r.status, 'created_profile_id', r.created_profile_id
      ) order by r.requested_at)
      from public.group_member_requests r join public.profiles requester on requester.id = r.requested_by
      where r.status = 'in_asteptare' or (r.status = 'acceptata' and r.created_profile_id is not null
        and exists (select 1 from public.profiles pending where pending.id = r.created_profile_id and pending.enrollment_pending))
    ), '[]'::jsonb),
    'conflicts', coalesce((
      select jsonb_agg(jsonb_build_object(
        'profile_id', c.profile_id, 'kept_group_id', c.kept_group_id,
        'removed_group_id', c.removed_group_id, 'recorded_at', c.recorded_at
      ) order by c.recorded_at)
      from public.group_membership_conflicts c where c.resolved_at is null
    ), '[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$$;
