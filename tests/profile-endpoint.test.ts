import { describe, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import { POST } from '../src/pages/api/profil/duhovnic';

describe('endpoint duhovnic profil', () => {
  it('salvează alegerea și raportează rezervările viitoare anulate', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: 2, error: null });
    const url = new URL('http://localhost:8787/api/profil/duhovnic');
    const request = new Request(url, {
      method: 'POST',
      headers: {
        Origin: url.origin,
        Accept: 'text/html,application/xhtml+xml',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ duhovnic: 'adrian_argintariu' }),
    });
    const context = {
      request,
      url,
      locals: { supabase: { rpc } },
    } as unknown as Parameters<NonNullable<APIRoute>>[0];

    const response = await POST?.(context);

    expect(response?.status).toBe(303);
    expect(response?.headers.get('Location')).toBe('http://localhost:8787/profil?stare=salvat&anulate=2');
    expect(rpc).toHaveBeenCalledWith('set_confession_priest', { p_priest_key: 'adrian_argintariu' });
  });

  it('respinge originea invalidă fără să apeleze baza de date', async () => {
    const rpc = vi.fn();
    const url = new URL('http://localhost:8787/api/profil/duhovnic');
    const request = new Request(url, {
      method: 'POST',
      headers: {
        Origin: 'https://other.example',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ duhovnic: 'adrian_argintariu' }),
    });
    const context = {
      request,
      url,
      locals: { supabase: { rpc } },
    } as unknown as Parameters<NonNullable<APIRoute>>[0];

    const response = await POST?.(context);

    expect(response?.status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });
});