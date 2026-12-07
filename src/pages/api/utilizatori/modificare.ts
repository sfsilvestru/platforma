import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse, personalDataUnavailableResponse, rpcErrorResponse } from '../../../lib/http';
import { sealedIdentityParams, sealedNameParams } from '../../../lib/personal-data/cipher';
import { parseDisplayName, parseOptionalEmail, parseOptionalPhone, parsePersonName } from '../../../lib/users/validation';

/** Modifică datele unui utilizator din lista de administrare (reguli în `public.managed_update_profile`). */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  if (!locals.personalData) return personalDataUnavailableResponse();
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  if (!isUuid(body.profileId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);

  const rawDisplayName = typeof body.displayName === 'string' ? body.displayName.trim() : '';
  const displayName = rawDisplayName ? parseDisplayName(rawDisplayName) : null;
  if (displayName && !displayName.ok) return jsonResponse({ error: displayName.error }, 400);
  const lastName = parsePersonName(body.lastName, 'Numele de familie');
  if (!lastName.ok) return jsonResponse({ error: lastName.error }, 400);
  const firstName = parsePersonName(body.firstName, 'Prenumele');
  if (!firstName.ok) return jsonResponse({ error: firstName.error }, 400);
  const email = parseOptionalEmail(body.email);
  if (!email.ok) return jsonResponse({ error: email.error }, 400);
  const phone = parseOptionalPhone(body.phone);
  if (!phone.ok) return jsonResponse({ error: phone.error }, 400);

  const { error } = await locals.supabase.rpc('managed_update_profile', {
    p_profile: body.profileId,
    ...(await sealedIdentityParams(locals.personalData, {
      displayName: displayName?.ok ? displayName.value : null,
      email: email.value,
      phone: phone.value,
    })),
    ...(await sealedNameParams(locals.personalData, { lastName: lastName.value, firstName: firstName.value })),
  });
  if (error?.code === '23505') {
    return jsonResponse({ error: 'Numele vizual, e-mailul sau telefonul este deja folosit de alt cont.' }, 409);
  }
  if (error) return rpcErrorResponse(error);
  return jsonResponse({ ok: true });
};
