import { describe, expect, it } from 'vitest';
import classes from '../pages/route-viewer/RunViewer.module.css';
import { runJobRowClass } from '../pages/route-viewer/runJobRowClass';
import { cx } from './cx';

// Independent review of #1192. Not written by the builder.
describe('cx (review)', () => {
  it('skips every falsy entry the signature allows and never leaves double or edge spaces', () => {
    expect(cx('a', false, undefined, null, '', 'b')).toBe('a b');
    expect(cx(false, 'a', null)).toBe('a');
    expect(cx()).toBe('');
    expect(cx(undefined, '')).toBe('');
  });
});

describe('runJobRowClass red proof (review)', () => {
  // Verbatim copy of the pre-fix expression from RunViewer.tsx (HEAD f213dad).
  const oldExpr = (isRouteMaster: boolean, active: boolean, multiSel: boolean) =>
    `${classes.c10} ${isRouteMaster ? classes.c7 : ''}${
      active
        ? classes.c8
        : multiSel
          ? classes.c8
          : classes.c9
    }`;
  const tokens = (s: string) => s.split(' ').filter(Boolean);

  it('the old expression glues c7 to the next class, so the builder test assertion would fail on it', () => {
    expect(tokens(oldExpr(true, false, false))).not.toEqual([classes.c10, classes.c7, classes.c9]);
    expect(tokens(oldExpr(true, false, false))).not.toContain(classes.c7);
  });

  it('the fix matches the old expression token-for-token on every non-master combination', () => {
    for (const active of [false, true]) {
      for (const multiSel of [false, true]) {
        expect(tokens(runJobRowClass(false, active, multiSel))).toEqual(tokens(oldExpr(false, active, multiSel)));
      }
    }
  });

  it('a master always carries c7 plus exactly one of c8 / c9', () => {
    for (const active of [false, true]) {
      for (const multiSel of [false, true]) {
        const t = tokens(runJobRowClass(true, active, multiSel));
        expect(t).toEqual([classes.c10, classes.c7, active || multiSel ? classes.c8 : classes.c9]);
      }
    }
  });
});
