import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse } from '../../../lib/http';

/**
 * Ștergerea contului propriu de enoriaș sau, pentru reprezentanți, a unui membru fără acces propriu.
 * Contul devine inactiv imediat; developerul îl poate reactiva 30 de zile, apoi sarcina programată îl șterge definitiv.
 */
export const POST: APIRoute = async ({ request, url, locals, redirect }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const { profile } = locals;
  const form = await request.formData().catch(() => null);
  const member = form?.get('membru');
  const forMember = typeof member === 'string' && member !== '';
  const target = forMember ? member : profile?.id;
  const back = forMember && isUuid(member) ? `/grupuri/spovedanie?membru=${member}` : '/profil';
  const separator = back.includes('?') ? '&' : '?';
  if (!profile || form?.get('actiune') !== 'sterge' || !isUuid(target)) {
    return redirect(`${back}${separator}stare=eroare-cont`, 303);
  }

  const { error } = await locals.supabase.rpc('delete_own_account', { p_profile: target });
  if (error) {
    if (error.code !== '22023' && error.code !== '42501') console.error('Ștergerea contului a eșuat', { code: error.code });
    return redirect(`${back}${separator}stare=eroare-cont`, 303);
  }
  if (forMember) return redirect('/grupuri?stare=membru-sters', 303);

  try {
    await locals.auth.signOut();
  } catch (signOutError) {
    console.error('Ieșirea din cont după ștergere a eșuat', {
      message: signOutError instanceof Error ? signOutError.message : 'necunoscut',
    });
  }
  return redirect('/?stare=cont-sters', 303);
};
