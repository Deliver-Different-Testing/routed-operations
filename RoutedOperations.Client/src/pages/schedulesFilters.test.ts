import { describe, expect, it } from 'vitest';
import { EMPTY_FILTERS, hasActiveFilters, parseFilters, writeFilters } from './schedulesFilters';

describe('schedulesFilters', () => {
  it('round-trips every filter and keeps unrelated params', () => {
    const f = { type: 'shared' as const, q: 'akl', depots: ['North', 'South'], clientIds: [3, 7] };
    const written = writeFilters(new URLSearchParams('tab=bundles&edit=9'), f);
    expect(written.get('tab')).toBe('bundles');
    expect(written.get('edit')).toBe('9');
    expect(parseFilters(written)).toEqual(f);
  });

  it('omits defaults from the URL', () => {
    expect(writeFilters(new URLSearchParams('type=default&q=x'), EMPTY_FILTERS).toString()).toBe('');
  });

  it('falls back safely on bad input', () => {
    const f = parseFilters(new URLSearchParams('type=bogus&clients=1,x,-2,1,0'));
    expect(f.type).toBe('all');
    expect(f.clientIds).toEqual([1]);
  });

  it('detects active filters', () => {
    expect(hasActiveFilters(EMPTY_FILTERS)).toBe(false);
    expect(hasActiveFilters({ ...EMPTY_FILTERS, q: ' a ' })).toBe(true);
    expect(hasActiveFilters({ ...EMPTY_FILTERS, depots: ['x'] })).toBe(true);
  });
});
