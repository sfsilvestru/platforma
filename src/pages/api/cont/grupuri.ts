import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse } from '../../../lib/http';

const ACTIONS = {
  accepta: { rpc: 'respond_group_invitation', args: (group: string) => ({ p_group: group, p_accept: true }) },
  refuza: { rpc: 'respond_group_invitation', args: (group: string) => ({ p_group: group, p_accept: false }) },
  paraseste: { rpc: 'leave_group', args: (group: string) => ({ p_group: group }) },
} as const;

/** Acordul membrului: acceptă sau refuză o invitație într-un grup ori părăsește grupul. */
export const POST: APIRoute = async ({ request, url, locals, redirect }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const form = await request.formData().catch(() => null);
  const action = form?.get('actiune');
  const group = form?.get('grup');
  if (typeof action !== 'string' || !(action in ACTIONS) || !isUuid(group)) return redirect('/grupuri?stare=eroare-cont', 303);

  const { rpc, args } = ACTIONS[action as keyof typeof ACTIONS];
  const { error } = await locals.supabase.rpc(rpc, args(group));
  if (error) {
    if (error.code !== '22023' && error.code !== '42501') console.error('Acțiune de grup eșuată', { code: error.code });
    return redirect('/grupuri?stare=eroare-cont', 303);
  }
  return redirect(`/grupuri?stare=grup-${action}`, 303);
};
