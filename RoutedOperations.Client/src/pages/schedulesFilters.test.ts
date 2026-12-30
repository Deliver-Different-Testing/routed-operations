import { describe, expect, it } from 'vitest';
import { EMPTY_FILTERS, hasActiveFilters, parseFilters, patchFilterParams, writeFilters } from './schedulesFilters';

describe('schedulesFilters', () => {
  it('round-trips every filter and keeps unrelated params', () => {
    const f = { ...EMPTY_FILTERS, type: 'shared' as const, q: 'akl', depots: ['North', 'South'], clientIds: [3, 7] };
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
  it('round-trips the list keys added for FE3 and keeps old links working', () => {
    const f = { ...EMPTY_FILTERS, active: 'inactive' as const, speedIds: [4, 1], showAllClients: true, page: 2, view: 'zones' as const, scope: 'client' as const };
    const written = writeFilters(new URLSearchParams('tab=zonegroups&run=5&client=9&linehaul=1'), f);
    expect(written.get('active')).toBe('inactive');
    expect(written.get('speeds')).toBe('4,1');
    expect(written.get('page')).toBe('3');
    expect(written.get('view')).toBe('zones');
    expect(['tab', 'run', 'client', 'linehaul'].map((k) => written.get(k))).toEqual(['zonegroups', '5', '9', '1']);
    expect(parseFilters(written)).toEqual(f);
  });

  it('Active is the default view and stays out of the URL', () => {
    expect(parseFilters(new URLSearchParams('')).active).toBe('active');
    expect(writeFilters(new URLSearchParams('active=all&page=4&view=zones&scope=default&speeds=2'), EMPTY_FILTERS).toString()).toBe('');
  });

  it('ignores bad values for the new keys', () => {
    const f = parseFilters(new URLSearchParams('active=maybe&speeds=a,-1,3&page=0.5&view=x&scope=nope&allclients=yes'));
    expect(f.active).toBe('active');
    expect(f.speedIds).toEqual([3]);
    expect(f.page).toBe(0);
    expect(f.view).toBe('groups');
    expect(f.scope).toBe('any');
    expect(f.showAllClients).toBe(false);
  });

  it('any filter change goes back to page 1, a page change keeps the filters', () => {
    const start = new URLSearchParams('q=pre&page=3');
    expect(patchFilterParams(start, { speedIds: [2] }).get('page')).toBeNull();
    const paged = patchFilterParams(start, { page: 5 });
    expect(paged.get('page')).toBe('6');
    expect(paged.get('q')).toBe('pre');
  });

  it('an Inactive or All view counts as a filter, the default Active view does not', () => {
    expect(hasActiveFilters({ ...EMPTY_FILTERS, active: 'inactive' })).toBe(true);
    expect(hasActiveFilters({ ...EMPTY_FILTERS, page: 3, view: 'zones' })).toBe(false);
  });
});
