import { getServer } from '@/lib/server';
import { PaperError, type PaperErrorCode } from '@/lib/paper/fetch';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_REF = 2000;
const STATUS: Record<PaperErrorCode, number> = {
  'bad-ref': 400, 'not-found': 400, withdrawn: 400, 'too-large': 400, offline: 502, failed: 502,
};

export async function POST(req: Request) {
  const b = (await req.json().catch(() => null)) as { ref?: unknown } | null;
  const ref = b && typeof b.ref === 'string' && b.ref.length <= MAX_REF ? b.ref : '';
  if (!ref) return Response.json({ error: 'That doesn’t look like an arXiv link or ID.', code: 'bad-ref' }, { status: 400 });
  try {
    return Response.json(await getServer().papers.get(ref));
  } catch (err) {
    const e = err instanceof PaperError ? err : new PaperError('failed', 'Couldn’t open that paper. Try again in a moment.');
    if (!(err instanceof PaperError)) console.error('[papers]', err);
    return Response.json({ error: e.message, code: e.code }, { status: STATUS[e.code] });
  }
}
