import { describe, it, expect } from 'vitest';
import { openDb } from '@/lib/db/db';
import { createRepo } from '@/lib/db/repo';

describe('lesson views', () => {
  it('putView then getView round-trips and upserts', () => {
    const repo = createRepo(openDb(':memory:'));
    const l = repo.createLesson('T');
    expect(repo.getView(l.id)).toBeNull();
    repo.putView(l.id, { messageId: 'm1', offset: 0.25, mode: 'lesson', seenMessageId: null });
    expect(repo.getView(l.id)).toMatchObject({ messageId: 'm1', offset: 0.25, mode: 'lesson', seenMessageId: null });
    repo.putView(l.id, { messageId: null, offset: 0, mode: 'notes', seenMessageId: 'm2' });
    const v = repo.getView(l.id)!;
    expect(v).toMatchObject({ messageId: null, offset: 0, mode: 'notes', seenMessageId: 'm2' });
    expect(typeof v.updatedAt).toBe('number');
  });

  it('views cascade with their lesson', () => {
    const db = openDb(':memory:');
    const repo = createRepo(db);
    const l = repo.createLesson('T');
    repo.putView(l.id, { messageId: 'm1', offset: 0.5, mode: 'lesson', seenMessageId: null });
    db.prepare('DELETE FROM lessons WHERE id = ?').run(l.id);
    expect(db.prepare('SELECT COUNT(*) AS n FROM lesson_views').get()).toEqual({ n: 0 });
  });
});
