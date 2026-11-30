import type { APIRoute } from 'astro';
import { APP_CONFIG_ENCRYPTION_KEY } from 'astro:env/server';
import { emailConfigFromValues, sendEmail } from '../../../lib/email/brevo';
import { isSameOrigin, jsonResponse, personalDataUnavailableResponse, rpcErrorResponse } from '../../../lib/http';
import { integrationIsComplete, loadIntegrationConfig } from '../../../lib/integrations/config';
import { sealWithLookup } from '../../../lib/personal-data/cipher';
import {
  generateInvitationToken,
  hashInvitationToken,
  invitationEmail,
  invitationLink,
  INVITATION_VALID_DAYS,
} from '../../../lib/users/invitation';
import { parseRequiredEmail, parseRole } from '../../../lib/users/validation';

/** Creează o invitație (reguli în `public.create_invitation`) și trimite linkul prin Brevo. */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  if (!locals.personalData) return personalDataUnavailableResponse();

  const emailValues = await loadIntegrationConfig(locals.supabase, 'email.brevo', APP_CONFIG_ENCRYPTION_KEY)
    .catch((error: unknown) => {
      console.error('Configurarea Brevo nu este disponibilă', { message: error instanceof Error ? error.message : 'necunoscut' });
      return null;
    });
  const emailConfig = emailConfigFromValues(emailValues);
  if (!emailConfig || !integrationIsComplete('email.brevo', emailValues ?? {})) {
    return jsonResponse({ error: 'Trimiterea e-mailurilor nu este configurată sau este dezactivată în consola developer.' }, 503);
  }

  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const email = parseRequiredEmail(body.email);
  if (!email.ok) return jsonResponse({ error: email.error }, 400);
  const role = parseRole(body.role ?? 'enorias');
  if (!role.ok) return jsonResponse({ error: role.error }, 400);

  const token = generateInvitationToken();
  const sealedEmail = await sealWithLookup(locals.personalData, 'email', email.value);
  const { data, error } = await locals.supabase.rpc('create_invitation', {
    p_email: sealedEmail.value,
    p_email_lookup: sealedEmail.lookup,
    p_token_hash: await hashInvitationToken(token),
    p_role: role.value,
    p_valid_days: INVITATION_VALID_DAYS,
  });
  if (error) return rpcErrorResponse(error);
  const invitation = (data as { invitation_id: string; expires_at: string }[] | null)?.[0];
  if (!invitation) return rpcErrorResponse(null);

  try {
    await sendEmail(emailConfig, { to: email.value, ...invitationEmail(invitationLink(url.origin, token), new Date(invitation.expires_at)) });
  } catch (sendError) {
    console.error('Trimiterea invitației a eșuat', { message: sendError instanceof Error ? sendError.message : 'necunoscut' });
    await locals.supabase.rpc('revoke_invitation', { p_invitation: invitation.invitation_id });
    return jsonResponse({ error: 'E-mailul nu a putut fi trimis; invitația a fost anulată. Încercați din nou.' }, 502);
  }

  return jsonResponse({ ok: true, email: email.value, expiresAt: invitation.expires_at });
};
