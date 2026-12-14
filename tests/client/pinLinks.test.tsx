// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { Pin } from '@/components/Pin';
import { Markdown } from '@/components/Markdown';
import { PaperLinksContext } from '@/components/paper/PaperLinks';
import type { SideQuestion, SideTurn } from '@/lib/types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ANSWER = 'It says [§1](paper:"we replace the softmax").';
const sq = { id: 's1', lessonId: 'L1', anchor: { messageId: 'm1', exact: 'Read', prefix: '', suffix: '' }, question: 'Q?', state: 'open', status: 'done', claudeSessionId: null, gist: null, delivery: 'none', createdAt: 1, stepId: null } as SideQuestion;
const turns: SideTurn[] = [
  { id: 'u', sideQuestionId: 's1', seq: 0, role: 'user', content: 'Q?', changedFiles: null },
  { id: 'a', sideQuestionId: 's1', seq: 1, role: 'assistant', content: ANSWER, changedFiles: null },
];
const links = { resolve: () => ({ page: 1, start: 0, end: 5 }), open: () => {} };
const noop = () => {};

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; });
function mount(node: React.ReactNode): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => { root!.render(node); });
  return host;
}

describe('pin answers in a topic lesson', () => {
  it('render exactly as before (no linkify), even with a paper-links context around', () => {
    const host = mount(
      <PaperLinksContext.Provider value={links}>
        <Pin sq={sq} number={1} turns={turns} onCollapse={noop} onClose={noop} onFollowUp={noop} />
      </PaperLinksContext.Provider>,
    );
    const answer = host.querySelector('.pin-answer')!;
    expect(answer.querySelector('a')).toBeNull();
    // Byte-for-byte what Markdown renders for the raw answer text.
    const ref = document.createElement('div');
    ref.innerHTML = renderToStaticMarkup(<Markdown text={ANSWER} />);
    expect(answer.querySelector('p')!.outerHTML).toBe(ref.innerHTML);
  });

  it('a streaming answer is not linkified either', () => {
    const host = mount(
      <PaperLinksContext.Provider value={links}>
        <Pin sq={{ ...sq, status: 'answering' }} number={1} turns={turns.slice(0, 1)} stream={{ text: ANSWER }} onCollapse={noop} onClose={noop} onFollowUp={noop} />
      </PaperLinksContext.Provider>,
    );
    expect(host.querySelector('.pin-answer a')).toBeNull();
    expect(host.querySelector('.pin-answer')!.textContent).toContain('(paper:"we replace the softmax")');
  });

  it('with linkify (a paper lesson) the same answer renders an a.paper-ref', () => {
    const host = mount(
      <PaperLinksContext.Provider value={links}>
        <Pin sq={sq} number={1} turns={turns} linkify onCollapse={noop} onClose={noop} onFollowUp={noop} />
      </PaperLinksContext.Provider>,
    );
    expect(host.querySelector('.pin-answer a.paper-ref')?.textContent).toBe('§1');
  });
});
