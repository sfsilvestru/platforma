import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse, rpcErrorResponse } from '../../../lib/http';

/** Decizia unui administrator asupra unui grup social, a unei cote sau a unui membru adăugat într-un grup social. */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const { type, groupId, profileId, approve } = body;
  if (!isUuid(groupId) || typeof approve !== 'boolean') return jsonResponse({ error: 'Cerere invalidă.' }, 400);

  let result: { error: { code?: string } | null };
  if (type === 'grup' || type === 'cota') {
    result = await locals.supabase.rpc('decide_group_request', { p_group: groupId, p_approve: approve });
  } else if (type === 'membru' && isUuid(profileId)) {
    result = await locals.supabase.rpc('decide_group_member', { p_group: groupId, p_profile: profileId, p_approve: approve });
  } else {
    return jsonResponse({ error: 'Cerere invalidă.' }, 400);
  }
  if (result.error?.code === '22023') return jsonResponse({ error: 'Cererea nu mai este în așteptare. Reîncărcați pagina.' }, 409);
  return result.error ? rpcErrorResponse(result.error) : jsonResponse({ ok: true });
};
