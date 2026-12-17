import { openDb } from '@/lib/db/db';
import { createRepo } from '@/lib/db/repo';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createCliRunner, type ClaudeRunner } from '@/lib/claude/runner';
import { localTransport, sshTransport } from '@/lib/claude/transport';
import { createLessonService } from '@/lib/lesson/service';
import { createSideService } from '@/lib/side/service';
import { createNotesService } from '@/lib/notes/service';
import { lockRefusal, serverLock } from '@/lib/lock';
import { claudeBin, claudeConfig } from '@/lib/health';
import type { Repo } from '@/lib/db/repo';
import { createEnvManager } from '@/lib/run/env';
import { machineFor } from '@/lib/run/machine';
import { createRunService, runTimeoutMs } from '@/lib/run/service';
import { paperDir, readPaperText } from '@/lib/paper/store';
import { createPaperFetcher } from '@/lib/paper/fetch';
import { createLocalPapers } from '@/lib/paper/local';
import { createRepoService } from '@/lib/repo/service';
import { githubApi } from '@/lib/repo/meta';
import { localHost, sshHost } from '@/lib/repo/host';
import { createSessionPool, type RunnerSession } from '@/lib/run/session';
import { createFilesService } from '@/lib/files/service';
import { localFilesHost, sshFilesHost } from '@/lib/files/host';

function build() {
  // One Lerna server per ~/.lerna (spec decision 7). src/proxy.ts answers 503 before routes get here;
  // this keeps a second server from ever opening the database or resuming notes.
  const lock = serverLock();
  if (!lock.ok) throw new Error(lockRefusal(lock));
  const repo = createRepo(openDb());
  if (!repo.getSetting('install_id')) repo.setSetting('install_id', crypto.randomUUID());
  const runner = activeRunner(repo);
  repo.markInterruptedCells();
  const envs = createEnvManager({ repo, machine: () => machineFor(repo.getSetting) });
  const runs = createRunService({
    repo, env: envs, pool: runPool(), machine: () => machineFor(repo.getSetting), checkUv: (m) => envs.checkUv(m),
    timeoutMs: () => runTimeoutMs(repo.getSetting('run_timeout_min')),
  });
  gp.__lernaRunStart = (lessonId) => runs.startSession(lessonId);
  const notes = createNotesService({ repo, runner });
  const ssh = () => claudeConfig(repo.getSetting).transport === 'ssh';
  // Lesson turns and side questions read the lesson's files and a PDF paper's folder (lazy: files is built below).
  const filesDeps = {
    prepareFiles: (lessonId: string) => files.prepare(lessonId),
    // The paper's PDF is only on this Mac: an SSH run has no copy to read.
    paperDir: (paperId: string) => (ssh() ? null : paperDir(paperId)),
  };
  const side = createSideService({ repo, runner, onGist: (lessonId) => notes.request(lessonId), ...filesDeps });
  const lessons = createLessonService({
    repo,
    runner,
    ...filesDeps,
    takeNoteLine: (lessonId) => files.takeNoteLine(lessonId),
    // A refused path is offered only if it exists where the run was. Over SSH that isn't checked here:
    // Allow runs the usual folder checks on the server.
    pathExists: (p) => ssh() || fs.existsSync(p),
    onTurn: (lessonId) => side.ensureGists(lessonId),
    paperText: readPaperText,
    onTurnDone: (lessonId) => {
      notes.request(lessonId);
      try { runs.preinstall(lessonId); } catch (err) { console.error('[run] preinstall failed', err); }
    },
  });
  notes.resumeRecent();
  const papers = createPaperFetcher({ repo });
  const localPapers = createLocalPapers({ repo });
  const repos = createRepoService({
    db: repo,
    api: githubApi({ ghSetting: repo.getSetting('gh_path') }),
    host: () => {
      const cfg = claudeConfig(repo.getSetting);
      return cfg.transport === 'ssh' ? sshHost(cfg.host, cfg.installId) : localHost();
    },
  });
  const localFiles = localFilesHost();
  const files = createFilesService({
    repo,
    local: localFiles,
    runHost: () => {
      const cfg = claudeConfig(repo.getSetting);
      return cfg.transport === 'ssh' ? sshFilesHost(cfg.host, cfg.installId) : localFiles;
    },
    config: () => claudeConfig(repo.getSetting),
    // Same rule as the folders route: a turn or a side answer running.
    isBusy: (id) => lessons.isBusy(id) || repo.listSideQuestions(id).some((q) => q.status === 'answering'),
  });
  return { repo, runner, lessons, side, notes, envs, runs, papers, localPapers, repos, files };
}

// One session pool per process (it registers onShutdown; HMR must not create more). Its start goes to the
// newest run service, which knows each lesson's resolved environment.
const gp = globalThis as unknown as {
  __lernaRunPool?: ReturnType<typeof createSessionPool>;
  __lernaRunStart?: (lessonId: string) => Promise<RunnerSession>;
};
function runPool() {
  return (gp.__lernaRunPool ??= createSessionPool({
    max: 3,
    idleMs: 10 * 60_000,
    start: (lessonId) => {
      if (!gp.__lernaRunStart) throw new Error('run service not ready');
      return gp.__lernaRunStart(lessonId);
    },
  }));
}

/**
 * The runner the services hold: each run goes to the runner for the current Claude settings, rebuilt when
 * the transport or host changes (Settings), so no restart. Runs already going finish where they started.
 */
function activeRunner(repo: Repo): ClaudeRunner {
  let key = '';
  let current: ClaudeRunner | null = null;
  const resolve = (): ClaudeRunner => {
    const cfg = claudeConfig(repo.getSetting);
    const k = cfg.transport === 'ssh' ? `ssh ${cfg.host} ${cfg.installId}` : 'local';
    if (!current || k !== key) {
      key = k;
      // Local: the absolute path found by locate (Dock-launched apps have no shell PATH); `claude_path` overrides it.
      current = createCliRunner(cfg.transport === 'ssh' ? sshTransport(cfg.host, cfg.installId) : localTransport(() => claudeBin(repo.getSetting('claude_path'))));
    }
    return current;
  };
  return { run: (o, signal) => resolve().run(o, signal) };
}

const g = globalThis as unknown as { __lerna?: ReturnType<typeof build> };

export function getServer() {
  return (g.__lerna ??= build());
}
