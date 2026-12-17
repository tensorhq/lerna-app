import fs from 'node:fs';
import { getServer } from '@/lib/server';
import { pdfPath } from '@/lib/paper/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PID = /^(?:[A-Za-z0-9._-]+v\d+|file-[0-9a-f]{12})$/;

export async function GET(_req: Request, ctx: { params: Promise<{ pid: string }> }) {
  const { pid } = await ctx.params;
  const notFound = () => Response.json({ error: 'not found' }, { status: 404 });
  if (!PID.test(pid) || !getServer().repo.getPaper(pid)) return notFound();
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(pdfPath(pid));
  } catch {
    return notFound();
  }
  return new Response(new Uint8Array(bytes), {
    headers: { 'Content-Type': 'application/pdf', 'Cache-Control': 'private, max-age=31536000, immutable' },
  });
}
