import type { Repo } from '@/lib/db/repo';
import type { ClaudeRunner } from '@/lib/claude/runner';
import type { ClaudeEvent } from '@/lib/claude/stream';
import { collectChanges, collectDenied, runWithSession } from '@/lib/claude/session';
import { detach } from '@/lib/detach';
import { unreportedCodeRuns } from '@/lib/run/codeRuns';
import { SIDE_FOLLOWUP_FRAMING, foldersNote, gistPrompt, sideQuestionPrompt } from '@/lib/teacher/prompts';
import { BusyError, NotFoundError, renderTranscript, runSetup, type LessonFilesDeps } from '@/lib/lesson/service';
import { readPaperText } from '@/lib/paper/store';
import { findQuote, sectionAt } from '@/lib/paper/quote';
import { isCodeAnchor, isPaperAnchor, type Anchor, type PinState, type SideQuestion, type SideTurn } from '@/lib/types';

function renderSideThread(anchor: Anchor, turns: SideTurn[]): string {
  const body = turns
    .map((t) => `[${t.role === 'user' ? 'Student' : 'Teacher'}]\n${t.content}`)
    .join('\n\n');
  return `<prior_side_thread>\nHighlighted: «${anchor.exact}»\n\n${body}\n</prior_side_thread>\n\n`;
}

