import { checkRequest, guardInput } from '@/lib/requestGuard';

const ORIGIN = 'http://127.0.0.1:3000';

/** The request a same-origin page sends for fetch(url, init), with the Host and Origin a browser adds. */
export function asSent(url: string, init: RequestInit = {}, drop: string[] = []): Request {
  const headers = new Headers(init.headers);
  headers.set('Host', new URL(ORIGIN).host);
  headers.set('Origin', ORIGIN);
  for (const h of drop) headers.delete(h);
  return new Request(new URL(url, ORIGIN), { method: init.method ?? 'GET', headers, body: init.body });
}

/** What src/proxy.ts decides for that request: null when allowed, else the refusal reason. */
export const proxyVerdict = (url: string, init?: RequestInit, drop?: string[]) => checkRequest(guardInput(asSent(url, init, drop)));
