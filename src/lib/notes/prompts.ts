import type { SideMaterial, StepMaterial } from './material';
import type { Message, OutlineStep } from '../types';

const MARGIN_MAX = 400;

const PAPER_STEP_RULES = `- This lesson reads a research paper. Write notes on the paper's own content, steered by the pass this section belongs to:
  - Skim: the problem the paper addresses and why it matters.
  - Grasp: the central idea and the evidence for it.
  - Dig in: the limitations and open questions.
- Write section, figure and page references as plain text (no links).
`;

const REPO_STEP_RULES = `- This lesson reads a code repository. Write notes on the code itself, steered by the stage this section belongs to:
  - Overview: what it does and how it is laid out.
  - Follow a flow: the steps of the flow that was followed, in order, naming the files and functions involved.
  - Dig in: where to change things, and what to watch for when changing them.
- Write file, function and line references as plain text (no links).
`;

export function stepNotesPrompt(m: StepMaterial, currentBody: string | null, opts?: { paper?: boolean; repo?: boolean }): string {
  const list = (xs: string[]) => (xs.length ? xs.map((x) => `---\n${x}`).join('\n') : '(none)');
  const sides = m.sides.length
    ? m.sides.map((s) => `[side id: ${s.id}]
Passage: ${s.anchorText}
Question: ${s.question}
Answer gist: ${s.gist}
Thread:
${s.thread}`).join('\n\n')
    : '(none)';
  return `You write study notes for one section of a lesson: "${m.title}" (step ${m.index + 1}${m.done ? ', completed' : ', in progress'}).

Rules:
- Use only the material below. Distill what is in it and add no outside facts.
- Keep the examples, code and math.
- Drop the conversational filler.
- Write for someone reviewing this subject weeks later.
${opts?.paper ? PAPER_STEP_RULES : opts?.repo ? REPO_STEP_RULES : ''}- For each side question, place the token {{side:ID}} at the end of the paragraph that question is about, using its exact id. Use each token exactly once.
- After the body, give each side question a short answer on its own line as <margin id="ID">answer</margin>, at most 3 short lines.
- Do not start with a heading or restate the step title: the app shows the title. Use ### for any sub-headings.
- Return only the Markdown body followed by the margin lines, nothing else.

Teacher material:
${list(m.teacher)}

Student turns:
${list(m.student)}

Side questions:
${sides}

Current notes (revise rather than restart; may be empty):
${currentBody ?? '(none)'}`;
}

/** Splits model output into the body (minus any leading heading) and its `<margin id="ID">…</margin>` entries; null when empty. */
export function parseStepNotes(out: string): { body: string; margins: Record<string, string> } | null {
  const margins: Record<string, string> = {};
  const body = out
    .replace(/<margin\s+id="([^"]+)"\s*>([\s\S]*?)<\/margin>/g, (_, id: string, text: string) => {
      margins[id] = text.trim();
      return '';
    })
    .trim()
    // The app shows the step title; a leading heading would repeat it.
    .replace(/^#{1,6}[ \t][^\n]*(\n+|$)/, '')
    .trim();
  if (!body) return null;
  return { body, margins };
}

const truncate = (s: string) => (s.length > MARGIN_MAX ? s.slice(0, MARGIN_MAX - 1) + '…' : s);

/** Guarantees each side's token appears exactly once and each margin exists and is short. */
export function ensureSides(
  body: string,
  margins: Record<string, string>,
  sides: SideMaterial[],
): { body: string; margins: Record<string, string> } {
  const known = new Set(sides.map((s) => s.id));
  const seen = new Set<string>();
  let out = body.replace(/( ?)\{\{side:([^}\s]*)\}\}/g, (_, sp: string, id: string) => {
    if (!known.has(id) || seen.has(id)) return '';
    seen.add(id);
    return `${sp}{{side:${id}}}`;
  });
  const outMargins: Record<string, string> = {};
  for (const s of sides) {
    if (!seen.has(s.id)) out = `${out.replace(/\s+$/, '')}\n\n{{side:${s.id}}}`;
    outMargins[s.id] = truncate(margins[s.id]?.trim() || s.gist);
  }
  return { body: out, margins: outMargins };
}

/** Per-message excerpt length in the assignment prompt: enough to tell which step it teaches. */
const ASSIGN_EXCERPT = 2000;

/** Asks which outline step each (legacy, unsegmented) teacher message belongs to. Both are numbered from 1. */
export function assignPrompt(outline: OutlineStep[], messages: Message[]): string {
  const steps = outline.map((s, i) => `${i + 1}. ${s.title}`).join('\n');
  const msgs = messages.map((m, i) => {
    const text = m.content.length > ASSIGN_EXCERPT ? m.content.slice(0, ASSIGN_EXCERPT) + '…' : m.content;
    return `[message ${i + 1}]\n${text}`;
  }).join('\n\n');
  return `A lesson followed this outline:
${steps}

Below are the teacher's messages from that lesson, in order. Decide which outline step each message mainly teaches.
Answer with one line per message, exactly in this form and nothing else:
<assign msg="N" step="K"/>
where N is the message number and K is the step number.

${msgs}`;
}

