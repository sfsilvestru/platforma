import { describe, expect, it } from 'vitest';
import { createCloudflareRouting } from '../src/lib/mail/cloudflare-routing';

const config = { apiToken: 'token', accountId: 'a'.repeat(32), zoneId: 'b'.repeat(32), workerName: 'platforma-test' };

function fakeCloudflare(rules: unknown[]) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    calls.push({ method, path: url.pathname, body: init?.body ? JSON.parse(String(init.body)) : null });
    const result = method === 'GET' ? rules : {};
    return new Response(JSON.stringify({ success: true, result, result_info: { total_pages: 1 } }), { status: 200 });
  }) as typeof fetch;
  return { routing: createCloudflareRouting(config, fetchImpl), calls };
}

const rule = (id: string, address: string, action: { type: string; value?: string[] }, enabled = true) => ({
  id, enabled, matchers: [{ type: 'literal', field: 'to', value: address }], actions: [action],
});

describe('reguli Email Routing pe adresă', () => {
  it('citește doar regulile pentru o singură adresă, cu Workerul țintă', async () => {
    const { routing } = fakeCloudflare([
      rule('r1', 'Contact@Parohie.test', { type: 'worker', value: ['platforma-test'] }),
      rule('r2', 'alt@parohie.test', { type: 'forward', value: ['x@example.test'] }, false),
      { id: 'r3', enabled: true, matchers: [{ type: 'all' }], actions: [{ type: 'drop' }] },
    ]);
    expect(await routing.listAddressRules()).toEqual([
      { id: 'r1', address: 'contact@parohie.test', enabled: true, worker: 'platforma-test' },
      { id: 'r2', address: 'alt@parohie.test', enabled: false, worker: null },
    ]);
  });

  it('actualizează regula existentă sau creează una nouă către Worker; ștergerea elimină regulile adresei', async () => {
    const { routing, calls } = fakeCloudflare([rule('r1', 'contact@parohie.test', { type: 'drop' }, false)]);
    await routing.routeAddressToWorker('contact@parohie.test');
    await routing.routeAddressToWorker('pr.test@parohie.test');
    const writes = calls.filter((call) => call.method !== 'GET');
    expect(writes.map((call) => [call.method, call.path.split('/routing/')[1]])).toEqual([['PUT', 'rules/r1'], ['POST', 'rules']]);
    expect(writes[1].body).toMatchObject({
      enabled: true,
      matchers: [{ type: 'literal', field: 'to', value: 'pr.test@parohie.test' }],
      actions: [{ type: 'worker', value: ['platforma-test'] }],
    });

    expect(await routing.removeAddressRules('contact@parohie.test')).toBe(1);
    expect(calls.at(-1)).toMatchObject({ method: 'DELETE' });
    expect(await routing.removeAddressRules('nimeni@parohie.test')).toBe(0);
  });
});
