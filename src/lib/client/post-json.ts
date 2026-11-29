export type PostResult = { ok: true; data: Record<string, unknown> } | { ok: false; error: string };

/** POST JSON către API-ul propriu; întoarce mesajul de eroare al serverului, fără excepții. */
export async function postJson(path: string, body: unknown): Promise<PostResult> {
  try {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = ((await response.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    if (response.ok) return { ok: true, data };
    return { ok: false, error: typeof data.error === 'string' ? data.error : 'Operația nu a putut fi efectuată.' };
  } catch {
    return { ok: false, error: 'Conexiunea cu serverul a eșuat. Verificați rețeaua și încercați din nou.' };
  }
}
