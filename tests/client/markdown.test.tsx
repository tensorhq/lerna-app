import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown } from '@/components/Markdown';

describe('Markdown', () => {
  it('renders GFM tables', () => {
    const html = renderToStaticMarkup(
      <Markdown text={'| | NumPy | PyTorch |\n|---|---|---|\n| **Gradients** | None | `.backward()` |'} />,
    );
    expect(html).toContain('<table>');
    expect(html).toContain('<th>NumPy</th>');
    expect(html).toContain('<td><strong>Gradients</strong></td>');
    expect(html).not.toContain('|---|');
  });

  it('still renders inline math', () => {
    expect(renderToStaticMarkup(<Markdown text={'$x^2$'} />)).toContain('katex');
  });
});
