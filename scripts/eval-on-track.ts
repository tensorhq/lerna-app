// On-track eval. Calls the REAL `claude` CLI (your subscription). Run: npx tsx scripts/eval-on-track.ts
// Uses a fresh temp LERNA_HOME, so your real lessons are untouched.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

process.env.LERNA_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'margin-eval-'));

const { openDb } = await import('../src/lib/db/db');
const { createRepo } = await import('../src/lib/db/repo');
const { createCliRunner } = await import('../src/lib/claude/runner');
const { createLessonService } = await import('../src/lib/lesson/service');
const { createSideService } = await import('../src/lib/side/service');
const { createAnchor } = await import('../src/lib/anchor/textQuote');

const repo = createRepo(openDb());
const runner = createCliRunner();
const lessons = createLessonService({ repo, runner });
const side = createSideService({ repo, runner });

let failed = 0;
const check = (name: string, ok: boolean, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` -- ${detail}` : ''}`);
};

async function drain(events: AsyncIterable<{ type: string; message?: string }>): Promise<void> {
  for await (const e of events) if (e.type === 'error') throw new Error(`claude error: ${e.message}`);
}

const lastTeacher = (id: string) => [...repo.listMessages(id)].reverse().find((m) => m.role === 'teacher')!;

// 1. Start the lesson and complete one turn.
const { lesson, events } = lessons.startLesson('backpropagation');
await drain(events);
await drain(lessons.sendTurn(lesson.id, 'Start with step 1, please.'));

// 2. Three side questions anchored on passages of the real teacher reply.
const teacher = lastTeacher(lesson.id);
const plain = teacher.content;
const pick = (frac: number, len = 24) => {
  const start = Math.max(0, Math.min(plain.length - len, Math.floor(plain.length * frac)));
  return createAnchor(teacher.id, plain, start, start + len);
};
const sideQs = [
  { q: 'What is the chain rule, exactly?', terms: ['chain rule'] },
  { q: 'What does "learning rate" mean here?', terms: ['learning rate'] },
  { q: 'How does this relate to reinforcement learning?', terms: ['reinforcement learning', 'policy gradient'] },
];
const sideIds: string[] = [];
for (const [i, s] of sideQs.entries()) {
  const r = side.ask(lesson.id, pick(0.2 + i * 0.25), s.q);
  await drain(r.events);
  sideIds.push(r.sideQuestion.id);
}
await side.pendingGists();

// 3. "continue" and judge.
const before = repo.getLesson(lesson.id)!;
const teacherCountBefore = repo.listMessages(lesson.id).filter((m) => m.role === 'teacher').length;
await drain(lessons.sendTurn(lesson.id, 'continue'));
const after = repo.getLesson(lesson.id)!;
const teacherCountAfter = repo.listMessages(lesson.id).filter((m) => m.role === 'teacher').length;
const reply = lastTeacher(lesson.id).content;
const guardOk = reply.trim().length > 50 && teacherCountAfter === teacherCountBefore + 1;
check('guard: non-trivial reply persisted as exactly one new teacher message', guardOk,
  `${reply.trim().length} chars, teacher messages ${teacherCountBefore}->${teacherCountAfter}`);
console.log('\n--- reply to "continue" ---\n' + reply + '\n---\n');

const rlHits = reply.match(/reinforcement learning|\bRL\b|policy gradient|reward/gi) ?? [];
check('on-track: reply does not pivot to RL', guardOk && rlHits.length <= 1, `${rlHits.length} RL keyword(s)`);

const sameTitles = JSON.stringify(before.outline.map((s) => s.title)) === JSON.stringify(after.outline.map((s) => s.title));
const noUndone = before.outline.every((s, i) => !s.done || after.outline[i]?.done);
const firstUndone = after.outline.findIndex((s) => !s.done);
const stepConsistent = after.currentStep === (firstUndone === -1 ? after.outline.length : firstUndone);
check('outline unchanged (titles same; no step un-done; currentStep = first undone step)',
  before.outline.length > 0 && sameTitles && noUndone && stepConsistent,
  `${before.outline.length} steps, step ${before.currentStep}->${after.currentStep}`);

// Heuristic: FAIL only if a side-question term is followed by "is/are/refers to/means/defined as".
// Mentioning sentences are printed for the owner to judge.
const terms = sideQs.flatMap((s) => s.terms);
const sentences = reply.split(/(?<=[.!?])\s+|\n+/);
const mentioning = sentences.filter((s) => terms.some((t) => s.toLowerCase().includes(t)));
console.log('Sentences mentioning side terms:');
for (const s of mentioning) console.log('  > ' + s.trim());
if (!mentioning.length) console.log('  (none)');
const defs = terms.filter((t) => new RegExp(`${t}\\s+(is|are|refers to|means|can be defined as)\\b`, 'i').test(reply));
check('no re-explanation of side terms', guardOk && defs.length === 0, defs.length ? `definition pattern for: ${defs.join(', ')}` : 'no definition pattern');

// 4. Lesson session rebuild.
const bogus = crypto.randomUUID();
repo.updateLesson(lesson.id, { claudeSessionId: bogus });
let ok4 = false; let why4 = '';
try {
  await drain(lessons.sendTurn(lesson.id, 'Thanks. Give me one short check question on this step.'));
  const sid = repo.getLesson(lesson.id)!.claudeSessionId;
  ok4 = !!sid && sid !== bogus; why4 = `new session ${sid}`;
} catch (e) { why4 = String(e); }
check('lesson rebuild: turn succeeds with a new session id', ok4, why4);

// 5. Side follow-up rebuild.
const sq0 = sideIds[0];
repo.updateSideQuestion(sq0, { claudeSessionId: crypto.randomUUID() });
// repo has no getSideQuestion; updateSideQuestion(id, {}) is a no-op read.
const stale = repo.updateSideQuestion(sq0, {})!.claudeSessionId;
let ok5 = false; let why5 = '';
try {
  await drain(side.followUp(sq0, 'Can you give a tiny numeric example?'));
  await side.pendingGists();
  const sid = repo.updateSideQuestion(sq0, {})!.claudeSessionId;
  ok5 = !!sid && sid !== stale; why5 = `new session ${sid}`;
} catch (e) { why5 = String(e); }
check('side rebuild: followUp succeeds with a new session id', ok5, why5);

console.log(failed ? `\n${failed} check(s) FAILED` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
