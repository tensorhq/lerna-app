import { describe, it, expect } from 'vitest';
import { packageFor, validPackageName, PRELUDE } from '@/lib/run/packages';

describe('packages', () => {
  it('packageFor maps the table and passes plain names', () => {
    expect(packageFor('sklearn')).toBe('scikit-learn');
    expect(packageFor('requests')).toBe('requests');
    expect(packageFor('google')).toBe('protobuf');
    expect(packageFor('-rf')).toBeNull();
    expect(packageFor('a b')).toBeNull();
    expect(packageFor('constructor')).toBe('constructor');
  });

  it('validPackageName follows PEP 508', () => {
    for (const ok of ['torch', 'scikit-learn', 'a.b', 'a']) expect(validPackageName(ok)).toBe(true);
    for (const bad of ['x_', '-x', '']) expect(validPackageName(bad)).toBe(false);
  });

  it('has four prelude lines', () => {
    expect(PRELUDE.map(p => p.alias)).toEqual(['torch', 'nn', 'F', 'np']);
  });
});
