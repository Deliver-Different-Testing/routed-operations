import { describe, expect, it } from 'vitest';
import { nextSort, sortRows } from './listSort';

describe('nextSort', () => {
  it('starts a new column ascending and flips the same column', () => {
    expect(nextSort({ sort: '', dir: 'asc' }, 'name')).toEqual({ sort: 'name', dir: 'asc' });
    expect(nextSort({ sort: 'name', dir: 'asc' }, 'name')).toEqual({ sort: 'name', dir: 'desc' });
    expect(nextSort({ sort: 'name', dir: 'desc' }, 'clients')).toEqual({ sort: 'clients', dir: 'asc' });
  });
});

describe('sortRows', () => {
  const rows = [{ n: 'Run 10', c: 2 }, { n: '', c: null }, { n: 'Run 2', c: 5 }];
  it('compares text naturally and keeps blanks last in both directions', () => {
    expect(sortRows(rows, (r) => r.n, 'asc').map((r) => r.n)).toEqual(['Run 2', 'Run 10', '']);
    expect(sortRows(rows, (r) => r.n, 'desc').map((r) => r.n)).toEqual(['Run 10', 'Run 2', '']);
  });
  it('compares numbers as numbers and does not touch the input', () => {
    expect(sortRows(rows, (r) => r.c, 'desc').map((r) => r.c)).toEqual([5, 2, null]);
    expect(rows[0].n).toBe('Run 10');
  });
});
