/**
 * Guards the localhost API against other websites: a cross-site "simple" POST (text/plain, no preflight)
 * could otherwise start Claude runs on the owner's subscription, and a DNS-rebinding page could read lessons.
 * Pure so it can be unit-tested; src/proxy.ts applies it to /api/*.
 */
export type GuardInput = { method: string; host: string | null; origin: string | null; contentType: string | null };

const LOCAL_HOST = /^(127\.0\.0\.1|localhost)(:\d{1,5})?$/i;
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Returns null when the request is allowed, else the reason it is refused (sent with a 403). */
export function checkRequest(r: GuardInput): string | null {
  const host = r.host?.trim() ?? '';
  if (!LOCAL_HOST.test(host)) return 'bad host';
  if (r.origin !== null) {
    let originHost: string | null = null;
    try {
      const u = new URL(r.origin);
      if (u.protocol === 'http:' || u.protocol === 'https:') originHost = u.host;
    } catch { /* "null" or malformed */ }
    if (originHost === null || originHost.toLowerCase() !== host.toLowerCase()) return 'cross-origin';
  }
  if (MUTATING.has(r.method.toUpperCase())) {
    const type = (r.contentType ?? '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/json') return 'content-type must be application/json';
  }
  return null;
}

/** What checkRequest reads from a request; src/proxy.ts passes every /api request through this. */
export function guardInput(req: Pick<Request, 'method' | 'headers'>): GuardInput {
  return {
    method: req.method,
    host: req.headers.get('host'),
    origin: req.headers.get('origin'),
    contentType: req.headers.get('content-type'),
  };
}
