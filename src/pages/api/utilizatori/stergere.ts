import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse, rpcErrorResponse } from '../../../lib/http';

/**
 * Procesează o cerere de ștergere: profilul și datele legate se șterg în `public.delete_profile_account`
 * (reguli în baza de date), apoi contul tehnic din furnizorul de autentificare, prin adaptor.
 */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  if (!isUuid(body.profileId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);

  const { data: authUserId, error } = await locals.supabase.rpc('delete_profile_account', { p_profile: body.profileId });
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
};
