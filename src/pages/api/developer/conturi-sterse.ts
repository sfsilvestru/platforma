import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse, rpcErrorResponse } from '../../../lib/http';

/** Conturile șterse de utilizatori: reactivare sau ștergere definitivă (doar developer, verificat în RPC). */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  if (!isUuid(body.profileId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);

  if (body.action === 'reactiveaza') {
    const { error } = await locals.supabase.rpc('developer_reactivate_account', { p_profile: body.profileId });
    return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
  }

  if (body.action === 'sterge') {
    const { data: authUserId, error } = await locals.supabase.rpc('developer_purge_deleted_account', { p_profile: body.profileId });
    if (error) return rpcErrorResponse(error);
    if (typeof authUserId === 'string') {
      try {
        await locals.auth.deleteAccount(authUserId);
      } catch (accountError) {
        console.error('Ștergerea contului tehnic a eșuat', {
          message: accountError instanceof Error ? accountError.message : 'necunoscut',
        });
        return jsonResponse({ ok: true, warning: 'Datele au fost șterse; contul tehnic de autentificare trebuie eliminat manual.' });
      }
    }
    return jsonResponse({ ok: true });
  }

  return jsonResponse({ error: 'Acțiune invalidă.' }, 400);
};
