import type { APIRoute } from 'astro';
import { AccountError } from '../../../lib/auth/provider';
import { sealedIdentityParams, sealedNameParams } from '../../../lib/personal-data/cipher';
import { createSupabaseAdminClient } from '../../../lib/supabase/server';
import { hashInvitationToken, isInvitationToken } from '../../../lib/users/invitation';
import {
  parseDisplayName,
  parseOptionalPhone,
  parseRequiredPersonName,
  passwordProblem,
} from '../../../lib/users/validation';
import { HOME_AFTER_LOGIN } from '../../../lib/permissions/routes';

// Ruta este publică: invitatul nu are încă sesiune, deci operațiile trec prin cheia secretă (doar pe server).
export const POST: APIRoute = async ({ request, locals, redirect }) => {
  const form = await request.formData().catch(() => null);
  const token = form?.get('token');
  if (!isInvitationToken(token)) return redirect('/invitatie?eroare=expirata', 303);
  const back = (code: string) => redirect(`/invitatie?token=${encodeURIComponent(token)}&eroare=${code}`, 303);

  const requiredFields = ['nume', 'nume_familie', 'prenume', 'parola', 'confirmare'];
  if (requiredFields.every((name) => {
    const value = form?.get(name);
    return typeof value !== 'string' || value.trim() === '';
  })) return back('gol');

  const name = parseDisplayName(form?.get('nume'));
  if (!name.ok) return back('nume');
  const lastName = parseRequiredPersonName(form?.get('nume_familie'), 'Numele de familie');
  if (!lastName.ok) return back('nume-familie');
  const firstName = parseRequiredPersonName(form?.get('prenume'), 'Prenumele');
  if (!firstName.ok) return back('prenume');
  const phone = parseOptionalPhone(form?.get('telefon'));
  if (!phone.ok) return back('telefon');
  const password = form?.get('parola');
  if (passwordProblem(password)) return back('parola');
  if (password !== form?.get('confirmare')) return back('confirmare');

  const admin = createSupabaseAdminClient();
  if (!locals.personalData) {
    console.error('PERSONAL_DATA_ENCRYPTION_KEY lipsește: invitația nu poate fi acceptată.');
    return back('serviciu');
  }
  const identity = await sealedIdentityParams(locals.personalData, { displayName: name.value, phone: phone.value });
  const names = await sealedNameParams(locals.personalData, { lastName: lastName.value, firstName: firstName.value });
  const tokenHash = await hashInvitationToken(token);
  const { data: statusRows, error: statusError } = await admin.rpc('invitation_status', { p_token_hash: tokenHash });
  if (statusError) {
    console.error('Verificarea invitației a eșuat', { code: statusError.code });
    return back('serviciu');
  }
  const status = (statusRows as { profile_id: string | null }[] | null)?.[0];
  if (!status) return redirect('/invitatie?eroare=expirata', 303);

  // Înrolare: profilul (și ID-ul) există deja, deci contul tehnic se creează înainte de activare; profilul rămâne inactiv la eșec.
  if (status.profile_id) {
    try {
      await locals.auth.ensureAccount(status.profile_id, password as string, null);
    } catch (accountError) {
      if (accountError instanceof AccountError && accountError.code === 'weak_password') return back('parola');
      console.error('Crearea contului tehnic la înrolare a eșuat', {
        message: accountError instanceof Error ? accountError.message : 'necunoscut',
      });
      return back('serviciu');
    }
  }

  const { data: profileId, error } = await admin.rpc('accept_invitation', {
    p_token_hash: tokenHash,
    p_display_name: identity.p_display_name,
    p_display_name_lookup: identity.p_display_name_lookup,
    ...names,
    p_phone: identity.p_phone,
    p_phone_lookup: identity.p_phone_lookup,
  });
  if (error) {
    if (error.code === '23505') return back('duplicat');
    if (error.code === '22023') return redirect('/invitatie?eroare=expirata', 303);
    console.error('Acceptarea invitației a eșuat', { code: error.code });
    return back('serviciu');
  }

  if (!status.profile_id) {
    try {
      await locals.auth.ensureAccount(profileId as string, password as string, null);
    } catch (accountError) {
      const { error: rollbackError } = await admin.rpc('rollback_invitation_acceptance', { p_profile: profileId });
      if (rollbackError) console.error('Anularea acceptării a eșuat', { code: rollbackError.code });
      if (accountError instanceof AccountError && accountError.code === 'weak_password') return back('parola');
      console.error('Crearea contului tehnic la invitație a eșuat', {
        message: accountError instanceof Error ? accountError.message : 'necunoscut',
      });
      return back('serviciu');
    }
  }

  const result = await locals.auth.signIn(profileId as string, password as string);
  return redirect(result === 'ok' ? HOME_AFTER_LOGIN : '/', 303);
};
