import { describe, expect, it } from 'vitest';
import {
  countIdsOutsideFilter, countRunsOutsideFilter, jobFilterHintText, readStoredFilterIds, RV_FILTERS_VERSION, sanitisedStoredFilter,
  runFilterHintCount, runFilterHintText, shouldClearSavedFilters, type RunsQueryState,
} from './runFilterHint';
import type { BulkRun } from '../services/routeViewerService';

// Why these matter: under a Region filter a route run (id = -RouteId) whose
// route has no matching depot drops out of the Run List with no trace
// (card kevin-route-runs-region-filter-2026-12-19). The hint tells the
// operator how many runs the filter hides, and the R5 clean-up drops a saved
// region that hides the whole day. A wrong count or a wrong clear either
// hides work again or throws away a filter the operator chose.

const run = (id: number, courierCode: string | null = null, over: Partial<BulkRun> = {}) =>
  ({ id, courierCode, name: `R${id}`, isMissing: false, ...over }) as BulkRun;
const ok = (data: BulkRun[]): RunsQueryState => ({ isSuccess: true, data });
const loading: RunsQueryState = { isSuccess: false, data: undefined };

describe('countRunsOutsideFilter', () => {
  it('counts route runs (negative ids) the filter hides', () => {
    expect(countRunsOutsideFilter([run(10)], [run(10), run(-5), run(-7)], null)).toBe(2);
  });

  it('counts a split run (several rows, one id) once', () => {
    const unfiltered = [run(-5, 'A'), run(-5, 'B'), run(-5, null), run(10)];
    expect(countRunsOutsideFilter([run(10)], unfiltered, null)).toBe(1);
  });

  it('counts a missing-job run once like any other id', () => {
    expect(countRunsOutsideFilter([], [run(0, null, { isMissing: true }), run(3)], null)).toBe(2);
  });

  it('applies the courier filter to both lists', () => {
    // -5 is on courier B only, so with courier A picked it is not "hidden
    // by the region": the operator would not see it after clearing either.
    const filtered = [run(10, 'A')];
    const unfiltered = [run(10, 'A'), run(-5, 'B'), run(-7, 'A')];
    expect(countRunsOutsideFilter(filtered, unfiltered, 'A')).toBe(1);
    expect(countRunsOutsideFilter(filtered, unfiltered, null)).toBe(2);
  });

  it('is 0 when the filter hides nothing', () => {
    expect(countRunsOutsideFilter([run(1), run(-2)], [run(-2), run(1)], null)).toBe(0);
  });
});

describe('runFilterHintCount', () => {
  const base = { regionIds: [3], courierCode: null };

  it('gives the hidden count once both queries succeed', () => {
    expect(runFilterHintCount({ ...base, filtered: ok([run(1)]), unfiltered: ok([run(1), run(-9)]) })).toBe(1);
  });

  it('gives no hint while either query is loading', () => {
    expect(runFilterHintCount({ ...base, filtered: loading, unfiltered: ok([run(-9)]) })).toBe(0);
    expect(runFilterHintCount({ ...base, filtered: ok([]), unfiltered: loading })).toBe(0);
  });

  it('gives no hint when a query errored (isSuccess false, stale data ignored)', () => {
    const errored: RunsQueryState = { isSuccess: false, data: [run(1), run(-9)] };
    expect(runFilterHintCount({ ...base, filtered: ok([]), unfiltered: errored })).toBe(0);
  });

  it('gives no hint while the courier lookup is pending', () => {
    expect(runFilterHintCount({
      ...base, courierPending: true, filtered: ok([]), unfiltered: ok([run(-9)]),
    })).toBe(0);
  });

  it('gives no hint without a region or branch filter', () => {
    expect(runFilterHintCount({ ...base, regionIds: [], filtered: ok([]), unfiltered: ok([run(-9)]) })).toBe(0);
    expect(runFilterHintCount({ ...base, regionIds: [], branchIds: [], filtered: ok([]), unfiltered: ok([run(-9)]) })).toBe(0);
  });

  it('counts runs hidden by a branch filter alone', () => {
    // The hint query drops region AND branch, so a branch-only filter still gets a hint.
    expect(runFilterHintCount({
      ...base, regionIds: [], branchIds: [4], filtered: ok([run(1)]), unfiltered: ok([run(1), run(-9), run(-8)]),
    })).toBe(2);
  });
});

describe('runFilterHintText', () => {
  it('uses the singular for one run', () => {
    expect(runFilterHintText(1)).toEqual({ before: '1 run on this date is outside your filter.', after: 'to see it.' });
  });
  it('uses the plural otherwise', () => {
    expect(runFilterHintText(4)).toEqual({ before: '4 runs on this date are outside your filter.', after: 'to see them.' });
  });
});