/** Reads `<assign msg="N" step="K"/>` lines (1-based) back into messageId → stepId; bad numbers are skipped. */
export function parseAssign(out: string, outline: OutlineStep[], messages: Message[]): Record<string, string> {
  const r: Record<string, string> = {};
  for (const [, n, k] of out.matchAll(/<assign\s+msg="(\d+)"\s+step="(\d+)"\s*\/?>/g)) {
    const msg = messages[Number(n) - 1];
    const step = outline[Number(k) - 1];
    if (msg && step && !(msg.id in r)) r[msg.id] = step.id;
  }
  return r;
}

const EXTRAS_TAIL = `- Return exactly this and nothing else:
<key_ideas>
(the bullet list)
</key_ideas>
<review>
(the numbered list)
</review>
`;

const PAPER_EXTRAS_TAIL = `- This chapter reads a research paper. Also write "Paper at a glance": a short Markdown block of exactly these four labelled paragraphs, in this order:
**Problem:** ...
**Central idea:** ...
**Evidence:** ...
**Limitations and open questions:** ...
- Write it from the chapter notes and side questions, as the reader came to understand the paper, not copied from the abstract.
- Write section, figure and page references as plain text (no links).
- Return exactly this and nothing else:
<glance>
(the four paragraphs)
</glance>
<key_ideas>
(the bullet list)
</key_ideas>
<review>
(the numbered list)
</review>
`;

const REPO_EXTRAS_TAIL = `- This chapter reads a code repository. Also write "Codebase at a glance": a short Markdown block of exactly these five labelled paragraphs, in this order:
**What it does:** ...
**How it's laid out:** ... (a short map of the main folders)
**The flow we followed:** ... (a few steps)
**Where to change things:** ...
**Open questions:** ...
- Write it from the chapter notes and side questions, as the reader came to understand the codebase, not copied from the README.
- Write file, function and line references as plain text (no links).
- Return exactly this and nothing else:
<glance>
(the five paragraphs)
</glance>
<key_ideas>
(the bullet list)
</key_ideas>
<review>
(the numbered list)
</review>
`;

/** One chapter section as the end-matter writer sees it. */
export type ExtrasNote = { title: string; body: string; margins: Record<string, string> };

/**
 * Asks for a chapter's key ideas and review questions, from its notes and the student's side
 * questions only. The review questions lean toward the side questions: that is where the student
 * was unsure.
 */
export function extrasPrompt(lessonTitle: string, notes: ExtrasNote[], sides: SideMaterial[], opts?: { paper?: boolean; repo?: boolean }): string {
  const sections = notes.length
    ? notes.map((n, i) => {
      const body = n.body.replace(/ ?\{\{side:[^}\s]*\}\}/g, '').trim();
      const margins = Object.values(n.margins).filter((m) => m.trim());
      return `## ${i + 1}. ${n.title}\n${body}${margins.length ? `\n\nMargin notes:\n${margins.map((m) => `- ${m}`).join('\n')}` : ''}`;
    }).join('\n\n')
    : '(none)';
  const asked = sides.length
    ? sides.map((s, i) => `${i + 1}. Question: ${s.question}
   About the passage: ${s.anchorText}
   Answer gist: ${s.gist}`).join('\n')
    : '(none)';
  return `You write the end matter for one chapter of a study book: "${lessonTitle}".

Rules:
- Use only the material below. Add no outside facts, examples or claims that are not in it.
- Key ideas: 3 to 7 short Markdown bullet points, the ideas a reader must keep from this chapter.
- Review questions: 4 to 8 questions as a numbered Markdown list, each answerable from the chapter alone. No answers.
- Weight the review questions toward the student's side questions: those are where the student was unsure. When there are side questions, at least half of the review questions should test what they asked about.
${opts?.paper ? PAPER_EXTRAS_TAIL : opts?.repo ? REPO_EXTRAS_TAIL : EXTRAS_TAIL}
Chapter notes:
${sections}

Side questions the student asked:
${asked}`;
}

/**
 * Reads `<key_ideas>…</key_ideas><review>…</review>`; null unless both are present and non-empty. With
 * `glance`, `<glance>…</glance>` must be present and non-empty too; otherwise `glance` is ''.
 */
export function parseExtras(out: string, opts?: { glance?: boolean }): { keyIdeas: string; review: string; glance: string } | null {
  const keyIdeas = /<key_ideas>([\s\S]*?)<\/key_ideas>/.exec(out)?.[1].trim();
  const review = /<review>([\s\S]*?)<\/review>/.exec(out)?.[1].trim();
  if (!keyIdeas || !review) return null;
  if (!opts?.glance) return { keyIdeas, review, glance: '' };
  const glance = /<glance>([\s\S]*?)<\/glance>/.exec(out)?.[1].trim();
  return glance ? { keyIdeas, review, glance } : null;
}
