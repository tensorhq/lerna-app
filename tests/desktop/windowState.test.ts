import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clampBounds, readSettings, writeSettings, DEFAULT_SIZE, MIN_SIZE } from '../../desktop/windowState';

const primary = { x: 0, y: 25, width: 1440, height: 875 };
const right = { x: 1440, y: 0, width: 1920, height: 1080 };

describe('clampBounds', () => {
  it('keeps saved bounds that are fully on a display', () => {
    const b = { x: 100, y: 100, width: 1000, height: 700 };
    expect(clampBounds(b, [primary, right])).toEqual(b);
    const r = { x: 1600, y: 50, width: 1200, height: 900 };
    expect(clampBounds(r, [primary, right])).toEqual(r);
  });

  it('falls back to the default size, unpositioned, for missing or garbled state', () => {
    for (const bad of [undefined, null, 'x', {}, { x: 1, y: 2, width: 'w', height: 3 }, { x: NaN, y: 0, width: 800, height: 600 }]) {
      expect(clampBounds(bad, [primary])).toEqual(DEFAULT_SIZE);
    }
  });

  it('shrinks the default size to a small display', () => {
    expect(clampBounds(null, [{ x: 0, y: 0, width: 1024, height: 700 }])).toEqual({ width: 1024, height: 700 });
  });

  it('moves a window that hangs off a display back onto the display it overlaps most', () => {
    expect(clampBounds({ x: 1000, y: 500, width: 1000, height: 700 }, [primary])).toEqual({ x: 440, y: 200, width: 1000, height: 700 });
    expect(clampBounds({ x: -300, y: -100, width: 800, height: 600 }, [primary])).toEqual({ x: 0, y: 25, width: 800, height: 600 });
  });

  it('shrinks a window larger than its display', () => {
    expect(clampBounds({ x: 0, y: 0, width: 3000, height: 2000 }, [primary])).toEqual({ x: 0, y: 25, width: 1440, height: 875 });
  });

  it('centers a window from a disconnected display on the primary one', () => {
    expect(clampBounds({ x: 5000, y: 100, width: 1000, height: 700 }, [primary])).toEqual({ x: 220, y: 113, width: 1000, height: 700 });
  });

  it('enforces a minimum size', () => {
    expect(clampBounds({ x: 10, y: 30, width: 50, height: 40 }, [primary])).toEqual({ x: 10, y: 30, ...MIN_SIZE });
  });

  it('rounds fractional values', () => {
    expect(clampBounds({ x: 10.4, y: 30.6, width: 800.5, height: 600.2 }, [primary])).toEqual({ x: 10, y: 31, width: 801, height: 600 });
  });
});

describe('settings.json', () => {
  const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lerna-settings-'));

  it('reads {} when the file is missing or not an object', () => {
    const d = dir();
    expect(readSettings(path.join(d, 'settings.json'))).toEqual({});
    fs.writeFileSync(path.join(d, 'settings.json'), '[1,2]');
    expect(readSettings(path.join(d, 'settings.json'))).toEqual({});
    fs.writeFileSync(path.join(d, 'settings.json'), '{oops');
    expect(readSettings(path.join(d, 'settings.json'))).toEqual({});
  });

  it('writes and merges keys, creating the folder', () => {
    const f = path.join(dir(), 'nested', 'settings.json');
    writeSettings(f, { windowBounds: { x: 1, y: 2, width: 800, height: 600 } });
    writeSettings(f, { other: true });
    expect(readSettings(f)).toEqual({ windowBounds: { x: 1, y: 2, width: 800, height: 600 }, other: true });
  });
});
