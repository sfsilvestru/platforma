import type { APIRoute } from 'astro';
import { isSameOrigin, jsonResponse, personalDataUnavailableResponse, rpcErrorResponse } from '../../../lib/http';
import { sealedIdentityParams, sealedNameParams } from '../../../lib/personal-data/cipher';
import {
  parseDisplayName,
  parseOptionalPhone,
  parseMemberQuotas,
  parsePersonName,
  parseRequiredEmail,
  parseRole,
} from '../../../lib/users/validation';

/** Adăugare pentru înrolare: rezervă ID-ul contului (e-mail obligatoriu, restul opționale); invitația se trimite din listă. */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  if (body.action !== 'adauga') return jsonResponse({ error: 'Acțiune invalidă.' }, 400);
  if (!locals.personalData) return personalDataUnavailableResponse();

  const email = parseRequiredEmail(body.email);
  if (!email.ok) return jsonResponse({ error: email.error }, 400);
  const rawName = typeof body.displayName === 'string' ? body.displayName.trim() : '';
  const name = rawName ? parseDisplayName(rawName) : null;
  if (name && !name.ok) return jsonResponse({ error: name.error }, 400);
  const lastName = parsePersonName(body.lastName, 'Numele de familie');
  if (!lastName.ok) return jsonResponse({ error: lastName.error }, 400);
  const firstName = parsePersonName(body.firstName, 'Prenumele');
  if (!firstName.ok) return jsonResponse({ error: firstName.error }, 400);
  const phone = parseOptionalPhone(body.phone);
  if (!phone.ok) return jsonResponse({ error: phone.error }, 400);
  const role = parseRole(body.role ?? 'enorias');
  if (!role.ok) return jsonResponse({ error: role.error }, 400);
  const quotas = parseMemberQuotas(body, role.value);
  if (!quotas.ok) return jsonResponse({ error: quotas.error }, 400);

  const [identity, names] = await Promise.all([
    sealedIdentityParams(locals.personalData, {
      displayName: name?.ok ? name.value : null,
      email: email.value,
      phone: phone.value,
    }),
    sealedNameParams(locals.personalData, { lastName: lastName.value, firstName: firstName.value }),
  ]);
  const { data, error } = await locals.supabase.rpc('create_enrollment', {
    ...identity,
    ...names,
    p_role: role.value,
    p_family_member_quota: quotas.value.familyMemberQuota,
    p_social_member_quota: quotas.value.socialMemberQuota,
  });
  if (error) return rpcErrorResponse(error);
  const created = (data as { profile_id: string; account_id: number }[] | null)?.[0];
  return created ? jsonResponse({ ok: true, accountId: created.account_id }) : rpcErrorResponse(null);
};
