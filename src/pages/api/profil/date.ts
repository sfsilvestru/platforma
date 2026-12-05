import type { APIRoute } from 'astro';
import { isSameOrigin, jsonResponse } from '../../../lib/http';
import { sealedIdentityParams, sealedNameParams } from '../../../lib/personal-data/cipher';
import { createSupabaseAdminClient } from '../../../lib/supabase/server';
import {
  MAX_PASSWORD_LENGTH,
  parseDisplayName,
  parseOptionalEmail,
  parseOptionalPhone,
  parseRequiredPersonName,
} from '../../../lib/users/validation';

function back(url: URL, state: string): Response {
  const target = new URL('/profil', url);
  target.searchParams.set('stare', state);
  target.hash = 'date-personale';
  return new Response(null, { status: 303, headers: { Location: target.toString() } });
}

/**
 * Datele personale ale titularului. Numele vizual, e-mailul și telefonul sunt identificatori de autentificare:
 * schimbarea lor cere parola curentă și se scrie prin server (`public.update_profile_identity`); restul trece prin
 * sesiunea utilizatorului (`public.update_my_personal_data`, care refuză schimbarea identificatorilor).
 */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const profile = locals.profile;
  if (!profile) return back(url, 'date-eroare');
  if (!locals.personalData) return back(url, 'date-indisponibile');

  const form = await request.formData().catch(() => null);
  if (!form) return back(url, 'date-eroare');
  const name = parseDisplayName(form.get('nume'));
  if (!name.ok) return back(url, 'date-nume');
  const lastName = parseRequiredPersonName(form.get('nume_familie'), 'Numele de familie');
  if (!lastName.ok) return back(url, 'date-nume-familie');
  const firstName = parseRequiredPersonName(form.get('prenume'), 'Prenumele');
  if (!firstName.ok) return back(url, 'date-prenume');
  const email = parseOptionalEmail(form.get('email'));
  if (!email.ok) return back(url, 'date-email');
  const phone = parseOptionalPhone(form.get('telefon'));
  if (!phone.ok) return back(url, 'date-telefon');

  const { data: current, error: currentError } = await locals.supabase
    .from('profiles')
    .select('display_name_lookup, email_lookup, phone_lookup')
    .eq('id', profile.id)
    .maybeSingle();
  if (currentError || !current) {
    if (currentError) console.error('Profilul nu a putut fi citit', { code: currentError.code });
    return back(url, 'date-eroare');
  }

  const [identity, names] = await Promise.all([
    sealedIdentityParams(locals.personalData, { displayName: name.value, email: email.value, phone: phone.value }),
    sealedNameParams(locals.personalData, { lastName: lastName.value, firstName: firstName.value }),
  ]);
  const stored = current as { display_name_lookup: string | null; email_lookup: string | null; phone_lookup: string | null };
  const identifiersChanged = identity.p_display_name_lookup !== stored.display_name_lookup
    || identity.p_email_lookup !== stored.email_lookup
    || identity.p_phone_lookup !== stored.phone_lookup;

  let error: { code?: string } | null;
  if (identifiersChanged) {
    const password = form.get('parola_curenta');
    if (typeof password !== 'string' || !password || password.length > MAX_PASSWORD_LENGTH) return back(url, 'date-parola');
    const verified = await locals.auth.verifyPassword(password);
    if (verified === 'invalid') return back(url, 'date-parola');
    if (verified === 'unavailable') return back(url, 'date-eroare');
    ({ error } = await createSupabaseAdminClient().rpc('update_profile_identity', {
      p_profile: profile.id,
      ...identity,
      ...names,
    }));
  } else {
    ({ error } = await locals.supabase.rpc('update_my_personal_data', { ...identity, ...names }));
  }

  if (error) {
    if (error.code === '23505') return back(url, 'date-duplicat');
    if (error.code === '22023' && identifiersChanged) return back(url, 'date-developer');
    console.error('Datele personale nu au putut fi salvate', { code: error.code });
    return back(url, 'date-eroare');
  }
  return back(url, 'date-salvate');
};
