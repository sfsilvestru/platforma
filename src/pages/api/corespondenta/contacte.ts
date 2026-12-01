import type { APIRoute } from 'astro';
import { isSameOrigin, isUuid, jsonResponse, personalDataUnavailableResponse } from '../../../lib/http';
import { mailRpcError, searchKey } from '../../../lib/mail/endpoint';
import { reveal } from '../../../lib/personal-data/cipher';

const PAGE = 50;

interface ContactRow {
  id: string;
  email: string | null;
  name: string | null;
  account_id: number | null;
  status: 'activ' | 'blocat' | 'spam';
  categories: string | null;
  last_activity_at: string;
}

function parseCategories(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

/** Agenda căsuței: contactele se decriptează și se filtrează în Worker. */
export const GET: APIRoute = async ({ url, locals }) => {
  const mailbox = url.searchParams.get('mailbox');
  if (!isUuid(mailbox)) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
  const search = searchKey((url.searchParams.get('search') ?? '').trim().slice(0, 160));
  const category = (url.searchParams.get('category') ?? '').slice(0, 64);
  const page = Math.max(0, Math.min(1000, Number.parseInt(url.searchParams.get('page') ?? '0', 10) || 0));
  const suggest = url.searchParams.get('suggest') === '1';
  const cipher = locals.personalData;

  const { data, error } = await locals.supabase.rpc('mail_contacts_list', { p_mailbox: mailbox });
  if (error) return mailRpcError(error);
  const contacts = await Promise.all(
    ((data ?? []) as ContactRow[]).map(async (row) => ({
      id: row.id,
      email: await reveal(cipher, 'email', row.email),
      name: await reveal(cipher, 'display_name', row.name),
      account_id: row.account_id,
      status: row.status,
      categories: parseCategories(await reveal(cipher, 'mail_label', row.categories)),
      last_activity_at: row.last_activity_at,
    })),
  );
  const matches = contacts.filter((contact) =>
    (!search || searchKey(`${contact.name ?? ''} ${contact.email ?? ''} ${contact.account_id ?? ''}`).includes(search))
    && (!category || (category === '__fara' ? contact.categories.length === 0 : contact.categories.includes(category))));

  if (suggest) {
    return jsonResponse({
      suggestions: matches.filter((contact) => contact.status === 'activ').slice(0, 8).map((contact) => ({
        type: contact.account_id ? 'cont' : 'email',
        value: contact.account_id ? String(contact.account_id) : contact.email,
        label: contact.name ?? contact.email ?? '',
      })),
    });
  }

  const slice = matches.slice(page * PAGE, (page + 1) * PAGE);
  const { data: activity } = slice.length
    ? await locals.supabase.rpc('mail_contact_activity', { p_mailbox: mailbox, p_contacts: slice.map((contact) => contact.id) })
    : { data: [] };
  const events = new Map<string, { direction: string; channel: string; created_at: string }[]>();
  for (const event of (activity ?? []) as { contact_id: string; direction: string; channel: string; created_at: string }[]) {
    events.set(event.contact_id, [...(events.get(event.contact_id) ?? []), event]);
  }
  return jsonResponse({
    total: matches.length,
    categories: [...new Set(contacts.flatMap((contact) => contact.categories))].sort((a, b) => a.localeCompare(b, 'ro-RO')),
    contacts: slice.map((contact) => ({ ...contact, events: events.get(contact.id) ?? [] })),
  });
};

const ACTIONS = new Set(['blocheaza', 'spam', 'deblocheaza', 'sterge', 'categorii']);

export const POST: APIRoute = async ({ request, url, locals }) => {
  if (!isSameOrigin(request, url)) return jsonResponse({ error: 'Origine invalidă.' }, 403);
  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const action = typeof body.action === 'string' && ACTIONS.has(body.action) ? body.action : null;
  if (!isUuid(body.contact) || !action) return jsonResponse({ error: 'Cerere invalidă.' }, 400);

  let categories: string | null = null;
  if (action === 'categorii') {
    const list = Array.isArray(body.categories) ? body.categories : null;
    const clean = list?.map((item) => (typeof item === 'string' ? item.replace(/\s+/g, ' ').trim() : ''));
    if (!clean || clean.length > 20 || clean.some((item) => item.length < 1 || item.length > 64)) {
      return jsonResponse({ error: 'Cel mult 20 de categorii, fiecare de 1–64 de caractere.' }, 400);
    }
    if (!locals.personalData) return personalDataUnavailableResponse();
    categories = clean.length ? await locals.personalData.seal('mail_label', JSON.stringify([...new Set(clean)])) : null;
  }
  const { error } = await locals.supabase.rpc('mail_update_contact', { p_contact: body.contact, p_action: action, p_categories: categories });
  return error ? mailRpcError(error) : jsonResponse({ ok: true });
};
