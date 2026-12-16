import { getServer } from '@/lib/server';
import { RepoError, type RepoErrorCode } from '@/lib/repo/meta';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_REF = 2000;
const STATUS: Record<RepoErrorCode, number> = {
  'bad-ref': 400, 'not-found': 400, 'too-large': 400, 'bad-subpath': 400, 'no-gh': 400, offline: 502, failed: 502,
};

export async function POST(req: Request) {
  const b = (await req.json().catch(() => null)) as { ref?: unknown; bare?: unknown } | null;
  const ref = b && typeof b.ref === 'string' && b.ref.length <= MAX_REF ? b.ref : '';
  if (!ref) return Response.json({ error: "That doesn't look like a GitHub repo link.", code: 'bad-ref' }, { status: 400 });
  try {
    return Response.json(await getServer().repos.get(ref, { bare: b?.bare === true }));
  } catch (err) {
    const e = err instanceof RepoError ? err : new RepoError('failed', "Couldn't open that repo. Try again in a moment.");
    if (!(err instanceof RepoError)) console.error('[repos]', err);
    return Response.json({ error: e.message, code: e.code }, { status: STATUS[e.code] });
  }
}
