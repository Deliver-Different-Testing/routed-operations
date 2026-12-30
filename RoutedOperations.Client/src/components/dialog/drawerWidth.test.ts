import { describe, expect, it } from 'vitest';
import {
  DRAWER_EDGE_GAP,
  DRAWER_MIN_WIDTH,
  clampDrawerWidth,
  clearStoredDrawerWidth,
  defaultDrawerWidth,
  drawerStorageKey,
  keyDrawerWidth,
  readStoredDrawerWidth,
  resolveDrawerWidth,
  writeStoredDrawerWidth,
} from './drawerWidth';

// The operator's chosen width must survive, but never so wide that the drag
// handle ends up off screen (they could not get the panel back), and a bad
// or unreadable stored value must never break opening the panel.

function memoryStorage(seed: Record<string, string> = {}) {
  const data = new Map(Object.entries(seed));
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, v); },
    removeItem: (k: string) => { data.delete(k); },
    data,
  };
}

const throwing = {
  getItem: () => { throw new Error('denied'); },
  setItem: () => { throw new Error('quota'); },
  removeItem: () => { throw new Error('denied'); },
};

describe('drawer width', () => {
  it('defaults to two thirds of the window when nothing is stored', () => {
    expect(defaultDrawerWidth(1500)).toBe(1000);
    expect(resolveDrawerWidth(null, 1500)).toBe(1000);
  });

  it('two thirds is a default, not a limit: a wider stored width is kept', () => {
    expect(resolveDrawerWidth(1300, 1500)).toBe(1300);
  });

  it('keeps the handle reachable: never wider than the window less the gap', () => {
    expect(resolveDrawerWidth(5000, 1500)).toBe(1500 - DRAWER_EDGE_GAP);
  });

  it('re-clamps a saved width after the window shrinks', () => {
    // Saved at 1400 on a big screen, reopened in a 1000px window.
    expect(resolveDrawerWidth(1400, 1000)).toBe(1000 - DRAWER_EDGE_GAP);
  });

  it('never narrower than the minimum while the window allows it', () => {
    expect(clampDrawerWidth(100, 1500)).toBe(DRAWER_MIN_WIDTH);
  });

  it('when the window is narrower than min + gap the gap wins', () => {
    expect(clampDrawerWidth(DRAWER_MIN_WIDTH, 800)).toBe(DRAWER_MIN_WIDTH);
    expect(clampDrawerWidth(DRAWER_MIN_WIDTH, 570)).toBe(570 - DRAWER_EDGE_GAP);
  });

  it('is full width on a phone-size window', () => {
    expect(resolveDrawerWidth(900, 390)).toBe(390);
    expect(resolveDrawerWidth(null, 768)).toBe(768);
  });

  it('ignores bad stored values and falls back to the default', () => {
    for (const bad of ['', 'abc', '-50', '0', 'NaN', 'Infinity']) {
      const s = memoryStorage({ [drawerStorageKey('copy')]: bad });
      expect(readStoredDrawerWidth('copy', s)).toBeNull();
      expect(resolveDrawerWidth(readStoredDrawerWidth('copy', s), 1500)).toBe(1000);
    }
  });

  it('storage that throws gives the default and does not throw', () => {
    expect(readStoredDrawerWidth('copy', throwing)).toBeNull();
    expect(() => writeStoredDrawerWidth('copy', 900, throwing)).not.toThrow();
    expect(() => clearStoredDrawerWidth('copy', throwing)).not.toThrow();
    expect(readStoredDrawerWidth('copy', null)).toBeNull();
  });

  it('keeps one width per panel key, and reset forgets only that panel', () => {
    const s = memoryStorage();
    writeStoredDrawerWidth('copy', 900.4, s);
    writeStoredDrawerWidth('attach', 700, s);
    expect(readStoredDrawerWidth('copy', s)).toBe(900);
    expect(readStoredDrawerWidth('attach', s)).toBe(700);
    clearStoredDrawerWidth('copy', s);
    expect(readStoredDrawerWidth('copy', s)).toBeNull();
    expect(resolveDrawerWidth(readStoredDrawerWidth('copy', s), 1500)).toBe(1000);
    expect(readStoredDrawerWidth('attach', s)).toBe(700);
  });

  it('arrow keys move the left-edge handle: Left widens, Right narrows, within limits', () => {
    expect(keyDrawerWidth('ArrowLeft', 1000, 1500, false)).toBe(1016);
    expect(keyDrawerWidth('ArrowRight', 1000, 1500, true)).toBe(936);
    expect(keyDrawerWidth('ArrowRight', DRAWER_MIN_WIDTH, 1500, false)).toBe(DRAWER_MIN_WIDTH);
    expect(keyDrawerWidth('ArrowLeft', 1488, 1500, false)).toBe(1488);
    expect(keyDrawerWidth('End', 1000, 1500, false)).toBe(1488);
    expect(keyDrawerWidth('Home', 1000, 1500, false)).toBe(DRAWER_MIN_WIDTH);
    expect(keyDrawerWidth('a', 1000, 1500, false)).toBeNull();
  });
});
