import { describe, it, expect, afterEach, vi } from 'vitest';
import { openDb } from '@/lib/db/db';
import { createRepo } from '@/lib/db/repo';
import { blockHash } from '@/lib/run/hash';
import { messageBlocks } from '@/lib/run/blocks';
import { resolveBlock } from '@/lib/run/cellRef';
import { unreportedCodeRuns } from '@/lib/run/codeRuns';
import { CellNotFoundError } from '@/lib/run/service';
import { GET as getLesson } from '@/app/api/lessons/[id]/route';
import { POST as run } from '@/app/api/lessons/[id]/run/route';
import { POST as stop } from '@/app/api/lessons/[id]/run/stop/route';
import { POST as restart } from '@/app/api/lessons/[id]/run/restart/route';
import { PUT as putCell } from '@/app/api/lessons/[id]/cells/route';
import { GET as getEnv, DELETE as delEnv } from '@/app/api/lessons/[id]/env/route';

const g = globalThis as unknown as { __lerna?: unknown };
afterEach(() => { delete g.__lerna; });

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (body?: unknown) =>
  new Request('http://127.0.0.1:3000/x', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
const ref = { kind: 'lesson', messageId: 'm1', index: 0 };

function setup(over: Record<string, unknown> = {}) {
  const repo = createRepo(openDb(':memory:'));
  const l = repo.createLesson('T');
  const m = repo.addMessage(l.id, 'teacher', 'Hi\n\n```python\nprint(1)\n```\n');
  const runs = {
    run: vi.fn(async function* () { yield { type: 'stdout', text: '1\n' }; yield { type: 'done', status: 'ok', durationMs: 1, installs: [] }; }),
    stop: vi.fn(), restart: vi.fn(), edit: vi.fn(() => ({ index: 0 })), isBusy: vi.fn(() => false),
  };
  const envs = { info: vi.fn(() => null), preparing: vi.fn(() => [] as string[]), reset: vi.fn(async () => {}) };
  g.__lerna = { repo, runs, envs, lessons: { isBusy: () => false }, ...over };
  return { repo, l, m, runs, envs, ref: { ...ref, messageId: m.id } };
}

describe('POST run', () => {
  it('streams RunEvents as SSE frames', async () => {
    const s = setup();
    const res = await run(req({ ...s.ref, code: 'print(1)' }), ctx(s.l.id));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/event-stream/);
    const text = await res.text();
    expect(text).toContain('event: stdout');
    expect(text).toContain('event: done');
    expect(s.runs.run).toHaveBeenCalledWith(s.l.id, s.ref, 'print(1)', expect.anything());
  });
  it('400 on a bad shape', async () => {
    const s = setup();
    for (const b of [null, { ...s.ref, kind: 'x', code: '' }, { ...s.ref, messageId: '', code: '' }, { ...s.ref, messageId: 'x'.repeat(101), code: '' },
      { ...s.ref, index: -1, code: '' }, { ...s.ref, index: 1.5, code: '' }, { ...s.ref, code: 5 }, { ...s.ref, code: null }]) {
      expect((await run(req(b), ctx(s.l.id))).status).toBe(400);
    }
  });
  it('400 tooLong', async () => {
    const s = setup();
    const res = await run(req({ ...s.ref, code: 'x'.repeat(100_001) }), ctx(s.l.id));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/too long/);
  });
  it('404 for an unknown lesson and for CellNotFoundError', async () => {
    const s = setup();
    expect((await run(req({ ...s.ref, code: 'a' }), ctx('nope'))).status).toBe(404);
    s.runs.run.mockImplementation((() => { throw new CellNotFoundError(); }) as never);
    expect((await run(req({ ...s.ref, code: 'a' }), ctx(s.l.id))).status).toBe(404);
  });
});

describe('stop / restart', () => {
  it('ok, and 404 for an unknown lesson', async () => {
    const s = setup();
    expect(await (await stop(req(), ctx(s.l.id))).json()).toEqual({ ok: true });
    expect(await (await restart(req(), ctx(s.l.id))).json()).toEqual({ ok: true });
    expect(s.runs.stop).toHaveBeenCalledWith(s.l.id);
    expect(s.runs.restart).toHaveBeenCalledWith(s.l.id);
    expect((await stop(req(), ctx('nope'))).status).toBe(404);
    expect((await restart(req(), ctx('nope'))).status).toBe(404);
  });
});

describe('PUT cells', () => {
  it('returns the cell; null resets', async () => {
    const s = setup();
    const res = await putCell(req({ ...s.ref, code: 'x=1' }), ctx(s.l.id));
    expect(await res.json()).toEqual({ cell: { index: 0 } });
    await putCell(req({ ...s.ref, code: null }), ctx(s.l.id));
    expect(s.runs.edit).toHaveBeenLastCalledWith(s.l.id, s.ref, null);
  });
  it('400 on bad shape or too long; 404 unknown lesson or cell', async () => {
    const s = setup();
    expect((await putCell(req({ ...s.ref, code: 3 }), ctx(s.l.id))).status).toBe(400);
    expect((await putCell(req({ ...s.ref, code: 'x'.repeat(100_001) }), ctx(s.l.id))).status).toBe(400);
    expect((await putCell(req({ ...s.ref, code: 'a' }), ctx('nope'))).status).toBe(404);
    s.runs.edit.mockImplementation((() => { throw new CellNotFoundError(); }) as never);
    expect((await putCell(req({ ...s.ref, code: 'a' }), ctx(s.l.id))).status).toBe(404);
  });
});

