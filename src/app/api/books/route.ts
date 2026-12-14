import { getServer } from '@/lib/server';
import { LIMITS, tooLong } from '@/lib/limits';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Books (Journal last) and the one the start picker defaults to. */
export async function GET() {
  const { repo } = getServer();
  return Response.json({ books: repo.listBooks(), lastBookId: repo.lastBook().id });
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const title = typeof body?.title === 'string' ? body.title.trim() : '';
  if (!title) return Response.json({ error: 'title required' }, { status: 400 });
  if (title.length > LIMITS.bookTitle) return tooLong('title', LIMITS.bookTitle);
  return Response.json(getServer().repo.createBook(title), { status: 201 });
}
