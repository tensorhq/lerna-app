import { describe, it, expect } from 'vitest';
import { assignPrompt, ensureSides, extrasPrompt, parseAssign, parseExtras, parseStepNotes, stepNotesPrompt } from '@/lib/notes/prompts';
import type { SideMaterial, StepMaterial } from '@/lib/notes/material';

const side = (id: string, gist = 'gist'): SideMaterial => ({ id, anchorText: 'p', question: 'q', thread: '', gist });

describe('parseStepNotes', () => {
  it('splits body from margins', () => {
    expect(parseStepNotes('Body {{side:a}}\n\n<margin id="a">short</margin>\n')).toEqual({ body: 'Body {{side:a}}', margins: { a: 'short' } });
  });
  it('returns null on empty output', () => {
    expect(parseStepNotes('  \n')).toBeNull();
  });
  it('strips a leading heading of any level (the app shows the step title)', () => {
    expect(parseStepNotes('# Step 1: Tensors\n\nBody text.')?.body).toBe('Body text.');
    expect(parseStepNotes('\n### Tensors and autograd\nBody\n\n### Sub\nMore')?.body).toBe('Body\n\n### Sub\nMore');
  });
  it('keeps a body that does not start with a heading, and null when only a heading is left', () => {
    expect(parseStepNotes('Body\n\n## Later heading\nText')?.body).toBe('Body\n\n## Later heading\nText');
    expect(parseStepNotes('#hashtag is not a heading')?.body).toBe('#hashtag is not a heading');
    expect(parseStepNotes('## Only a title\n')).toBeNull();
  });
});

describe('ensureSides', () => {
  it('appends a missing token with the gist as margin', () => {
    expect(ensureSides('Body', {}, [side('a', 'G')])).toEqual({ body: 'Body\n\n{{side:a}}', margins: { a: 'G' } });
  });
  it('reduces a duplicate token to its first occurrence', () => {
    expect(ensureSides('A {{side:a}} B {{side:a}}', { a: 'm' }, [side('a')]).body).toBe('A {{side:a}} B');
  });
  it('removes an unknown id token', () => {
    expect(ensureSides('A {{side:zz}} B', {}, []).body).toBe('A B');
  });
  it('truncates a margin over 400 chars', () => {
    const r = ensureSides('{{side:a}}', { a: 'x'.repeat(500) }, [side('a')]);
    expect(r.margins.a).toBe('x'.repeat(399) + '…');
    expect(r.margins.a.length).toBe(400);
  });
});

describe('stepNotesPrompt', () => {
  it('includes the title, side ids and the grounding sentence', () => {
    const m: StepMaterial = { stepId: 's', title: 'Gradient descent', index: 0, done: false, teacher: ['t'], student: [], sides: [side('abc'), side('def')] };
    const p = stepNotesPrompt(m, null);
    expect(p).toContain('Gradient descent');
    expect(p).toContain('abc');
    expect(p).toContain('def');
    expect(p).toContain('Use only the material below');
  });
  it('tells the model not to open with a heading or restate the step title', () => {
    const m: StepMaterial = { stepId: 's', title: 'T', index: 0, done: false, teacher: ['t'], student: [], sides: [] };
    expect(stepNotesPrompt(m, null)).toContain('Do not start with a heading or restate the step title');
  });
});

