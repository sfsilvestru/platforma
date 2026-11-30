import type { APIRoute } from 'astro';
import { AccountError } from '../../../lib/auth/provider';
import { isSameOrigin, isUuid, jsonResponse, personalDataUnavailableResponse, rpcErrorResponse } from '../../../lib/http';
import { sealedIdentityParams } from '../../../lib/personal-data/cipher';
import { createSupabaseAdminClient } from '../../../lib/supabase/server';
import { parseDisplayName, parseOptionalEmail, parseOptionalPhone, passwordProblem } from '../../../lib/users/validation';

/**
 * Creează un membru nou într-un grup (în limita cotei aprobate, verificată în `public.create_group_member`).
 * Cu acces propriu, se creează și contul tehnic cu parola inițială comunicată personal membrului.
 */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  if (!locals.personalData) return personalDataUnavailableResponse();

  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  if (!isUuid(body.groupId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
  const name = parseDisplayName(body.displayName);
  if (!name.ok) return jsonResponse({ error: name.error }, 400);
  const email = parseOptionalEmail(body.email);
  if (!email.ok) return jsonResponse({ error: email.error }, 400);
  const phone = parseOptionalPhone(body.phone);
  if (!phone.ok) return jsonResponse({ error: phone.error }, 400);
  const withAccess = body.withAccess === true;
  if (withAccess) {
    const problem = passwordProblem(body.password);
    if (problem) return jsonResponse({ error: problem }, 400);
  }

  const { data, error } = await locals.supabase.rpc('create_group_member', {
    p_group: body.groupId,
    ...(await sealedIdentityParams(locals.personalData, { displayName: name.value, email: email.value, phone: phone.value })),
  });
  if (error) {
    if (error.code === '23514') return jsonResponse({ error: 'Cota aprobată de membri noi a fost atinsă. Cereți o cotă mai mare.' }, 409);
    return rpcErrorResponse(error);
  }
  const created = (data as { profile_id: string; account_id: number }[] | null)?.[0];
  if (!created) return rpcErrorResponse(null);

  if (withAccess) {
    try {
      await locals.auth.ensureAccount(created.profile_id, body.password as string, null);
    } catch (accountError) {
      const { error: discardError } = await createSupabaseAdminClient().rpc('discard_unlinked_profile', { p_profile: created.profile_id });
      if (discardError) console.error('Membru neeliminat după eșec', { code: discardError.code });
      if (accountError instanceof AccountError && accountError.code === 'weak_password') {
        return jsonResponse({ error: 'Parola nu respectă politica de securitate a platformei.' }, 400);
      }
      console.error('Crearea contului tehnic pentru membru a eșuat', {
        message: accountError instanceof Error ? accountError.message : 'necunoscut',
      });
      return jsonResponse({ error: 'Contul nu a putut fi creat. Încercați din nou.' }, 502);
    }
  }

  return jsonResponse({ ok: true, accountId: created.account_id, displayName: name.value, withAccess });
};
