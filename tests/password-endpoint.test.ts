import { describe, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import { POST } from '../src/pages/api/profil/parola';

describe('endpoint schimbare parolă', () => {
  it('cere adaptorului schimbarea parolei și redirecționează la succes', async () => {
    const changePassword = vi.fn().mockResolvedValue('ok');
    const url = new URL('http://localhost:8787/api/profil/parola');
    const request = new Request(url, {
      method: 'POST',
      headers: {
        Origin: url.origin,
        Accept: 'text/html,application/xhtml+xml',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        parola_curenta: 'ParolaVeche123',
        parola_noua: 'ParolaNoua456!',
        confirmare: 'ParolaNoua456!',
      }),
    });
    const context = { request, url, locals: { auth: { changePassword } } } as unknown as Parameters<NonNullable<APIRoute>>[0];

    const response = await POST?.(context);

    expect(response?.status).toBe(303);
    expect(response?.headers.get('Location')).toBe('http://localhost:8787/profil/securitate?stare=actualizata');
    expect(changePassword).toHaveBeenCalledWith('ParolaVeche123', 'ParolaNoua456!');
  });

  it('refuză parole noi care nu respectă politica înainte de a apela adaptorul', async () => {
    const changePassword = vi.fn();
    const url = new URL('http://localhost:8787/api/profil/parola');
    const request = new Request(url, {
      method: 'POST',
      headers: {
        Origin: url.origin,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ parola_curenta: 'ParolaVeche123', parola_noua: 'short', confirmare: 'short' }),
    });
    const context = { request, url, locals: { auth: { changePassword } } } as unknown as Parameters<NonNullable<APIRoute>>[0];

    const response = await POST?.(context);

    expect(response?.status).toBe(303);
    expect(response?.headers.get('Location')).toContain('stare=politica');
    expect(changePassword).not.toHaveBeenCalled();
  });
});