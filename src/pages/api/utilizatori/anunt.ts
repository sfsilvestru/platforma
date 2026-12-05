import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse, personalDataUnavailableResponse, rpcErrorResponse } from '../../../lib/http';
import { accountNoticeEmail } from '../../../lib/users/invitation';

/**
 * Trimite anunțul pentru un cont creat cu parolă inițială și e-mail (reguli în `public.account_notice_target`):
 * numele vizual, ID-ul contului și linkul de autentificare; parola se află de la parohie.
 */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  if (!locals.personalData) return personalDataUnavailableResponse();
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  if (!isUuid(body.profileId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
  if (!(await locals.email.isConfigured())) {
    return jsonResponse({ error: 'Trimiterea e-mailurilor nu este configurată sau este dezactivată în consola developer.' }, 503);
  }

  const { data, error } = await locals.supabase.rpc('account_notice_target', { p_profile: body.profileId });
  if (error?.code === '22023') {
    return jsonResponse({ error: 'Invitația nu poate fi trimisă (cont fără e-mail, fără acces propriu, suspendat sau activat prin invitație).' }, 409);
  }
  if (error) return rpcErrorResponse(error);
  const target = (data as { email: string; display_name: string; account_id: number }[] | null)?.[0];
  if (!target) return rpcErrorResponse(null);

  try {
    const [to, displayName] = await Promise.all([
      locals.personalData.open('email', target.email),
      locals.personalData.open('display_name', target.display_name),
    ]);
    await locals.email.send({
      to,
      ...accountNoticeEmail(new URL('/', url).toString(), displayName, target.account_id),
      tags: ['invitatie'],
    });
  } catch (sendError) {
    console.error('Trimiterea anunțului de cont a eșuat', { message: sendError instanceof Error ? sendError.message : 'necunoscut' });
    return jsonResponse({ error: 'E-mailul nu a putut fi trimis; încercați din nou.' }, 502);
  }

  const { error: recordError } = await locals.supabase.rpc('record_account_notice', { p_profile: body.profileId });
  if (recordError) console.error('Anunțul trimis nu a putut fi consemnat', { code: recordError.code });
  return jsonResponse({ ok: true });
};