describe('shouldClearSavedFilters', () => {
  const base = {
    storedVersion: undefined as number | undefined,
    savedRegionIds: [3],
    isDeepLinkDate: false,
    filtered: ok([]),
    unfiltered: ok([run(-5)]),
  };

  it('clears a pre-v2 saved region that hides every run on the date', () => {
    expect(shouldClearSavedFilters(base)).toBe('clear');
  });

  it('keeps a saved region that hides only some runs', () => {
    expect(shouldClearSavedFilters({ ...base, filtered: ok([run(10)]), unfiltered: ok([run(10), run(-5)]) })).toBe('keep');
  });

  it('keeps it when the date has no runs at all', () => {
    expect(shouldClearSavedFilters({ ...base, unfiltered: ok([]) })).toBe('keep');
  });

  it('never clears a v3 filter: the operator chose it after the fix', () => {
    expect(RV_FILTERS_VERSION).toBe(3);
    expect(shouldClearSavedFilters({ ...base, storedVersion: 3 })).toBe('skip');
  });

  it('migrates a v2 filter to v3 without clearing it (v2 already passed the R5 check)', () => {
    // TODO(RVR-D6): v2 was only ever written by the unshipped M1 build.
    expect(shouldClearSavedFilters({ ...base, storedVersion: 2 })).toBe('keep');
  });

  it('clears a pre-v2 saved branch + region pair that together hide every run', () => {
    expect(shouldClearSavedFilters({ ...base, savedBranchIds: [7] })).toBe('clear');
  });

  it('clears a pre-v2 saved branch alone when it hides every run', () => {
    expect(shouldClearSavedFilters({ ...base, savedRegionIds: [], savedBranchIds: [7] })).toBe('clear');
  });

  it('never clears on a date other than today (e.g. a ?runDate= deep link)', () => {
    expect(shouldClearSavedFilters({ ...base, isDeepLinkDate: true })).toBe('skip');
  });

  it('waits while either query is loading or errored', () => {
    expect(shouldClearSavedFilters({ ...base, filtered: loading })).toBe('wait');
    expect(shouldClearSavedFilters({ ...base, unfiltered: loading })).toBe('wait');
  });

  it('just writes v3 when neither a region nor a branch was saved', () => {
    expect(shouldClearSavedFilters({ ...base, savedRegionIds: [], savedBranchIds: [] })).toBe('keep');
  });
});

describe('jobFilterHintText (Route Builder job list)', () => {
  it('uses the singular for one job', () => {
    expect(jobFilterHintText(1)).toEqual({ before: '1 job on this date is outside your filter.', after: 'to see it.' });
  });
  it('uses the plural otherwise', () => {
    expect(jobFilterHintText(3)).toEqual({ before: '3 jobs on this date are outside your filter.', after: 'to see them.' });
  });
});

describe('countIdsOutsideFilter', () => {
  it('counts distinct ids missing from the shown list', () => {
    expect(countIdsOutsideFilter([1, 2], [1, 2, 3, 3, 4])).toBe(2);
  });
  it('is 0 when nothing is hidden', () => {
    expect(countIdsOutsideFilter([2, 1], [1, 2])).toBe(0);
  });
});

describe('readStoredFilterIds (storage v1/v2 -> v3)', () => {
  it('migrates a v2 entry with branchIds [] (all branches)', () => {
    expect(readStoredFilterIds({ v: 2, regionIds: [3] })).toEqual({ version: 2, regionIds: [3], branchIds: [] });
  });

  it('reads a v3 entry as saved', () => {
    expect(readStoredFilterIds({ v: 3, regionIds: [3], branchIds: [5, 6] })).toEqual({ version: 3, regionIds: [3], branchIds: [5, 6] });
  });

  it('drops the Unknown pseudo-region 999 from a saved region filter', () => {
    // A saved [999] showed 0 runs (2026-12-19 browser test); it must load as "all regions".
    expect(readStoredFilterIds({ v: 2, regionIds: [999] }).regionIds).toEqual([]);
    expect(readStoredFilterIds({ v: 3, regionIds: [4, 999] }).regionIds).toEqual([4]);
  });

  it('treats junk as empty', () => {
    expect(readStoredFilterIds({ regionIds: 'x', branchIds: [0, -1, 'a', 2.5] })).toEqual({ version: undefined, regionIds: [], branchIds: [] });
  });
});

// Fix round (F9): a saved 999 is dropped on read, and the cleaned filter must be written back, or
// every later read (and any screen that reads the raw JSON) still sees the Unknown region.
describe('sanitisedStoredFilter', () => {
  it('returns the stored JSON without 999, every other field kept', () => {
    expect(sanitisedStoredFilter({ v: 3, regionIds: [4, 999], branchIds: [2], viewMode: 'Combined' }))
      .toEqual({ v: 3, regionIds: [4], branchIds: [2], viewMode: 'Combined' });
  });
  it('returns null when there is nothing to write back', () => {
    expect(sanitisedStoredFilter({ v: 3, regionIds: [4], branchIds: [] })).toBeNull();
    expect(sanitisedStoredFilter({})).toBeNull();
  });
});
