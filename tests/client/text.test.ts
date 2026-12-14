import { describe, it, expect } from 'vitest';
import { cleanStreamingText, normalizeMath, trimSpan } from '@/lib/client/text';

describe('cleanStreamingText', () => {
  it('hides a complete outline block', () => {
    expect(cleanStreamingText('Hi!\n```outline\n["a","b"]\n```\nMore')).toBe('Hi!\n\nMore');
  });
  it('hides an outline block still being written', () => {
    expect(cleanStreamingText('Hi!\n```outline\n["a","b')).toBe('Hi!\n');
  });
  it('hides a partial outline fence at the end', () => {
    expect(cleanStreamingText('Hi!\n``')).toBe('Hi!\n');
    expect(cleanStreamingText('Hi!\n```outl')).toBe('Hi!\n');
  });
  it('keeps other code fences', () => {
    expect(cleanStreamingText('x\n```python\nprint(1)\n```')).toBe('x\n```python\nprint(1)\n```');
  });
  it('hides complete and partial step-done markers', () => {
    expect(cleanStreamingText('Done. <step-done n="2"/> Next')).toBe('Done.  Next');
    expect(cleanStreamingText('Done. <step-do')).toBe('Done. ');
    expect(cleanStreamingText('Done. <step-done n="2"')).toBe('Done. ');
    expect(cleanStreamingText('Done. <step-done n="2"/')).toBe('Done. ');
  });
  it('leaves ordinary angle brackets mid-text alone', () => {
    expect(cleanStreamingText('a < b and <i>x</i> ok')).toBe('a < b and <i>x</i> ok');
  });
});

describe('normalizeMath', () => {
  it('converts \\( \\) and \\[ \\]', () => {
    expect(normalizeMath('so \\(x^2\\) and \\[ y = 1 \\] end')).toBe('so $x^2$ and \n$$\ny = 1\n$$\n end');
  });
  it('leaves code alone', () => {
    expect(normalizeMath('`\\(a\\)` and\n```\n\\[b\\]\n```')).toBe('`\\(a\\)` and\n```\n\\[b\\]\n```');
  });
  it('never alters ~~~ fences, longer fences, indented or quoted fences, or an unclosed fence', () => {
    const cases = [
      '~~~python\nimport re\np = re.compile(r"\\(")\nq = r"\\)" + r"\\[x\\]"\n~~~',
      '~~~~python\n~~~\n\\(a\\)\n~~~~',
      '````python\n```\n\\(a\\)\n````',
      '- item\n\n    ~~~py\n    s = "\\(b\\)"\n    ~~~',
      '> ~~~python\n> s = "\\(c\\)"\n> ~~~',
      '~~~python\ns = "\\(open\\)"',
    ];
    for (const c of cases) expect(normalizeMath(c)).toBe(c);
  });
  it('still converts math around a ~~~ fence', () => {
    expect(normalizeMath('so \\(x\\)\n\n~~~python\nr"\\(y\\)"\n~~~\n\nand \\[z\\] end'))
      .toBe('so $x$\n\n~~~python\nr"\\(y\\)"\n~~~\n\nand \n$$\nz\n$$\n end');
  });
});

describe('trimSpan', () => {
  it('trims whitespace and rejects empty', () => {
    expect(trimSpan('  ab  ', 0, 6)).toEqual({ start: 2, end: 4 });
    expect(trimSpan('   ', 0, 3)).toBeNull();
  });
});
