import type { APIRoute } from 'astro';
import { isUuid, jsonResponse } from '../../../lib/http';
import { getMessage, loadParsed, mailRpcError, storageUnavailableResponse } from '../../../lib/mail/endpoint';
import { loadRequestMailStore } from '../../../lib/mail/request-store';

/** Tipuri afișate direct în browser (previzualizare); restul se descarcă. */
const PREVIEW_TYPES = new Set([
  'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'text/plain',
  'audio/mpeg', 'audio/ogg', 'audio/wav', 'audio/webm', 'video/mp4', 'video/webm',
]);

function disposition(kind: 'inline' | 'attachment', filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

function fileResponse(content: Uint8Array, type: string, kind: 'inline' | 'attachment', filename: string): Response {
  const body = new Uint8Array(content.byteLength);
  body.set(content);
  return new Response(body, {
    headers: {
      'Content-Type': type === 'text/plain' ? 'text/plain; charset=utf-8' : type,
      'Content-Disposition': disposition(kind, filename),
      'Content-Length': String(body.byteLength),
      'Cache-Control': 'private, no-store',
      // Un atașament deschis direct nu poate rula scripturi și nu are acces la platformă.
      'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; media-src 'self'; sandbox",
    },
  });
}

export const GET: APIRoute = async ({ url, locals }) => {
  const id = url.searchParams.get('id');
  const index = url.searchParams.get('index');
  const eml = url.searchParams.get('eml') === '1';
  if (!isUuid(id) || (!eml && !/^\d{1,3}$/.test(index ?? ''))) return jsonResponse({ error: 'Cerere invalidă.' }, 400);
  const { row, error } = await getMessage(locals.supabase, id);
  if (error || !row) return error ? mailRpcError(error) : jsonResponse({ error: 'Mesaj inexistent.' }, 404);
  const store = await loadRequestMailStore();
  if (!store) return storageUnavailableResponse();

  if (eml) {
    const raw = await store.get(row.object_key);
    if (!raw) return jsonResponse({ error: 'Originalul mesajului lipsește din stocare.' }, 410);
    return fileResponse(raw, 'message/rfc822', 'attachment', `${row.created_at.slice(0, 10)}-${row.id}.eml`);
  }
  const loaded = await loadParsed(store, row.object_key);
  const file = loaded?.parsed.attachments[Number(index)];
  if (!file) return jsonResponse({ error: 'Atașament inexistent.' }, 404);
  const preview = url.searchParams.get('preview') === '1' && PREVIEW_TYPES.has(file.contentType);
  return fileResponse(file.content, preview ? file.contentType : 'application/octet-stream', preview ? 'inline' : 'attachment', file.filename);
};