export function createSideService(deps: {
  repo: Repo;
  runner: ClaudeRunner;
  /** Called after a gist is stored; the server uses it to request a notes update. */
  onGist?: (lessonId: string) => void;
  /** Reads a paper's extracted text; injectable so tests need no disk. */
  paperText?: (paperId: string) => { pages: string[] } | null;
} & LessonFilesDeps) {
  const { repo, runner, onGist } = deps;
  const paperText = deps.paperText ?? readPaperText;
  const following = new Set<string>();
  const pending = new Set<Promise<void>>();
  const gens = new Map<string, number>();
  const gisting = new Set<string>();

  // Nothing can be running yet: an 'answering' row is left over from a previous process (restart, crash).
  repo.failInterruptedSideQuestions();

  const getSide = (id: string): SideQuestion | null => repo.updateSideQuestion(id, {});

  /** Background gist; never throws. Resolves once stored (or failed). */
  function startGist(sqId: string, resetDelivery: boolean): void {
    const gen = (gens.get(sqId) ?? 0) + 1;
    gens.set(sqId, gen);
    gisting.add(sqId);
    const p = (async () => {
      try {
        const sq = getSide(sqId);
        if (!sq) return;
        let text: string | null = null;
        for await (const e of runner.run({
          prompt: gistPrompt(sq.question, repo.listSideTurns(sqId)), model: 'haiku', tools: 'none',
        })) {
          if (e.type === 'done') text = e.text.trim();
          else if (e.type === 'error') throw new Error(e.message);
        }
        if (!text || gens.get(sqId) !== gen) return;
        const cur = getSide(sqId);
        repo.updateSideQuestion(sqId, {
          gist: text,
          ...(resetDelivery && cur?.delivery === 'gist' ? { delivery: 'question_only' as const } : {}),
        });
        try { onGist?.(sq.lessonId); } catch (err) { console.error('[side] onGist failed', err); }
      } catch (err) {
        console.error('[side] gist failed', err);
      } finally {
        if (gens.get(sqId) === gen) gisting.delete(sqId);
      }
    })();
    pending.add(p);
    void p.finally(() => pending.delete(p));
  }

  /** The page and nearest section heading of a paper passage; null for a message anchor. */
  function whereOf(anchor: Anchor): { page: number; section: string | null } | undefined {
    if (!isPaperAnchor(anchor)) return undefined;
    let section: string | null = null;
    try {
      const pages = paperText(anchor.paperId)?.pages;
      if (pages && anchor.page >= 1 && anchor.page <= pages.length) {
        const hit = findQuote([pages[anchor.page - 1]], anchor.exact);
        section = sectionAt(pages, anchor.page, hit?.start ?? 0);
      }
    } catch (err) {
      console.error('[side] paper text unavailable', err);
    }
    return { page: anchor.page, section };
  }

  return {
    ask(lessonId: string, anchor: Anchor, question: string): { sideQuestion: SideQuestion; events: AsyncIterable<ClaudeEvent> } {
      const lesson = repo.getLesson(lessonId);
      if (!lesson) throw new NotFoundError();
      // A paper or code side question (on the source beside the lesson) belongs to the step the student is on (a side question never moves it).
      const stepId = isPaperAnchor(anchor) || isCodeAnchor(anchor) ? (lesson.outline[lesson.currentStep] ?? lesson.outline.at(-1))?.id ?? null : null;
      const sideQuestion = repo.createSideQuestion(lessonId, anchor, question, stepId);
      const sqId = sideQuestion.id;
      repo.addSideTurn(sqId, 'user', question);
      const transcript = renderTranscript(repo.listMessages(lessonId));
      // Side questions see the lesson's code folders too, and may edit the writable ones (owner decision).
      const folders = repo.usableFolders(lessonId);
      const sq = foldersNote(folders) + unreportedCodeRuns(repo, lessonId).block + sideQuestionPrompt(anchor, question, whereOf(anchor));
      const changed: string[] = [];
      // Side questions see the lesson's files too (but neither carry nor clear the "I added" note).
      const source = collectChanges(collectDenied((async function* () {
        const { system, dirs } = await runSetup(repo, lessonId, folders, deps);
        // Read after runSetup: preparing the files may have dropped the lesson's session.
        const session = repo.getLesson(lessonId)?.claudeSessionId ?? null;
        yield* session
          ? runWithSession(
              runner,
              { prompt: sq, resume: session, fork: true, appendSystemPrompt: system, tools: 'web', ...dirs },
              () => transcript,
            )
          : runner.run({ prompt: transcript + sq, appendSystemPrompt: system, tools: 'web', ...dirs });
      })(), []), changed);
      let ok = false;
      const events = detach(source, (done) => {
        repo.addSideTurn(sqId, 'assistant', done.text, changed);
        repo.updateSideQuestion(sqId, {
          status: 'done',
          ...(done.sessionId ? { claudeSessionId: done.sessionId } : {}),
        });
        ok = true;
        startGist(sqId, false);
        return done;
      }, () => {
        if (!ok) repo.updateSideQuestion(sqId, { status: 'error' });
      });
      return { sideQuestion, events };
    },

    followUp(sideQuestionId: string, text: string): AsyncIterable<ClaudeEvent> {
      const sq = getSide(sideQuestionId);
      if (!sq) throw new NotFoundError('Side question');
      if (following.has(sideQuestionId)) throw new BusyError();
      following.add(sideQuestionId);
      try {
        const lesson = repo.getLesson(sq.lessonId);
        if (!lesson) throw new NotFoundError();
        const prior = repo.listSideTurns(sideQuestionId);
        const folders = repo.usableFolders(sq.lessonId);
        const rebuild = () =>
          renderTranscript(repo.listMessages(sq.lessonId)) + renderSideThread(sq.anchor, prior) + foldersNote(folders) + unreportedCodeRuns(repo, sq.lessonId).block + SIDE_FOLLOWUP_FRAMING;
        repo.addSideTurn(sideQuestionId, 'user', text);
        // The server owns the status: a reload mid-follow-up shows it in flight (and disables a second send).
        repo.updateSideQuestion(sideQuestionId, { status: 'answering' });
        let ok = false;
        const changed: string[] = [];
        const source = collectChanges(collectDenied((async function* () {
          const { system, dirs } = await runSetup(repo, sq.lessonId, folders, deps);
          // Read after runSetup: preparing the files may have dropped this thread's session.
          const session = getSide(sideQuestionId)?.claudeSessionId ?? null;
          yield* session
            ? runWithSession(
                runner,
                { prompt: text, resume: session, appendSystemPrompt: system, tools: 'web', ...dirs },
                rebuild,
              )
            : runner.run({ prompt: rebuild() + text, appendSystemPrompt: system, tools: 'web', ...dirs });
        })(), []), changed);
        return detach(source, (done) => {
          repo.addSideTurn(sideQuestionId, 'assistant', done.text, changed);
          repo.updateSideQuestion(sideQuestionId, {
            status: 'done',
            ...(done.sessionId ? { claudeSessionId: done.sessionId } : {}),
          });
          ok = true;
          startGist(sideQuestionId, true);
          return done;
        }, () => {
          following.delete(sideQuestionId);
          if (!ok) repo.updateSideQuestion(sideQuestionId, { status: 'error' });
        });
      } catch (err) {
        following.delete(sideQuestionId);
        throw err;
      }
    },

    /**
     * Lazily regenerates missing gists: a done side question whose gist failed (or was lost to a restart)
     * gets one in the background, ready for a later turn. Non-blocking; skips gists already running.
     */
    ensureGists(lessonId: string): void {
      for (const q of repo.listSideQuestions(lessonId)) {
        if (q.status === 'done' && !q.gist && !gisting.has(q.id)) startGist(q.id, false);
      }
    },

    setState(sideQuestionId: string, state: PinState): SideQuestion {
      const sq = repo.updateSideQuestion(sideQuestionId, { state });
      if (!sq) throw new NotFoundError('Side question');
      return sq;
    },

    /** Resolves when all background gist work has settled (for tests). */
    async pendingGists(): Promise<void> {
      while (pending.size) await Promise.all([...pending]);
    },
  };
}

export type SideService = ReturnType<typeof createSideService>;
