import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse, personalDataUnavailableResponse, rpcErrorResponse } from '../../../lib/http';
import { parseGroupName } from '../../../lib/users/validation';
import { GROUP_NAME_TAKEN_CODE, GROUP_NAME_TAKEN_MESSAGE, sealedGroupNameParams } from '../../../lib/personal-data/cipher';
import {
  generateInvitationToken,
  hashInvitationToken,
  invitationEmail,
  invitationLink,
  INVITATION_VALID_DAYS,
} from '../../../lib/users/invitation';

/** Operații globale de grup: toate drepturile sunt reverificate de RPC-urile security definer. */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const action = typeof body.action === 'string' ? body.action : '';

  if (action === 'creeaza-grup') {
    if (!locals.personalData || (body.kind !== 'familie' && body.kind !== 'social')) return personalDataUnavailableResponse();
    const name = parseGroupName(body.name);
    if (!name.ok) return jsonResponse({ error: name.error }, 400);
    const profileId = typeof body.profileId === 'string' && isUuid(body.profileId) ? body.profileId : null;
    const { data, error } = await locals.supabase.rpc('group_management_create_group_with_member', {
      p_kind: body.kind,
      ...await sealedGroupNameParams(locals.personalData, name.value),
      p_profile: profileId,
      p_is_admin: profileId ? body.isAdmin !== false : false,
      p_move: body.move === true,
    });
    if (error?.code === GROUP_NAME_TAKEN_CODE) return jsonResponse({ error: GROUP_NAME_TAKEN_MESSAGE }, 409);
    if (error) return rpcErrorResponse(error);
    const groupId = data as string | null;
    if (!groupId) return rpcErrorResponse(null);
    return jsonResponse({ ok: true, groupId });
  }

  if (action === 'redenumeste-grup') {
    if (!locals.personalData) return personalDataUnavailableResponse();
    if (!isUuid(body.groupId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
    const name = parseGroupName(body.name);
    if (!name.ok) return jsonResponse({ error: name.error }, 400);
    const { error } = await locals.supabase.rpc('group_management_rename_group', {
      p_group: body.groupId,
      ...await sealedGroupNameParams(locals.personalData, name.value),
    });
    if (error?.code === GROUP_NAME_TAKEN_CODE) return jsonResponse({ error: GROUP_NAME_TAKEN_MESSAGE }, 409);
    return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
  }

  if (action === 'grup-activ') {
    if (!isUuid(body.groupId) || typeof body.enabled !== 'boolean') return jsonResponse({ error: 'Cerere invalidă.' }, 400);
    const { error } = await locals.supabase.rpc('group_management_set_enabled', { p_group: body.groupId, p_enabled: body.enabled });
    return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
  }

  if (action === 'sterge-grup') {
    if (!isUuid(body.groupId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
    const { error } = await locals.supabase.rpc('group_management_delete_group', { p_group: body.groupId });
    return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
  }

  if (action === 'duhovnic') {
    if (!isUuid(body.profileId) || typeof body.priestKey !== 'string' || body.priestKey.length > 100) {
      return jsonResponse({ error: 'Cerere invalidă.' }, 400);
    }
    const { data, error } = await locals.supabase.rpc('group_management_set_priest', {
      p_profile: body.profileId,
      p_priest_key: body.priestKey,
    });
    return error ? rpcErrorResponse(error) : jsonResponse({ ok: true, cancelled: Number(data ?? 0) });
  }

  if (action === 'membru') {
    if (!isUuid(body.groupId) || !isUuid(body.profileId) || typeof body.inGroup !== 'boolean') {
      return jsonResponse({ error: 'Cerere invalidă.' }, 400);
    }
    const { error } = await locals.supabase.rpc('group_management_set_member', {
      p_group: body.groupId,
      p_profile: body.profileId,
      p_in_group: body.inGroup,
      p_is_admin: body.isAdmin === true,
      p_move: body.move === true,
    });
    if (error?.code === '23505') return jsonResponse({ error: 'Enoriașul este deja într-un grup de același tip.', conflict: true }, 409);
    return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
  }

  if (action === 'cerere') {
    if (!isUuid(body.requestId) || typeof body.approve !== 'boolean') return jsonResponse({ error: 'Cerere invalidă.' }, 400);
    const { data, error } = await locals.supabase.rpc('group_management_decide_request', {
      p_request: body.requestId,
      p_approve: body.approve,
    });
    if (error) return rpcErrorResponse(error);
    return jsonResponse({ ok: true, profileId: typeof data === 'string' ? data : null });
  }

  if (action === 'cerere-grup') {
    if (!isUuid(body.groupId) || typeof body.approve !== 'boolean') return jsonResponse({ error: 'Cerere invalidă.' }, 400);
    const { error } = await locals.supabase.rpc('group_management_decide_group', {
      p_group: body.groupId,
      p_approve: body.approve,
    });
    return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
  }

  if (action === 'trimite-invitatie') {
    if (!isUuid(body.profileId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
    if (!locals.personalData) return personalDataUnavailableResponse();
    if (!(await locals.email.isConfigured())) return jsonResponse({ error: 'Trimiterea e-mailurilor nu este configurată.' }, 503);

    const token = generateInvitationToken();
    const { data, error } = await locals.supabase.rpc('group_management_send_invitation', {
      p_profile: body.profileId,
      p_token_hash: await hashInvitationToken(token),
      p_valid_days: INVITATION_VALID_DAYS,
    });
    if (error?.code === '22023') return jsonResponse({ error: 'Invitația nu poate fi trimisă pentru acest cont.' }, 409);
    if (error) return rpcErrorResponse(error);
    const invitation = (data as { invitation_id: string; email: string; expires_at: string }[] | null)?.[0];
    if (!invitation) return rpcErrorResponse(null);

    try {
      await locals.email.send({
        to: await locals.personalData.open('email', invitation.email),
        ...invitationEmail(invitationLink(url.origin, token), new Date(invitation.expires_at)),
        tags: ['invitatie'],
      });
    } catch (sendError) {
      console.error('Trimiterea invitației de grup a eșuat', { message: sendError instanceof Error ? sendError.message : 'necunoscut' });
      await locals.supabase.rpc('revoke_invitation', { p_invitation: invitation.invitation_id });
      return jsonResponse({ error: 'E-mailul nu a putut fi trimis; încercați din nou.' }, 502);
    }
    return jsonResponse({ ok: true });
  }

  return jsonResponse({ error: 'Acțiune invalidă.' }, 400);
};