describe('env', () => {
  it('GET returns env or null, with preparing from the manager', async () => {
    const s = setup();
    expect(await (await getEnv(req(), ctx(s.l.id))).json()).toEqual({ env: null });
    s.envs.info.mockReturnValue({ dir: 'd', packages: [], preparing: [] } as never);
    s.envs.preparing.mockReturnValue(['torch']);
    expect((await (await getEnv(req(), ctx(s.l.id))).json()).env.preparing).toEqual(['torch']);
    expect((await getEnv(req(), ctx('nope'))).status).toBe(404);
  });
  it('DELETE 409 while busy or installing, else resets', async () => {
    const s = setup();
    s.runs.isBusy.mockReturnValue(true);
    const busy = await delEnv(req(), ctx(s.l.id));
    expect(busy.status).toBe(409);
    expect(await busy.json()).toEqual({ error: 'busy' });
    s.runs.isBusy.mockReturnValue(false);
    s.envs.preparing.mockReturnValue(['torch']);
    expect((await delEnv(req(), ctx(s.l.id))).status).toBe(409);
    expect(s.envs.reset).not.toHaveBeenCalled();
    s.envs.preparing.mockReturnValue([]);
    expect(await (await delEnv(req(), ctx(s.l.id))).json()).toEqual({ ok: true });
    expect(s.envs.reset).toHaveBeenCalledWith(s.l.id);
    expect(s.runs.restart).toHaveBeenCalledWith(s.l.id);
    expect(s.runs.restart.mock.invocationCallOrder[0]).toBeLessThan(s.envs.reset.mock.invocationCallOrder[0]);
    expect((await delEnv(req(), ctx('nope'))).status).toBe(404);
  });
});

describe('GET lesson includes cells with currentHash', () => {
  it('hash of the block now, null when the block is gone', async () => {
    const s = setup();
    const sq = s.repo.createSideQuestion(s.l.id, { messageId: s.m.id, exact: 'e', prefix: '', suffix: '' }, 'Why?');
    const t = s.repo.addSideTurn(sq.id, 'assistant', '```py\nprint(2)\n```');
    const h = blockHash('print(1)');
    s.repo.saveEdit(s.l.id, s.ref as never, h, 'print(9)');
    s.repo.saveEdit(s.l.id, { kind: 'lesson', messageId: s.m.id, index: 3 }, 'old', 'z');
    s.repo.saveEdit(s.l.id, { kind: 'side', messageId: t.id, index: 0 }, blockHash('print(2)'), 'y');
    const body = await (await getLesson(req(), ctx(s.l.id))).json();
    const by = (k: string, i: number) => body.cells.find((c: any) => c.kind === k && c.index === i);
    expect(by('lesson', 0).currentHash).toBe(h);
    expect(by('lesson', 0).editedCode).toBe('print(9)');
    expect(by('lesson', 3).currentHash).toBeNull();
    expect(by('side', 0).currentHash).toBe(blockHash('print(2)'));
  });
});

describe('one block source for server and client', () => {
  it('a ~~~python fence with \\( \\) gives the same code to the page, the hash, the lesson GET and code_runs', async () => {
    const s = setup();
    const content = 'See \\(x\\).\n\n~~~python\nprint("\\(x\\)")\n~~~\n';
    const m = s.repo.addMessage(s.l.id, 'teacher', content);
    const shown = messageBlocks(content)[0].code; // what the page shows and sends
    expect(shown).toBe('print("\\(x\\)")'); // fenced code is never altered by normalizeMath
    const r = resolveBlock(s.repo, s.l.id, { kind: 'lesson', messageId: m.id, index: 0 });
    expect(r.code).toBe(shown);
    expect(r.originalHash).toBe(blockHash(shown));
    s.repo.saveEdit(s.l.id, { kind: 'lesson', messageId: m.id, index: 0 }, r.originalHash, 'print(0)');
    const body = await (await getLesson(req(), ctx(s.l.id))).json();
    expect(body.cells.find((c: any) => c.messageId === m.id).currentHash).toBe(blockHash(shown));
    s.repo.startCell(s.l.id, { kind: 'lesson', messageId: m.id, index: 0 }, r.originalHash, shown);
    s.repo.finishCell(m.id, 0, { status: 'ok', output: [], durationMs: 1, installs: [] });
    expect(unreportedCodeRuns(s.repo, s.l.id).block).toContain('(as written)');
  });
});
