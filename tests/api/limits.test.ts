import { describe, it, expect } from 'vitest';
import { POST as startLesson } from '@/app/api/lessons/route';
import { POST as turn } from '@/app/api/lessons/[id]/turn/route';
import { POST as side } from '@/app/api/lessons/[id]/side/route';
import { POST as followUp } from '@/app/api/side/[sid]/followup/route';

// Every case is rejected during validation, before getServer() opens a database or runs Claude.
const req = (body: unknown) =>
  new Request('http://127.0.0.1:3000/x', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const ctx = { params: Promise.resolve({ id: 'L', sid: 'S' }) };
const x = (n: number) => 'x'.repeat(n);
const anchor = (o: Record<string, string> = {}) => ({ messageId: 'm', exact: 'e', prefix: '', suffix: '', ...o });

describe('request size caps → 400', () => {
  it('topic > 500', async () => {
    const r = await startLesson(req({ topic: x(501) }));
    expect(r.status).toBe(400);
    expect((await r.json()).error).toMatch(/too long/);
  });
  it('turn and follow-up text > 20,000', async () => {
    expect((await turn(req({ text: x(20_001) }), ctx as any)).status).toBe(400);
    expect((await followUp(req({ text: x(20_001) }), ctx as any)).status).toBe(400);
  });
  it('question > 2,000, exact > 2,000, prefix/suffix > 200', async () => {
    expect((await side(req({ anchor: anchor(), question: x(2001) }), ctx as any)).status).toBe(400);
    expect((await side(req({ anchor: anchor({ exact: x(2001) }), question: 'q' }), ctx as any)).status).toBe(400);
    expect((await side(req({ anchor: anchor({ prefix: x(201) }), question: 'q' }), ctx as any)).status).toBe(400);
    expect((await side(req({ anchor: anchor({ suffix: x(201) }), question: 'q' }), ctx as any)).status).toBe(400);
  });
});
