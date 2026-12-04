import { describe, expect, it } from 'vitest';
import { localIsoDate, splitOverrides } from './rosterOverrides';

const o = (rosterDate: string | null) => ({ rosterDate });

describe('splitOverrides', () => {
  it('puts today and later in upcoming (soonest first) and earlier dates in past (latest first)', () => {
    const r = splitOverrides([o('2026-12-10'), o('2026-12-01'), o('2026-12-04'), o('2026-11-20T00:00:00')], '2026-12-04');
    expect(r.upcoming.map((x) => x.rosterDate)).toEqual(['2026-12-04', '2026-12-10']);
    expect(r.past.map((x) => x.rosterDate)).toEqual(['2026-12-01', '2026-11-20T00:00:00']);
  });
  it('ignores entries with no date', () => {
    expect(splitOverrides([o(null)], '2026-12-04')).toEqual({ upcoming: [], past: [] });
  });
});

describe('localIsoDate', () => {
  it('formats with zero padding', () => expect(localIsoDate(new Date(2026, 0, 5))).toBe('2026-01-05'));
});
