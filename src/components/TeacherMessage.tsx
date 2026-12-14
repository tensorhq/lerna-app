'use client';

import { memo, useMemo } from 'react';
import { Markdown } from '@/components/Markdown';

/**
 * One teacher message. The <article> is the anchor container: anchors are text-quote offsets into
 * `plainText(article)`. Highlights for its anchors are painted by `useAnchors`, which finds the
 * article by `data-message-id`. A streaming message has no id, so it can't be anchored yet.
 */
export const TeacherMessage = memo(function TeacherMessage(
  { id, content, streaming = false }: { id?: string; content: string; streaming?: boolean },
) {
  // Only finished messages (with an id) get runnable code.
  const run = useMemo(() => (id && !streaming ? { kind: 'lesson' as const, messageId: id } : undefined), [id, streaming]);
  return (
    <article
      className={`teacher${streaming ? ' is-streaming' : ''}`}
      data-teacher-message=""
      data-message-id={id}
    >
      <Markdown text={content} run={run} />
      {streaming && <span className="caret" aria-hidden />}
    </article>
  );
});
