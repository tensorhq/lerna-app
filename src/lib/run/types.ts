export type CellRef = { kind: 'lesson' | 'side'; messageId: string; index: number };
export type CellStatus = 'ok' | 'error' | 'interrupted' | 'running' | 'timeout';

export type RunOutput =
  | { type: 'stdout'; text: string }
  | { type: 'stderr'; text: string }
  | { type: 'image'; png: string }
  | { type: 'value'; text: string }
  | { type: 'error'; ename: string; evalue: string; traceback: string }
  | { type: 'truncated' };

export type Install = { pkg: string; version: string | null; at: number; reason: 'import' | 'error' | 'prelude' };

export type CodeCell = {
  lessonId: string;
  kind: CellRef['kind'];
  messageId: string;
  index: number;
  originalHash: string;
  editedCode: string | null;
  lastCode: string | null;
  output: RunOutput[] | null;
  status: CellStatus | null;
  durationMs: number | null;
  installs: Install[] | null;
  ranAt: number | null;
  reported: boolean;
};

export type RunEvent =
  | RunOutput
  | { type: 'queued' }
  | { type: 'retry' }
  /** `afterError`: installing what a failed attempt needed; the block runs again once it is in. */
  | { type: 'preparing'; pkgs: string[]; afterError?: boolean }
  | { type: 'installed'; pkg: string; version: string | null }
  | { type: 'install_failed'; pkg: string; message: string }
  | { type: 'done'; status: CellStatus; durationMs: number; installs: Install[] }
  | { type: 'failed'; message: string; fix?: string };

export type LessonPackage = { pkg: string; version: string | null; auto: boolean; reason: Install['reason'] | null; addedAt: number };

export type EnvInfo = {
  dir: string;
  cwd: string;
  kind: 'managed' | 'folder' | 'project';
  machine: string;
  packages: LessonPackage[];
  preparing: string[];
};

/** A cell as the lesson GET returns it: currentHash is the hash of that block in the current message, or null when it is gone. */
export type CellView = CodeCell & { currentHash: string | null };
