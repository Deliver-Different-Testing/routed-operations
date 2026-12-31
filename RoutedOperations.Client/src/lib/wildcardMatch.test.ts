import { describe, expect, it } from 'vitest';
import { anyFieldMatches, hasWildcard, isMatchAll, wildcardMatches } from './wildcardMatch';

// Same cases as tests/RoutedOperations.Tests/Controllers/SchedulesV2ListActiveSpeedWildcardTests.cs,
// so the browser lists and the server Schedules list agree on what `*` finds.
describe('wildcardMatches (port of WildcardMatcher.Matches)', () => {
  it.each([
    ['Pre 8am Medical', 'pre*med', true],
    ['Pre 8am Medical', '*medical', true],
    ['Pre 8am Medical', 'pre*', true],
    ['Pre 8am Medical', 'med*pre', false],
    ['Pre 8am Medical', 'pre**med', true],
    ['Pre 8am Medical', '8am', true],
    ['a.b', 'a*.b', true],
    ['axb', 'a*.b', false],
    ['a(b', 'a*(b', true],
    ['pre premed', 'pre*med', true],
    ['Morning Delivery', 'NING del', true],
    ['Morning Delivery', 'ning  del', false],
  ])('%s ~ %s = %s', (text, needle, expected) => {
    expect(wildcardMatches(text, needle)).toBe(expected);
  });

  it('a missing text never matches', () => {
    expect(wildcardMatches(null, 'pre*med')).toBe(false);
    expect(wildcardMatches(undefined, 'pre')).toBe(false);
  });

  it('stays linear on a long needle', () => {
    const text = 'a'.repeat(20000);
    const needle = `${'a*'.repeat(5000)}b`;
    const t0 = performance.now();
    expect(wildcardMatches(text, needle)).toBe(false);
    expect(performance.now() - t0).toBeLessThan(500);
  });
});

describe('hasWildcard / isMatchAll', () => {
  it('detects the wildcard', () => {
    expect(hasWildcard('pre*')).toBe(true);
    expect(hasWildcard('pre')).toBe(false);
    expect(hasWildcard(null)).toBe(false);
  });
  it('blank or only stars means no search', () => {
    expect(isMatchAll('')).toBe(true);
    expect(isMatchAll('   ')).toBe(true);
    expect(isMatchAll(' ** ')).toBe(true);
    expect(isMatchAll('*a')).toBe(false);
  });
  it('anyFieldMatches passes every row for a match-all needle and checks each field otherwise', () => {
    expect(anyFieldMatches([null], '*')).toBe(true);
    expect(anyFieldMatches(['Depot A', 'Acme'], 'ac*e')).toBe(true);
    expect(anyFieldMatches(['Depot A', null], 'zzz')).toBe(false);
  });
});

describe('anyFieldMatches word rule (same as the Schedules server search)', () => {
  it('needs every word, each in some field, in any order', () => {
    expect(anyFieldMatches(['Regional Link', 'Acme'], 'acme regional')).toBe(true);
    expect(anyFieldMatches(['Regional Link', 'Acme'], 'acme chilled')).toBe(false);
  });
  it('does not split a * query into words', () => {
    expect(anyFieldMatches(['Regional Link'], 'reg* link')).toBe(true);
    expect(anyFieldMatches(['Regional', 'Link'], 'reg* link')).toBe(false);
  });
});
