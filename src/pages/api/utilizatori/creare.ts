import type { APIRoute } from 'astro';
import { AccountError } from '../../../lib/auth/provider';
import { isSameOrigin, jsonResponse, personalDataUnavailableResponse, rpcErrorResponse } from '../../../lib/http';
import { sealedIdentityParams, sealedNameParams } from '../../../lib/personal-data/cipher';
import { createSupabaseAdminClient } from '../../../lib/supabase/server';
import { parseNewUser } from '../../../lib/users/validation';

/** Creează manual un cont: profil (reguli în `public.create_profile`) + cont tehnic cu parola inițială. */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  if (!locals.personalData) return personalDataUnavailableResponse();

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const input = parseNewUser(body ?? {});
  if (!input.ok) return jsonResponse({ error: input.error }, 400);
  const { displayName, lastName, firstName, email, phone, role, password, withoutAccess } = input.value;

  const { data, error } = await locals.supabase.rpc('create_profile', {
    ...(await sealedIdentityParams(locals.personalData, { displayName, email, phone })),
    ...(await sealedNameParams(locals.personalData, { lastName, firstName })),
    p_role: role,
    p_without_access: withoutAccess,
  });
  if (error) return rpcErrorResponse(error);
  const created = (data as { profile_id: string; account_id: number }[] | null)?.[0];
  if (!created) return rpcErrorResponse(null);
  if (withoutAccess) return jsonResponse({ ok: true, accountId: created.account_id, displayName, withoutAccess: true });

  try {
    await locals.auth.ensureAccount(created.profile_id, password as string, null);
  } catch (accountError) {
    await createSupabaseAdminClient()
      .rpc('discard_unlinked_profile', { p_profile: created.profile_id })
      .then(({ error: discardError }) => {
        if (discardError) console.error('Profil neeliminat după eșec', { code: discardError.code });
      });
    if (accountError instanceof AccountError && accountError.code === 'weak_password') {
      return jsonResponse({ error: 'Parola nu respectă politica de securitate a platformei.' }, 400);
    }
    console.error('Crearea contului tehnic a eșuat', {
      message: accountError instanceof Error ? accountError.message : 'necunoscut',
    });
    return jsonResponse({ error: 'Contul nu a putut fi creat. Încercați din nou.' }, 502);
  }

  return jsonResponse({ ok: true, accountId: created.account_id, displayName });
};
