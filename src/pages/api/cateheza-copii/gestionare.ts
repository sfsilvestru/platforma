import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse, personalDataUnavailableResponse, rpcErrorResponse } from '../../../lib/http';
import { parseMeetingInput, parseProgramInput } from '../../../lib/catechesis';
import { deliverPushQuietly } from '../../../lib/push/service';

const optionalUuid = (value: unknown) => value === undefined || value === null || value === '' || isUuid(value);
const orNull = (value: unknown) => (isUuid(value) ? value : null);

/** Gestionarea catehezei pentru copii (`cateheza_copii.gestionare`). Regulile sunt aplicate în baza de date. */
export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const { supabase } = locals;

  switch (body.action) {
    case 'program': {
      if (!optionalUuid(body.programId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
      const input = parseProgramInput(body);
      if (!input.ok) return jsonResponse({ error: input.error }, 400);
      if (!locals.personalData) return personalDataUnavailableResponse();
      const { data, error } = await supabase.rpc('save_catechesis_program', {
        p_program: orNull(body.programId),
        p_title: input.value.title,
        p_coordinator: await locals.personalData.seal('catechesis_coordinator', input.value.coordinator),
        p_age_min: input.value.ageMin,
        p_age_max: input.value.ageMax,
        p_description: input.value.description,
        p_enrollment_open: input.value.enrollmentOpen,
      });
      if (error?.code === '23505') return jsonResponse({ error: 'Există deja un program cu acest titlu.' }, 409);
      return error ? rpcErrorResponse(error) : jsonResponse({ ok: true, programId: data });
    }

    case 'sterge-program': {
      if (!isUuid(body.programId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
      const { error } = await supabase.rpc('delete_catechesis_program', { p_program: body.programId });
      return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
    }

    case 'intalnire': {
      if (!isUuid(body.programId) || !optionalUuid(body.meetingId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
      const input = parseMeetingInput(body);
      if (!input.ok) return jsonResponse({ error: input.error }, 400);
      const { error } = await supabase.rpc('save_catechesis_meeting', {
        p_meeting: orNull(body.meetingId),
        p_program: body.programId,
        p_starts_at: input.value.startsAt,
        p_ends_at: input.value.endsAt,
        p_location: input.value.location,
        p_topic: input.value.topic,
      });
      return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
    }

    case 'sterge-intalnire': {
      if (!isUuid(body.meetingId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
      const { error } = await supabase.rpc('delete_catechesis_meeting', { p_meeting: body.meetingId });
      return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
    }

    case 'publica': {
      if (!isUuid(body.programId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
      const { data, error } = await supabase.rpc('publish_catechesis_meetings', { p_program: body.programId });
      if (error) return rpcErrorResponse(error);
      const result = (data as { published: number; recipients: number }[] | null)?.[0] ?? { published: 0, recipients: 0 };
      if (result.recipients > 0) await deliverPushQuietly(locals);
      return jsonResponse({ ok: true, published: result.published, recipients: result.recipients });
    }

    case 'elimina': {
      if (!isUuid(body.enrollmentId)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
      const { error } = await supabase.rpc('cancel_catechesis_enrollment', { p_enrollment: body.enrollmentId });
      return error ? rpcErrorResponse(error) : jsonResponse({ ok: true });
    }

    default:
      return jsonResponse({ error: 'Acțiune invalidă.' }, 400);
  }
};
