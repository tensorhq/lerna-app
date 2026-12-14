import { createHash } from 'node:crypto';

/** Server-only: never import from client components. */
export function blockHash(code: string): string {
  return createHash('sha256').update(code).digest('hex').slice(0, 16);
}
