import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse, rpcErrorResponse } from '../../../lib/http';

const PRIEST_KEY_RE = /^[a-z0-9_]{1,64}$/;

/** Leagă un calendar de spovedanie de profilul preotului titular (sau îl dezleagă). Doar developer, verificat în DB. */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);

  const body = await request.json().catch(() => null);
  const { priestKey, profileId } = (body ?? {}) as Record<string, unknown>;
  if (typeof priestKey !== 'string' || !PRIEST_KEY_RE.test(priestKey)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
  if (profileId !== null && !isUuid(profileId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);

  const { error } = await locals.supabase.rpc('set_confession_priest_profile', {
    p_priest_key: priestKey,
    p_profile: profileId,
  });
  if (error?.code === '23505') return jsonResponse({ error: 'Profilul este deja asociat altui calendar.' }, 409);
  return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
};
