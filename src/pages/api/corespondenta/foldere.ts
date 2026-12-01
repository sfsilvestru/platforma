import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse, personalDataUnavailableResponse } from '../../../lib/http';
import { mailRpcError, STANDARD_FOLDERS } from '../../../lib/mail/endpoint';
import { reveal } from '../../../lib/personal-data/cipher';

/** Folderele standard și cele personale ale unei căsuțe, cu numărul de mesaje. */
export const GET: APIRoute = async ({ url, locals }) => {
  const mailbox = url.searchParams.get('mailbox');
  if (!isUuid(mailbox)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
  const [{ data, error }, { data: summary }] = await Promise.all([
    locals.supabase.rpc('mail_folders_list', { p_mailbox: mailbox }),
    locals.supabase.rpc('mail_folder_summary', { p_mailbox: mailbox }),
  ]);
  if (error) return mailRpcError(error);
  const counts = new Map(
    ((summary ?? []) as { folder: string; total: number; unread: number }[]).map((item) => [item.folder, item]),
  );
  const custom = await Promise.all(
    ((data ?? []) as { id: string; name: string }[]).map(async (folder) => ({
      id: folder.id,
      name: (await reveal(locals.personalData, 'mail_label', folder.name)) ?? folder.id,
      custom: true,
    })),
  );
  return jsonResponse({
    folders: [...STANDARD_FOLDERS.map((folder) => ({ ...folder, custom: false })), ...custom].map((folder) => ({
      ...folder,
      total: Number(counts.get(folder.id)?.total ?? 0),
      unread: Number(counts.get(folder.id)?.unread ?? 0),
    })),
  });
};

export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  if (!isUuid(body.mailbox)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);

  if (body.action === 'delete') {
    if (typeof body.folder !== 'string' || !/^f-[0-9a-f]{10}$/.test(body.folder)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
    const { error } = await locals.supabase.rpc('mail_delete_folder', { p_mailbox: body.mailbox, p_folder: body.folder });
    return error ? mailRpcError(error) : jsonResponse({ ok: true });
  }

  const name = typeof body.name === 'string' ? body.name.replace(/\s+/g, ' ').trim() : '';
  if (name.length < 1 || name.length > 80) return jsonResponse({ error: 'Numele folderului are între 1 și 80 de caractere.' }, 400);
  if (!locals.personalData) return personalDataUnavailableResponse();
  const { data, error } = await locals.supabase.rpc('mail_create_folder', {
    p_mailbox: body.mailbox,
    p_name: await locals.personalData.seal('mail_label', name),
  });
  return error ? mailRpcError(error) : jsonResponse({ id: data });
};
