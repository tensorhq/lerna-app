import { getServer } from '@/lib/server';
import { PaperError, type PaperErrorCode } from '@/lib/paper/fetch';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_REF = 2000;
const STATUS: Record<PaperErrorCode, number> = {
  'bad-ref': 400, 'not-found': 400, withdrawn: 400, 'too-large': 400, offline: 502, failed: 502,
};

const BAD_REF = 'That doesn’t look like an arXiv link or ID.';
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** `{ ref }` (arXiv), `{ path }` (a PDF on this Mac) or `{ upload: { name, data } }` (base64, browser build). */
export async function POST(req: Request) {
  const b = (await req.json().catch(() => null)) as unknown;
  const body = isObj(b) ? b : {};
  const { papers, localPapers } = getServer();
  let open: (() => Promise<unknown>) | null = null;
  if (typeof body.ref === 'string' && body.ref && body.ref.length <= MAX_REF) open = () => papers.get(body.ref as string);
  else if (typeof body.path === 'string' && body.path && body.path.length <= MAX_REF) open = () => localPapers.fromPath(body.path as string);
  else if (isObj(body.upload) && typeof body.upload.name === 'string' && typeof body.upload.data === 'string') {
    const { name, data } = body.upload as { name: string; data: string };
    open = () => localPapers.fromUpload(name, data);
  }
  if (!open) return Response.json({ error: BAD_REF, code: 'bad-ref' }, { status: 400 });
  try {
    return Response.json(await open());
  } catch (err) {
    const e = err instanceof PaperError ? err : new PaperError('failed', 'Couldn’t open that paper. Try again in a moment.');
    if (!(err instanceof PaperError)) console.error('[papers]', err);
    return Response.json({ error: e.message, code: e.code }, { status: STATUS[e.code] });
  }
}
