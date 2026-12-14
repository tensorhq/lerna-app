import { NextResponse, type NextRequest } from 'next/server';
import { checkRequest, guardInput } from '@/lib/requestGuard';
import { lockRefusal, serverLock } from '@/lib/lock';

// Next 16 renamed the `middleware` file convention to `proxy`; this is that file.
export function proxy(req: NextRequest) {
  const reason = checkRequest(guardInput(req));
  if (reason) return NextResponse.json({ error: `forbidden: ${reason}` }, { status: 403 });
  // Another Lerna server holds ~/.lerna/server.lock (or ~/.lerna can't be written): refuse every API call
  // but health (which the setup page reads to say so). Proxy runs on the Node.js runtime in Next 16, so it
  // can check the lock file.
  if (req.nextUrl.pathname !== '/api/health') {
    const lock = serverLock();
    if (!lock.ok) return NextResponse.json({ error: lockRefusal(lock) }, { status: 503 });
  }
  return NextResponse.next();
}

export const config = { matcher: '/api/:path*' };
