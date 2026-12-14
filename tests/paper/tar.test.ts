import { describe, it, expect } from 'vitest';
import { readTar } from '@/lib/paper/tar';
import { makeTar } from './makeTar';

describe('readTar', () => {
  it('reads files including ustar prefix', () => {
    const t = makeTar([
      { name: 'a.tex', data: 'hello' },
      { name: 'b.tex', prefix: 'sub/dir', data: 'x'.repeat(700) },
    ]);
    const r = readTar(t);
    expect(r.map((e) => e.name)).toEqual(['a.tex', 'sub/dir/b.tex']);
    expect(r[0].data.toString()).toBe('hello');
    expect(r[1].data.length).toBe(700);
  });
  it('skips pax and longname entries with their data', () => {
    const t = makeTar([
      { name: 'pax', type: 'x', data: '30 mtime=1\n' },
      { name: 'g', type: 'g', data: 'zzz' },
      { name: 'long', type: 'L', data: 'longname.tex\0' },
      { name: 'real.tex', data: 'ok' },
    ]);
    const r = readTar(t);
    expect(r.map((e) => e.name)).toEqual(['real.tex']);
  });
  it('stops at the zero block', () => {
    const t = Buffer.concat([makeTar([{ name: 'a', data: '1' }]), makeTar([{ name: 'b', data: '2' }])]);
    expect(readTar(t).map((e) => e.name)).toEqual(['a']);
  });
  it('never throws on truncation', () => {
    const t = makeTar([{ name: 'a', data: 'x'.repeat(2000) }, { name: 'b', data: 'y' }], { terminate: false });
    expect(() => readTar(t.subarray(0, 700))).not.toThrow();
    expect(() => readTar(t.subarray(0, 100))).not.toThrow();
    expect(readTar(t.subarray(0, 100))).toEqual([]);
    expect(() => readTar(Buffer.from('garbage'))).not.toThrow();
  });
});
