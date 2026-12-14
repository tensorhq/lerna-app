import { describe, it, expect } from 'vitest';
import { checkRequest, type GuardInput } from '@/lib/requestGuard';

const ok: GuardInput = { method: 'POST', host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000', contentType: 'application/json' };
const check = (o: Partial<GuardInput>) => checkRequest({ ...ok, ...o });

describe('checkRequest', () => {
  it('allows the app’s own requests on 127.0.0.1 or localhost, any port', () => {
    expect(check({})).toBeNull();
    expect(check({ host: 'localhost:4123', origin: 'http://localhost:4123' })).toBeNull();
    expect(check({ contentType: 'application/json; charset=utf-8' })).toBeNull();
    expect(check({ method: 'GET', origin: null, contentType: null })).toBeNull();
    expect(check({ origin: null })).toBeNull(); // no Origin (e.g. curl) is fine when Host is local
  });
  it('rejects a foreign Host (DNS rebinding)', () => {
    expect(check({ host: 'evil.example:3000', origin: 'http://evil.example:3000' })).toBe('bad host');
    expect(check({ method: 'GET', host: 'evil.example', origin: null, contentType: null })).toBe('bad host');
    expect(check({ host: null })).toBe('bad host');
    expect(check({ host: '127.0.0.1.evil.example:3000' })).toBe('bad host');
  });
  it('rejects a cross-site Origin', () => {
    expect(check({ origin: 'https://evil.example' })).toBe('cross-origin');
    expect(check({ origin: 'http://localhost:3000' })).toBe('cross-origin'); // different host than Host
    expect(check({ origin: 'http://127.0.0.1:3001' })).toBe('cross-origin');
    expect(check({ origin: 'null' })).toBe('cross-origin');
  });
  it('requires application/json for mutating methods', () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(check({ method, contentType: 'text/plain' })).toMatch(/content-type/);
      expect(check({ method, contentType: null })).toMatch(/content-type/);
    }
    expect(check({ contentType: 'application/x-www-form-urlencoded' })).toMatch(/content-type/);
    expect(check({ method: 'GET', contentType: 'text/plain' })).toBeNull();
  });
});
