import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse, personalDataUnavailableResponse, rpcErrorResponse } from '../../../lib/http';
import {
  generateInvitationToken,
  hashInvitationToken,
  invitationEmail,
  invitationLink,
  INVITATION_VALID_DAYS,
} from '../../../lib/users/invitation';

/**
 * Trimite sau retrimite invitația unei înrolări (reguli în `public.send_enrollment_invitation`); un link nou îl
 * invalidează pe cel anterior. Dacă e-mailul nu pleacă, invitația nouă se anulează.
 */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  if (!locals.personalData) return personalDataUnavailableResponse();
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  if (!isUuid(body.profileId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
  if (!(await locals.email.isConfigured())) {
    return jsonResponse({ error: 'Trimiterea e-mailurilor nu este configurată sau este dezactivată în consola developer.' }, 503);
  }

  const token = generateInvitationToken();
  const { data, error } = await locals.supabase.rpc('send_enrollment_invitation', {
    p_profile: body.profileId,
    p_token_hash: await hashInvitationToken(token),
    p_valid_days: INVITATION_VALID_DAYS,
  });
  if (error?.code === '22023') return jsonResponse({ error: 'Invitația nu poate fi trimisă (cont activat sau suspendat).' }, 409);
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
    console.error('Trimiterea invitației a eșuat', { message: sendError instanceof Error ? sendError.message : 'necunoscut' });
    await locals.supabase.rpc('revoke_invitation', { p_invitation: invitation.invitation_id });
    return jsonResponse({ error: 'E-mailul nu a putut fi trimis; încercați din nou.' }, 502);
  }

  return jsonResponse({ ok: true, expiresAt: invitation.expires_at });
};
