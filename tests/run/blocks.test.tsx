// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown } from '@/components/Markdown';
import { messageBlocks, pythonBlocks, remarkRunIndex } from '@/lib/run/blocks';
import { blockHash } from '@/lib/run/hash';
import { normalizeMath } from '@/lib/client/text';

const md = 'Inline `x = 1` here.\n\n```js\nvar a;\n```\n\n```python\nprint(1)\n```\n\n```\nbare\n```\n\n```py\nprint(2)\n```\n';

describe('blocks', () => {
  it('pythonBlocks counts only python/py/python3 fences', () => {
    expect(pythonBlocks(md)).toEqual([{ index: 0, code: 'print(1)' }, { index: 1, code: 'print(2)' }]);
  });

  it('remarkRunIndex agrees with pythonBlocks', () => {
    const html = renderToStaticMarkup(<Markdown text={md} remarkPlugins={[remarkRunIndex]} />);
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const idx = [...doc.querySelectorAll('code[data-run-index]')].map(e => e.getAttribute('data-run-index'));
    expect(idx).toEqual(['0', '1']);
    expect(doc.querySelectorAll('[data-run-index]').length).toBe(2);
  });

  it('pythonBlocks is unchanged by normalizeMath', () => {
    const t = 'Euler $e^{i\\pi}$ and \\(a+b\\) and\n\n```python\nx = "$1"\n```\n\ntext \\[y\\]\n\n```py\nprint(3)\n```\n';
    expect(pythonBlocks(normalizeMath(t))).toEqual(pythonBlocks(t));
  });

  it('messageBlocks returns ~~~ fenced code exactly as written', () => {
    const code = 'import re\np = re.compile(r"\\(\\d+\\)")\nprint(p.findall("(1) \\\\[2\\\\]"))';
    const t = `Math \\(a\\) here.\n\n~~~python\n${code}\n~~~\n\n~~~~py\n~~~\nx = r"\\)"\n~~~~\n`;
    expect(messageBlocks(t)).toEqual([{ index: 0, code }, { index: 1, code: '~~~\nx = r"\\)"' }]);
    expect(messageBlocks(t)).toEqual(pythonBlocks(t));
  });

  it('blockHash is 16 hex and stable', () => {
    const h = blockHash('print(1)');
    expect(h).toMatch(/^[0-9a-f]{16}$/);
    expect(blockHash('print(1)')).toBe(h);
    expect(blockHash('print(2)')).not.toBe(h);
  });

  it('matches langs case-insensitively and finds nested fences, in agreement with remarkRunIndex', () => {
    const t = '- item\n\n  ```python\n  a = 1\n  ```\n\n> quote\n>\n> ```Python\n> b = 2\n> ```\n\n```PY\nc = 3\n```\n\n```python title=x\nd = 4\n```\n';
    const blocks = pythonBlocks(t);
    expect(blocks.map(b => b.code)).toEqual(['a = 1', 'b = 2', 'c = 3', 'd = 4']);
    expect(blocks.map(b => b.index)).toEqual([0, 1, 2, 3]);
    const html = renderToStaticMarkup(<Markdown text={t} remarkPlugins={[remarkRunIndex]} />);
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const rendered = [...doc.querySelectorAll('code[data-run-index]')].map(e => [e.getAttribute('data-run-index'), e.textContent!.trim()]);
    expect(rendered).toEqual([['0', 'a = 1'], ['1', 'b = 2'], ['2', 'c = 3'], ['3', 'd = 4']]);
  });
});
