import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse } from '../../../lib/http';
import { mailRpcError, revealListRow, searchKey, type ListRow } from '../../../lib/mail/endpoint';

const PAGE = 20;
const SEARCH_SCAN = 500;

/** Lista mesajelor unui folder; căutarea se face în Worker, după decriptare. */
export const GET: APIRoute = async ({ url, locals }) => {
  const mailbox = url.searchParams.get('mailbox');
  const folder = url.searchParams.get('folder') ?? 'inbox';
  const beforeAt = url.searchParams.get('before_at');
  const beforeId = url.searchParams.get('before_id');
  const search = searchKey((url.searchParams.get('search') ?? '').trim().slice(0, 160));
  if (!isUuid(mailbox) || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(folder)
    || (beforeId !== null && !isUuid(beforeId)) || (beforeAt !== null && Number.isNaN(Date.parse(beforeAt)))) {
    return jsonResponse({ error: 'Cerere invalidă.' }, 400);
  }

  const [{ data, error }, { data: summary }] = await Promise.all([
    locals.supabase.rpc('mail_list', {
      p_mailbox: mailbox,
      p_folder: folder,
      p_before_at: search ? null : beforeAt,
      p_before_id: search ? null : beforeId,
      p_limit: search ? SEARCH_SCAN : PAGE + 1,
    }),
    locals.supabase.rpc('mail_folder_summary', { p_mailbox: mailbox }),
  ]);
  if (error) return mailRpcError(error);

  const rows = (data ?? []) as ListRow[];
  const page = search ? rows : rows.slice(0, PAGE);
  let messages = await Promise.all(page.map((row) => revealListRow(locals.personalData, row)));
  if (search) messages = messages.filter((message) => searchKey(`${message.subject} ${message.party}`).includes(search)).slice(0, 100);
  const last = page.at(-1);
  const counts = Object.fromEntries(
    ((summary ?? []) as { folder: string; total: number; unread: number }[]).map((item) => [item.folder, { total: Number(item.total), unread: Number(item.unread) }]),
  );

  return jsonResponse({
    messages,
    counts,
    next: !search && rows.length > PAGE && last ? { before_at: last.created_at, before_id: last.id } : null,
  });
};

const ACTIONS = new Set(['read', 'unread', 'move', 'purge']);

export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const action = typeof body.action === 'string' && ACTIONS.has(body.action) ? body.action : null;
  const ids = Array.isArray(body.ids) && body.ids.length >= 1 && body.ids.length <= 100 && body.ids.every(isUuid) ? (body.ids as string[]) : null;
  if (!action || !ids) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
  const { supabase } = locals;

  if (action === 'read' || action === 'unread') {
    const { data, error } = await supabase.rpc('mail_set_read', { p_ids: ids, p_read: action === 'read' });
    if (error) return mailRpcError(error);
    return jsonResponse({ messages: data ?? [] });
  }
  if (action === 'move') {
    const folder = typeof body.folder === 'string' ? body.folder : '';
    const { data, error } = await supabase.rpc('mail_move', { p_ids: ids, p_folder: folder });
    if (error) return mailRpcError(error);
    return jsonResponse({ moved: data });
  }
  const { data, error } = await supabase.rpc('mail_purge', { p_ids: ids });
  if (error) return mailRpcError(error);
  return jsonResponse({ purged: data });
};
