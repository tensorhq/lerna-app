import { describe, it, expect } from 'vitest';
import { findLinkInArgv, lessonPath, parseLessonLink } from '../../desktop/links';

describe('parseLessonLink', () => {
  it('reads the lesson id and step', () => {
    expect(parseLessonLink('lerna://lesson/eee453c2-9a2d-49ff-aeb5-23d9f3614dd9?step=GVfNdqt1AX'))
      .toEqual({ id: 'eee453c2-9a2d-49ff-aeb5-23d9f3614dd9', step: 'GVfNdqt1AX' });
  });

  it('the step is optional', () => {
    expect(parseLessonLink('lerna://lesson/abc')).toEqual({ id: 'abc', step: null });
    expect(parseLessonLink('lerna://lesson/abc/')).toEqual({ id: 'abc', step: null });
    expect(parseLessonLink('lerna://lesson/abc?step=')).toEqual({ id: 'abc', step: null });
  });

  it('accepts percent-encoded ids that decode to safe characters', () => {
    expect(parseLessonLink('lerna://lesson/a%2Db?step=s%5F1')).toEqual({ id: 'a-b', step: 's_1' });
  });

  it('rejects other schemes and other link kinds', () => {
    expect(parseLessonLink('http://lesson/abc')).toBeNull();
    expect(parseLessonLink('lerna://book/abc')).toBeNull();
    expect(parseLessonLink('lerna:lesson/abc')).toBeNull();
    expect(parseLessonLink('')).toBeNull();
  });

  it('rejects ids and steps that could change the path or query', () => {
    for (const bad of [
      'lerna://lesson/../api/health',
      'lerna://lesson/..',
      'lerna://lesson/a/b',
      'lerna://lesson/a%2Fb',
      'lerna://lesson/a%3Fx=1',
      'lerna://lesson/a%23frag',
      'lerna://lesson/%E0%A4%A',
      'lerna://lesson/abc?step=a/b',
      'lerna://lesson/abc?step=a%26b%3D1',
      'lerna://lesson/abc?step=a b',
      `lerna://lesson/${'a'.repeat(200)}`,
    ]) expect(parseLessonLink(bad), bad).toBeNull();
  });

  it('ignores a fragment and unknown query parameters', () => {
    expect(parseLessonLink('lerna://lesson/abc?x=1&step=s1#top')).toEqual({ id: 'abc', step: 's1' });
  });
});

describe('lessonPath', () => {
  it('builds the app path', () => {
    expect(lessonPath({ id: 'abc', step: 's1' })).toBe('/lessons/abc?step=s1');
    expect(lessonPath({ id: 'abc', step: null })).toBe('/lessons/abc');
  });
});

describe('findLinkInArgv', () => {
  it('finds the first lerna:// argument', () => {
    expect(findLinkInArgv(['/Applications/Lerna.app/Contents/MacOS/Lerna', '--flag', 'lerna://lesson/abc?step=s'])).toBe('lerna://lesson/abc?step=s');
    expect(findLinkInArgv(['electron', 'main.mjs'])).toBeNull();
  });
});
