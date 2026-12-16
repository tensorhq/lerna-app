import { getServer } from '@/lib/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** An image in the repo for a README shown formatted (PNG, JPEG, GIF or WebP from the file list only; never SVG or HTML). */
export async function GET(req: Request, ctx: { params: Promise<{ rid: string }> }) {
  const { rid } = await ctx.params;
  const path = new URL(req.url).searchParams.get('path');
  let id: string;
  try { id = decodeURIComponent(rid); } catch { return new Response(null, { status: 404 }); }
  if (!path) return new Response(null, { status: 404 });
  try {
    const img = await getServer().repos.readImage(id, path);
    if (!img) return new Response(null, { status: 404 });
    return new Response(new Uint8Array(img.bytes), {
      headers: {
        'Content-Type': img.type,
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Cache-Control': 'private, max-age=3600',
      },
    });
  } catch (err) {
    console.error('[repos] image', err);
    return new Response(null, { status: 404 });
  }
}
