import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { encryptIntegrationConfig } from '../src/lib/integrations/config';
import { EmailNotConfiguredError, type EmailProvider } from '../src/lib/email/provider';
import { createEmailService, loadEmailProvider } from '../src/lib/email/service';
import { escapeHtml, renderEmail } from '../src/lib/email/templates';

// Cheie fictivă, doar pentru teste.
const MASTER_KEY = Buffer.alloc(32, 5).toString('base64');
const message = { to: 'a@example.test', subject: 'S', html: '<p>H</p>', text: 'T' };

describe('serviciul de e-mail', () => {
  it('încarcă furnizorul o singură dată și trimite prin el', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const load = vi.fn().mockResolvedValue({ name: 'Fals', send } satisfies EmailProvider);
    const service = createEmailService(load);
    expect(await service.isConfigured()).toBe(true);
    await service.send(message);
    expect(load).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(message);
  });

  it('fără furnizor sau la eroarea încărcării raportează „neconfigurat”', async () => {
    await expect(createEmailService(async () => null).send(message)).rejects.toBeInstanceOf(EmailNotConfiguredError);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await createEmailService(async () => { throw new Error('db'); }).isConfigured()).toBe(false);
  });

  it('construiește adaptorul Brevo din integrarea activă, decriptată', async () => {
    const encrypted = await encryptIntegrationConfig(MASTER_KEY, { apiKey: 'k', fromAddress: 'parohie@example.test', fromName: '' });
    const rpc = vi.fn().mockResolvedValue({ data: [{ key: 'email.brevo', encrypted_config: encrypted }], error: null });
    const admin = () => ({ rpc }) as unknown as SupabaseClient;
    expect((await loadEmailProvider(admin, MASTER_KEY))?.name).toBe('Brevo');
    expect(rpc).toHaveBeenCalledWith('active_email_integration');
    expect(await loadEmailProvider(admin, undefined)).toBeNull();

    const none = () => ({ rpc: vi.fn().mockResolvedValue({ data: [], error: null }) }) as unknown as SupabaseClient;
    expect(await loadEmailProvider(none, MASTER_KEY)).toBeNull();
  });
});

describe('șabloane e-mail', () => {
  it('escapează textul și acceptă doar linkuri http(s)', () => {
    const rendered = renderEmail({
      subject: 'Notificare',
      paragraphs: ['Text cu <script>alert(1)</script> & ghilimele "x"'],
      action: { label: 'Deschide', url: 'https://platforma.example.test/profil?a=1&b=2' },
    });
    expect(rendered.html).not.toContain('<script>');
    expect(rendered.html).toContain('&lt;script&gt;');
    expect(rendered.html).toContain('href="https://platforma.example.test/profil?a=1&amp;b=2"');
    expect(rendered.text).toContain('Deschide: https://platforma.example.test/profil?a=1&b=2');
    expect(() => renderEmail({ subject: 'X', paragraphs: [], action: { label: 'X', url: 'javascript:alert(1)' } })).toThrow();
    expect(escapeHtml(`'`)).toBe('&#39;');
  });
});
