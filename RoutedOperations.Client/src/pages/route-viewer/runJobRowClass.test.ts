import { describe, expect, it } from 'vitest';
import classes from './RunViewer.module.css';
import { runJobRowClass } from './runJobRowClass';

// #1192: a route master row must carry the master class (c7, gray + italic)
// as its OWN token next to the hover (c9) or selected (c8) class. The old
// template literal glued them into one token ("c7c9"), so the browser matched
// neither rule and the master looked like any other stop.
const tokens = (s: string) => s.split(' ').filter(Boolean);

describe('runJobRowClass', () => {
  it('keeps the CSS module class names distinct', () => {
    // Guard: if the module resolved every class to '' or one shared value,
    // the token checks below would prove nothing.
    expect(new Set([classes.c7, classes.c8, classes.c9, classes.c10]).size).toBe(4);
    expect(classes.c7).toBeTruthy();
  });

  it('a master row that is not selected is gray + italic with the hover class', () => {
    const t = tokens(runJobRowClass(true, false, false));
    expect(t).toEqual([classes.c10, classes.c7, classes.c9]);
  });

  it('a master row that is active keeps gray + italic and gets the selected highlight', () => {
    const t = tokens(runJobRowClass(true, true, false));
    expect(t).toEqual([classes.c10, classes.c7, classes.c8]);
  });

  it('a master row in a multi-selection keeps gray + italic and gets the selected highlight', () => {
    const t = tokens(runJobRowClass(true, false, true));
    expect(t).toEqual([classes.c10, classes.c7, classes.c8]);
  });

  it('a normal stop is never gray + italic', () => {
    expect(tokens(runJobRowClass(false, false, false))).toEqual([classes.c10, classes.c9]);
    expect(tokens(runJobRowClass(undefined, true, false))).toEqual([classes.c10, classes.c8]);
  });
});
