import type { APIRoute } from 'astro';
import { isUuid, jsonResponse } from '../../../lib/http';
import { findMailbox } from '../../../lib/mail/endpoint';
import { reveal } from '../../../lib/personal-data/cipher';

/** Contextul compunerii: destinatarii interni (preoți, parohia), opțiunile căsuței și șabloanele. */
export const GET: APIRoute = async ({ url, locals }) => {
  const mailbox = url.searchParams.get('mailbox');
  if (!isUuid(mailbox)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
  const { supabase, personalData: cipher } = locals;
  const box = await findMailbox(supabase, cipher, mailbox);
  if (!box) return jsonResponse({ error: 'Căsuță inexistentă.' }, 404);

  const [{ data: recipients }, templates] = await Promise.all([
    supabase.rpc('mail_internal_recipients'),
    box.kind === 'intern' ? Promise.resolve({ data: [] }) : supabase.rpc('mail_templates_list'),
  ]);
  const internal = await Promise.all(
    ((recipients ?? []) as { mailbox_id: string; kind: string; name: string | null; owner_name: string | null; owner_account_id: number | null }[])
      .filter((item) => item.mailbox_id !== box.id)
      .map(async (item) => ({
        mailbox_id: item.mailbox_id,
        kind: item.kind,
        label: item.kind === 'parohie' ? (item.name ?? 'Parohia') : `${(await reveal(cipher, 'display_name', item.owner_name)) ?? 'Preot'}`,
      })),
  );

  return jsonResponse({
    kind: box.kind,
    can_external: box.canSendExternal,
    can_broadcast: box.canBroadcast,
    internal,
    templates: ((templates.data ?? []) as { id: string; name: string; subject: string; body: string }[]).map((item) => ({
      id: item.id,
      name: item.name,
      subject: item.subject,
      body: item.body,
    })),
  });
};
