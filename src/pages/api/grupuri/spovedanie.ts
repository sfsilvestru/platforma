import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse } from '../../../lib/http';

const PRIEST_KEY_RE = /^[a-z0-9_]{1,64}$/;

/** Programare la spovedanie în numele unui membru reprezentat (`public.can_represent`, verificat în baza de date). */
export const POST: APIRoute = async ({ request, url, locals, redirect }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const form = await request.formData().catch(() => null);
  const member = form?.get('membru');
  if (!isUuid(member)) return redirect('/grupuri', 303);
  const back = (status: string) => redirect(`/grupuri/spovedanie?membru=${member}&stare=${status}`, 303);

  const action = form?.get('actiune');
  let result: { data?: unknown; error: { code?: string } | null };
  if (action === 'duhovnic') {
    const priest = form?.get('duhovnic');
    if (typeof priest !== 'string' || !PRIEST_KEY_RE.test(priest)) return back('invalid');
    result = await locals.supabase.rpc('set_confession_priest_for', { p_profile: member, p_priest_key: priest });
  } else if (action === 'rezervare') {
    const slot = form?.get('interval');
    if (!isUuid(slot)) return back('invalid');
    result = await locals.supabase.rpc('book_first_confession_seat_for', { p_profile: member, p_slot: slot });
  } else if (action === 'anulare') {
    const booking = form?.get('programare');
    if (!isUuid(booking)) return back('invalid');
    result = await locals.supabase.rpc('cancel_confession_booking', { p_booking: booking });
  } else {
    return back('invalid');
  }

  const code = result.error?.code;
  if (!code) return back(action === 'duhovnic' ? 'duhovnic' : action);
  if (code === '23514') return back('regula');
  if (code === '23505' || code === '23P01') return back('ocupat');
  if (code === '42501') return back('interzis');
  if (code !== '22023') console.error('Programarea în numele membrului a eșuat', { code });
  return back('eroare');
};
