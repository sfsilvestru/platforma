import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse, rpcErrorResponse } from '../../../lib/http';

/** Înscrierile și notificările enoriașilor la cateheza copiilor. Regulile sunt aplicate în baza de date. */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const { supabase } = locals;

  switch (body.action) {
    case 'inscriere': {
      const group = body.groupId ?? null;
      if (!isUuid(body.programId) || !isUuid(body.profileId) || (group !== null && !isUuid(group))) {
        return jsonResponse({ error: 'Alegeți persoana și programul.' }, 400);
      }
      const { error } = await supabase.rpc('enroll_catechesis', { p_program: body.programId, p_profile: body.profileId, p_group: group });
      if (error?.code === '23505') return jsonResponse({ error: 'Persoana este deja înscrisă la acest program.' }, 409);
      if (error?.code === '23514') return jsonResponse({ error: 'Nu se mai fac înscrieri la acest program.' }, 409);
      if (error?.code === '22023') return jsonResponse({ error: 'Programul nu mai există. Reîncărcați pagina.' }, 409);
      return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
    }

    case 'retragere': {
      if (!isUuid(body.enrollmentId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
      const { error } = await supabase.rpc('cancel_catechesis_enrollment', { p_enrollment: body.enrollmentId });
      return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
    }

    case 'notificari': {
      const members = body.members ?? [];
      if (typeof body.enabled !== 'boolean' || !Array.isArray(members) || members.length > 50 || !members.every(isUuid)) {
        return jsonResponse({ error: 'Cerere invalidă.' }, 400);
      }
      const { error } = await supabase.rpc('set_catechesis_notification_optout', { p_enabled: body.enabled, p_members: members });
      return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
    }

    default:
      return jsonResponse({ error: 'Acțiune invalidă.' }, 400);
  }
};
