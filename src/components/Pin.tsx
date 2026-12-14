'use client';

import { memo, useMemo, useState } from 'react';
import { Markdown } from '@/components/Markdown';
import type { SideStream } from '@/components/useLesson';
import { ChangedFiles } from '@/components/FolderList';
import { paperLinkify } from '@/lib/paper/links';
import type { Folder, SideQuestion, SideTurn } from '@/lib/types';

const excerpt = (s: string, n = 48) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

/** A finished side answer: its Python blocks are runnable (kind 'side', keyed by the turn id). `linkify`: a paper lesson's `paper:"…"` references become links. */
const PinAnswer = memo(function PinAnswer({ turn, folders, linkify }: { turn: SideTurn; folders?: Folder[]; linkify?: boolean }) {
  const run = useMemo(() => ({ kind: 'side' as const, messageId: turn.id }), [turn.id]);
  const text = useMemo(() => (linkify ? paperLinkify(turn.content) : turn.content), [linkify, turn.content]);
  return <div className="pin-answer"><Markdown text={text} run={run} /><ChangedFiles files={turn.changedFiles} folders={folders} /></div>;
});

/** One margin note: the question, its thread (streaming), a follow-up input, – and ×. */
export function Pin({
  sq, number, turns, folders, stream, linkify = false, onCollapse, onClose, onFollowUp,
}: {
  sq: SideQuestion;
  number: number;
  turns: SideTurn[];
  folders?: Folder[];
  stream?: SideStream;
  /** In a paper lesson: answers' `paper:"…"` references become links into the paper. */
  linkify?: boolean;
  onCollapse: () => void;
  onClose: () => void;
  onFollowUp: (text: string) => void;
}) {
  const [draft, setDraft] = useState('');
  const answering = sq.status === 'answering' || !!stream;
  // The first user turn is the question itself (shown in the header).
  const thread = turns[0]?.role === 'user' ? turns.slice(1) : turns;
  const failed = sq.status === 'error' && !stream;
  // After a failure, the trailing student turn (the question itself, or a follow-up) never got an answer.
  const hasAnswer = thread.some((t) => t.role === 'assistant');
  const orphanId = failed && turns.at(-1)?.role === 'user' ? turns.at(-1)!.id : null;

  const submit = () => {
    const t = draft.trim();
    if (!t || answering) return;
    setDraft('');
    onFollowUp(t);
  };

  return (
    <div className="pin-card">
      <header className="pin-head">
        <span className="pin-num" aria-label={`Side question ${number}`}>{number}</span>
        <span className="pin-quote" title={sq.anchor.exact}>“{excerpt(sq.anchor.exact)}”</span>
        <span className="pin-actions">
          <button type="button" onClick={onCollapse} title="Collapse to a marker" aria-label="Collapse">–</button>
          <button type="button" onClick={onClose} title="Close (reopen from hidden side questions)" aria-label="Close">×</button>
        </span>
      </header>
      <p className="pin-q">{sq.question}</p>
      <div className="pin-body">
        {thread.map((t) =>
          t.role === 'user'
            ? <p key={t.id} className={`pin-followup${t.id === orphanId ? ' is-failed' : ''}`}>
                {t.content}{t.id === orphanId && <span className="pin-failed-mark" title="No answer"> ⚠</span>}
              </p>
            : <PinAnswer key={t.id} turn={t} folders={folders} linkify={linkify} />,
        )}
        {stream?.userText && <p className="pin-followup">{stream.userText}</p>}
        {stream?.text
          ? <div className="pin-answer is-streaming"><Markdown text={linkify ? paperLinkify(stream.text) : stream.text} /></div>
          : answering && <p className="pin-wait" aria-live="polite"><span /><span /><span /></p>}
        {failed && (
          <p className="pin-error">
            {orphanId && hasAnswer ? 'That follow-up didn’t get an answer.' : 'Something went wrong with this answer.'} Ask again below to retry.
          </p>
        )}
      </div>
      <form className="pin-more" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <input
          value={draft}
          maxLength={20000}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={answering ? 'Answering…' : 'Follow up…'}
          disabled={answering}
          aria-label="Follow-up question"
        />
      </form>
    </div>
  );
}
