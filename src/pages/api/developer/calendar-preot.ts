import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse, personalDataUnavailableResponse, rpcErrorResponse } from '../../../lib/http';
import { parseDisplayName } from '../../../lib/users/validation';

const PRIEST_KEY_RE = /^[a-z0-9_]{1,64}$/;

/** Leagă un calendar de spovedanie de profilul preotului titular (sau îl dezleagă). Doar developer, verificat în DB. */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);

  const body = await request.json().catch(() => null);
  const { priestKey, profileId, action, name } = (body ?? {}) as Record<string, unknown>;
  if (action === 'create' || action === 'rename' || action === 'delete') {
    if (action !== 'create' && (typeof priestKey !== 'string' || !PRIEST_KEY_RE.test(priestKey))) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
    if (action === 'delete') {
      const { error } = await locals.supabase.rpc('developer_delete_confession_calendar', { p_priest_key: priestKey });
      return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
    }
    const parsed = parseDisplayName(name);
    if (!parsed.ok) return jsonResponse({ error: parsed.error }, 400);
    if (!locals.personalData) return personalDataUnavailableResponse();
    const sealed = await locals.personalData.seal('display_name', parsed.value);
    const { error } = action === 'create'
      ? await locals.supabase.rpc('developer_create_confession_calendar', { p_name: sealed })
      : await locals.supabase.rpc('developer_rename_confession_calendar', { p_priest_key: priestKey, p_name: sealed });
    return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
  }
  if (action !== undefined) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
  if (typeof priestKey !== 'string' || !PRIEST_KEY_RE.test(priestKey)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
  if (profileId !== null && !isUuid(profileId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);

  const { error } = await locals.supabase.rpc('set_confession_priest_profile', {
    p_priest_key: priestKey,
    p_profile: profileId,
  });
  if (error?.code === '23505') return jsonResponse({ error: 'Profilul este deja asociat altui calendar.' }, 409);
  return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
};
