import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse, personalDataUnavailableResponse, rpcErrorResponse } from '../../../lib/http';
import { parseDisplayName, parseGroupName, parseOptionalEmail, parseOptionalPhone, parsePersonName } from '../../../lib/users/validation';
import { GROUP_NAME_TAKEN_CODE, GROUP_NAME_TAKEN_MESSAGE, sealedGroupNameParams, sealedIdentityParams, sealedNameParams } from '../../../lib/personal-data/cipher';

/** Cererea unui enoriaș pentru un membru în familia sau grupul său social. */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  if (body.action === 'creeaza-familie') {
    if (!locals.personalData) return personalDataUnavailableResponse();
    const groupName = parseGroupName(body.groupName);
    if (!groupName.ok) return jsonResponse({ error: groupName.error }, 400);
    const { data, error } = await locals.supabase.rpc('request_family_group', await sealedGroupNameParams(locals.personalData, groupName.value));
    if (error?.code === GROUP_NAME_TAKEN_CODE) return jsonResponse({ error: GROUP_NAME_TAKEN_MESSAGE }, 409);
    if (error?.code === '23505') return jsonResponse({ error: 'Faceți deja parte dintr-o familie.' }, 409);
    if (error) return rpcErrorResponse(error);
    return jsonResponse({ ok: true, requestId: data });
  }
  if (!locals.personalData) return personalDataUnavailableResponse();
  if (body.kind !== 'familie' && body.kind !== 'social') return jsonResponse({ error: 'Tipul grupului nu este valid.' }, 400);
  if (!isUuid(body.groupId)) return jsonResponse({ error: 'Grup invalid.' }, 400);

  const displayName = parseDisplayName(body.displayName);
  if (!displayName.ok) return jsonResponse({ error: displayName.error }, 400);
  const lastName = parsePersonName(body.lastName, 'Numele de familie');
  if (!lastName.ok) return jsonResponse({ error: lastName.error }, 400);
  const firstName = parsePersonName(body.firstName, 'Prenumele');
  if (!firstName.ok) return jsonResponse({ error: firstName.error }, 400);
  const email = parseOptionalEmail(body.email);
  if (!email.ok) return jsonResponse({ error: email.error }, 400);
  const phone = parseOptionalPhone(body.phone);
  if (!phone.ok) return jsonResponse({ error: phone.error }, 400);

  const [identity, names] = await Promise.all([
    sealedIdentityParams(locals.personalData, { displayName: displayName.value, email: email.value, phone: phone.value }),
    sealedNameParams(locals.personalData, { lastName: lastName.value, firstName: firstName.value }),
  ]);
  const { data, error } = await locals.supabase.rpc('request_group_member', {
    p_kind: body.kind,
    p_group: body.groupId,
    p_group_name: null,
    ...identity,
    ...names,
  });
  if (error?.code === '23505') return jsonResponse({ error: 'E-mailul trebuie să fie unic și diferit de e-mailul propriu.' }, 409);
  if (error) return rpcErrorResponse(error);
  return jsonResponse({ ok: true, requestId: data });
};
