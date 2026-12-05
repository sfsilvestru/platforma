import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse, rpcErrorResponse } from '../../../lib/http';

/**
 * Administrarea conturilor din lista utilizatorilor: suspendare/reactivare și ștergere (reguli și jurnal în
 * `public.set_account_suspended`, `public.delete_managed_account`); contul tehnic se șterge apoi prin adaptor.
 */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  if (!isUuid(body.profileId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);

  if (body.action === 'suspenda' || body.action === 'reactiveaza') {
    const { error } = await locals.supabase.rpc('set_account_suspended', {
      p_profile: body.profileId,
      p_suspended: body.action === 'suspenda',
    });
    return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
  }

  if (body.action === 'sterge') {
    const { data: authUserId, error } = await locals.supabase.rpc('delete_managed_account', { p_profile: body.profileId });
    if (error?.code === '23514') {
      return jsonResponse({ error: 'Contul administrează membri fără acces propriu; ștergeți-i întâi pe aceștia.' }, 409);
    }
    if (error) return rpcErrorResponse(error);
    if (typeof authUserId === 'string') {
      try {
        await locals.auth.deleteAccount(authUserId);
      } catch (accountError) {
        // Profilul este deja șters; contul tehnic rămas nu mai dă acces (nu are profil asociat).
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
