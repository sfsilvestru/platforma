import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse, personalDataUnavailableResponse, rpcErrorResponse } from '../../../lib/http';
import { sealWithLookup } from '../../../lib/personal-data/cipher';
import { parseDisplayName, parseRequiredEmail, parseRole } from '../../../lib/users/validation';

/** Lista de înrolări: adăugare (rezervă ID-ul contului), suspendare/reactivare și ștergerea înrolărilor neacceptate. */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;

  if (body.action === 'adauga') {
    if (!locals.personalData) return personalDataUnavailableResponse();
    const email = parseRequiredEmail(body.email);
    if (!email.ok) return jsonResponse({ error: email.error }, 400);
    const rawName = typeof body.displayName === 'string' ? body.displayName.trim() : '';
    const name = rawName ? parseDisplayName(rawName) : null;
    if (name && !name.ok) return jsonResponse({ error: name.error }, 400);
    const role = parseRole(body.role ?? 'enorias');
    if (!role.ok) return jsonResponse({ error: role.error }, 400);

    const [sealedEmail, sealedName] = await Promise.all([
      sealWithLookup(locals.personalData, 'email', email.value),
      sealWithLookup(locals.personalData, 'display_name', name?.ok ? name.value : null),
    ]);
    const { data, error } = await locals.supabase.rpc('create_enrollment', {
      p_email: sealedEmail.value,
      p_email_lookup: sealedEmail.lookup,
      p_display_name: sealedName.value,
      p_display_name_lookup: sealedName.lookup,
      p_role: role.value,
    });
    if (error?.code === '23505') return jsonResponse({ error: 'E-mailul sau numele este deja folosit de alt cont.' }, 409);
    if (error) return rpcErrorResponse(error);
    const created = (data as { profile_id: string; account_id: number }[] | null)?.[0];
    return created ? jsonResponse({ ok: true, accountId: created.account_id }) : rpcErrorResponse(null);
  }

  if (!isUuid(body.profileId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);

  if (body.action === 'suspenda' || body.action === 'reactiveaza') {
    const { error } = await locals.supabase.rpc('set_account_suspended', {
      p_profile: body.profileId,
      p_suspended: body.action === 'suspenda',
    });
    return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
  }

  if (body.action === 'sterge') {
    const { data: authUserId, error } = await locals.supabase.rpc('delete_enrollment', { p_profile: body.profileId });
    if (error?.code === '22023') return jsonResponse({ error: 'Contul a fost deja activat; se șterge prin procedura de ștergere a conturilor.' }, 409);
    if (error) return rpcErrorResponse(error);
    if (typeof authUserId === 'string') {
      await locals.auth.deleteAccount(authUserId).catch((accountError: unknown) => {
        console.error('Ștergerea contului tehnic al înrolării a eșuat', {
          message: accountError instanceof Error ? accountError.message : 'necunoscut',
        });
      });
    }
    return jsonResponse({ ok: true });
  }

  return jsonResponse({ error: 'Acțiune invalidă.' }, 400);
};