describe('paper prompts', () => {
  const m: StepMaterial = { stepId: 's', title: 'T', index: 0, done: false, teacher: ['t'], student: [], sides: [] };
  it('stepNotesPrompt with paper steers by pass; without it, no paper wording', () => {
    const p = stepNotesPrompt(m, null, { paper: true });
    expect(p).toContain('research paper');
    expect(p).toMatch(/Skim:.*problem/);
    expect(p).toMatch(/Grasp:.*central idea.*evidence/);
    expect(p).toMatch(/Dig in:.*limitations/);
    expect(p).toContain('plain text (no links)');
    expect(stepNotesPrompt(m, null)).not.toContain('research paper');
    expect(stepNotesPrompt(m, null, { paper: false })).toBe(stepNotesPrompt(m, null));
    expect(p.replace(/- This lesson reads a research paper[\s\S]*?plain text \(no links\)\.\n/, '')).toBe(stepNotesPrompt(m, null));
  });
  it('extrasPrompt with paper asks for a glance written from the notes', () => {
    const p = extrasPrompt('T', [{ title: 'A', body: 'b', margins: {} }], [], { paper: true });
    for (const l of ['<glance>', '**Problem:**', '**Central idea:**', '**Evidence:**', '**Limitations and open questions:**']) expect(p).toContain(l);
    expect(p).toContain('not copied from the abstract');
    expect(p).toContain('plain text (no links)');
    expect(extrasPrompt('T', [], [])).not.toContain('glance');
  });
  it('parseExtras requires <glance> only when asked', () => {
    const out = '<key_ideas>k</key_ideas><review>r</review>';
    expect(parseExtras(out, { glance: true })).toBeNull();
    expect(parseExtras(`<glance>g</glance>${out}`, { glance: true })).toEqual({ keyIdeas: 'k', review: 'r', glance: 'g' });
    expect(parseExtras(`<glance>g</glance>${out}`)).toEqual({ keyIdeas: 'k', review: 'r', glance: '' });
  });
});

describe('repo prompts', () => {
  const m: StepMaterial = { stepId: 's', title: 'T', index: 0, done: false, teacher: ['t'], student: [], sides: [] };
  it('stepNotesPrompt with repo steers by stage and asks for plain-text code references', () => {
    const p = stepNotesPrompt(m, null, { repo: true });
    expect(p).toContain('reads a code repository');
    expect(p).toMatch(/Overview:.*what it does.*laid out/);
    expect(p).toMatch(/Follow a flow:.*steps of the flow/);
    expect(p).toMatch(/Dig in:.*where to change/);
    expect(p).toContain('plain text (no links)');
    expect(p.replace(/- This lesson reads a code repository[\s\S]*?plain text \(no links\)\.\n/, '')).toBe(stepNotesPrompt(m, null));
  });
  it('extrasPrompt with repo asks for the five-paragraph glance', () => {
    const p = extrasPrompt('T', [{ title: 'A', body: 'b', margins: {} }], [], { repo: true });
    const labels = ['**What it does:**', "**How it's laid out:**", '**The flow we followed:**', '**Where to change things:**', '**Open questions:**'];
    for (const l of labels) expect(p).toContain(l);
    const at = labels.map((l) => p.indexOf(l));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(p).toContain('Codebase at a glance');
    expect(p).toContain('<glance>');
    expect(p).not.toContain('research paper');
  });
});

describe('assignPrompt / parseAssign', () => {
  const outline = [{ id: 'a', title: 'Alpha', done: true }, { id: 'b', title: 'Beta', done: false }];
  const msg = (id: string, content: string) =>
    ({ id, lessonId: 'l', seq: 0, role: 'teacher' as const, content, sentContent: null, segments: null, changedFiles: null, createdAt: 0 });
  const msgs = [msg('m1', 'first text'), msg('m2', 'second text'), msg('m3', 'third text')];

  it('numbers steps and messages from 1', () => {
    const p = assignPrompt(outline, msgs);
    expect(p).toContain('1. Alpha');
    expect(p).toContain('2. Beta');
    expect(p).toContain('first text');
    expect(p).toContain('third text');
    expect(p).toContain('<assign msg="N" step="K"/>');
  });

  it('maps assignments back to ids, ignoring out-of-range numbers', () => {
    const out = 'Sure.\n<assign msg="1" step="1"/>\n<assign msg="3" step="2"/>\n<assign msg="9" step="1"/>\n<assign msg="2" step="7"/>';
    expect(parseAssign(out, outline, msgs)).toEqual({ m1: 'a', m3: 'b' });
  });

  it('returns an empty map for garbage', () => {
    expect(parseAssign('nope', outline, msgs)).toEqual({});
  });
});
