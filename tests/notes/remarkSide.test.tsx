import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown } from '@/components/Markdown';
import { remarkSide } from '@/lib/notes/remarkSide';

const render = (text: string, numbers: Record<string, number> = {}) =>
  renderToStaticMarkup(<Markdown text={text} remarkPlugins={[[remarkSide, { numbers }]]} />);

describe('remarkSide', () => {
  it('turns {{side:ID}} into a numbered side-ref and keeps the surrounding text', () => {
    const html = render('Gradients flow **back**.{{side:x}} Then more.', { x: 3 });
    expect(html).toContain('<sup class="side-ref" data-side="x">3</sup>');
    expect(html).toContain('Gradients flow <strong>back</strong>.');
    expect(html).toContain(' Then more.');
    expect(html).not.toContain('{{side');
  });

  it('handles several tokens, inside emphasis and list items, and unknown numbers', () => {
    const html = render('- a{{side:p}} b{{side:q}}\n- *c{{side:r}}*', { p: 1, q: 2 });
    expect(html).toContain('a<sup class="side-ref" data-side="p">1</sup> b<sup class="side-ref" data-side="q">2</sup>');
    expect(html).toContain('<em>c<sup class="side-ref" data-side="r">');
  });

  it('leaves code and math alone, and plain Markdown still works without the plugin', () => {
    const html = render('`{{side:x}}` and $x^2$', { x: 1 });
    expect(html).toContain('<code>{{side:x}}</code>');
    expect(html).toContain('katex');
    expect(renderToStaticMarkup(<Markdown text={'plain {{side:x}}'} />)).toContain('plain {{side:x}}');
  });
});
