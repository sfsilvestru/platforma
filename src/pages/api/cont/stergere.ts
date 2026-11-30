import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse } from '../../../lib/http';

/**
 * Cerere (sau anulare) de ștergere a contului propriu ori, pentru reprezentanți, a unui membru fără acces propriu.
 * Ștergerea efectivă o face un administrator cu `utilizatori.stergere`.
 */
export const POST: APIRoute = async ({ request, url, locals, redirect }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const { profile } = locals;
  const form = await request.formData().catch(() => null);
  const action = form?.get('actiune');
  const member = form?.get('membru');
  const target = member === null || member === undefined || member === '' ? profile?.id : member;
  const back = member && isUuid(member) ? `/grupuri/spovedanie?membru=${member}` : '/profil';
  if (!profile || (action !== 'cerere' && action !== 'anulare') || !isUuid(target)) {
    return redirect(`${back}${back.includes('?') ? '&' : '?'}stare=eroare-cont`, 303);
  }

  const { error } = await locals.supabase.rpc(action === 'cerere' ? 'request_account_deletion' : 'cancel_account_deletion', {
    p_profile: target,
  });
  const separator = back.includes('?') ? '&' : '?';
  if (error) {
    if (error.code !== '22023' && error.code !== '42501') console.error('Cererea de ștergere a eșuat', { code: error.code });
    return redirect(`${back}${separator}stare=eroare-cont`, 303);
  }
  return redirect(`${back}${separator}stare=stergere-${action}`, 303);
};
