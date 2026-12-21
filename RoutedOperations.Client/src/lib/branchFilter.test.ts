import { describe, expect, it } from 'vitest';
import {
  NO_BRANCH_OPTIONS, branchControlVisible, dropStaleBranchIds, effectiveBranchIds, pruneRegionIdsForBranches, readBranchIds,
  shownBranchIds, type BranchFilterOptions,
} from './branchFilter';
import { filtersForOverviewPick, UNKNOWN_REGION_ID } from './overviewBranchGroups';
import { readStoredFilterIds, shouldClearSavedFilters } from './runFilterHint';

// Why these matter (card kevin-route-runs-region-filter-2026-12-19, M3): a
// branch saved in localStorage or a preset must never narrow a list when the
// operator cannot see a Branch control, or the M1 "runs vanish under a filter
// I cannot see" bug comes straight back. A branch that is retired or leaves
// the user's claim must also stop filtering instead of returning nothing.

const two: BranchFilterOptions = { enabled: true, options: [{ id: 1, label: 'Auckland' }, { id: 2, label: 'Wellington' }] };
const one: BranchFilterOptions = { enabled: true, options: [{ id: 1, label: 'Auckland' }] };
const off: BranchFilterOptions = { enabled: false, options: two.options };

describe('branchControlVisible', () => {
  it('shows the control with the switch on and 2+ branches', () => {
    expect(branchControlVisible(two)).toBe(true);
  });
  it('hides it with the switch off, even with branches', () => {
    expect(branchControlVisible(off)).toBe(false);
    expect(branchControlVisible(NO_BRANCH_OPTIONS)).toBe(false);
  });
  it('hides it with fewer than 2 branches (nothing to choose)', () => {
    expect(branchControlVisible(one)).toBe(false);
    expect(branchControlVisible({ enabled: true, options: [] })).toBe(false);
  });
  it('hides it for a network partner', () => {
    expect(branchControlVisible(two, true)).toBe(false);
  });
});

describe('effectiveBranchIds', () => {
  it('ignores saved ids while the switch is off', () => {
    expect(effectiveBranchIds([2], off)).toEqual([]);
  });
  it('ignores saved ids when only one branch is offered', () => {
    expect(effectiveBranchIds([1], one)).toEqual([]);
  });
  it('ignores saved ids for a network partner', () => {
    expect(effectiveBranchIds([2], two, true)).toEqual([]);
  });
  it('sends the saved ids that are still offered', () => {
    expect(effectiveBranchIds([2, 9], two)).toEqual([2]);
  });
});

describe('dropStaleBranchIds', () => {
  it('drops a saved id that is no longer offered', () => {
    expect(dropStaleBranchIds([1, 9], two)).toEqual([1]);
  });
  it('keeps saved ids untouched while the switch is off (ignored, not erased)', () => {
    expect(dropStaleBranchIds([9], off)).toEqual([9]);
  });
});

describe('readBranchIds', () => {
  it('migrates a missing value (storage v1/v2) to all branches', () => {
    expect(readBranchIds(undefined)).toEqual([]);
  });
  it('keeps positive integer ids only', () => {
    expect(readBranchIds([3, 0, -1, 'x', 2.5, 4])).toEqual([3, 4]);
  });
});

// Fix round (F5, delta D1): ticking every branch still sends those ids. The server normaliser maps
// "every active branch" to no filter only for unrestricted callers (BranchFilterNormaliser.Normalise);
// for a branch-limited user the options ARE their claim, and sending nothing would reach @Branches NULL
// on the Linehaul list / overview, which have no row-level branch guard after the proc.
describe('effectiveBranchIds / shownBranchIds: every option selected', () => {
  it('sends every ticked id when every offered branch is selected (server decides "all")', () => {
    expect(effectiveBranchIds([1, 2], two)).toEqual([1, 2]);
    expect(effectiveBranchIds([2, 1, 9], two)).toEqual([2, 1]);
  });
  it('still shows every branch ticked in the control', () => {
    expect(shownBranchIds([1, 2], two)).toEqual([1, 2]);
    expect(shownBranchIds([1, 9], two)).toEqual([1]);
    expect(shownBranchIds([1], off)).toEqual([]);
  });
});

// Fix round (F4): the Region list narrows to the picked branches, so a picked region that is no
// longer listed would keep filtering the runs from behind the control.
describe('pruneRegionIdsForBranches', () => {
  const regions = [{ id: 5 }, { id: 7 }];
  it('drops a picked region the narrowed list no longer offers', () => {
    expect(pruneRegionIdsForBranches([5, 8], regions, [1])).toEqual([5]);
    expect(pruneRegionIdsForBranches(['7', '8'], regions, [1])).toEqual(['7']);
  });
  it('returns the same array when nothing is dropped (no re-render loop)', () => {
    const picked = [5];
    expect(pruneRegionIdsForBranches(picked, regions, [1])).toBe(picked);
  });
  it('leaves the pick alone with no branch sent (gate off or all branches)', () => {
    const picked = [8];
    expect(pruneRegionIdsForBranches(picked, regions, [])).toBe(picked);
  });
});

// Independent review cases (card kevin-route-runs-region-filter-2026-12-19), folded in.
// Why: the 999 pseudo-region must never reach a stored filter or a runs call, whatever the
// version of the saved JSON or the Overview shape; and with the switch off a stored branch
// must never narrow a request (decision Q1).
describe('999 and gate-off invariants', () => {
  it('a v1 saved filter holding only 999 reads as no region and R5 keeps (nothing to clear)', () => {
    const ids = readStoredFilterIds({ regionIds: [UNKNOWN_REGION_ID] });
    expect(ids.regionIds).toEqual([]);
    expect(shouldClearSavedFilters({
      storedVersion: ids.version, savedRegionIds: ids.regionIds, savedBranchIds: ids.branchIds,
      isDeepLinkDate: false, filtered: { isSuccess: false, data: undefined }, unfiltered: { isSuccess: false, data: undefined },
    })).toBe('keep');
  });

  it('no Overview pick ever produces 999, grouped or not, with or without a branch', () => {
    const base = { regionIds: [7], branchIds: [2] };
    for (const grouped of [true, false]) {
      for (const branchId of [null, 1]) {
        const next = filtersForOverviewPick(base, { kind: 'region', regionId: UNKNOWN_REGION_ID, branchId, grouped });
        expect(next.regionIds).not.toContain(UNKNOWN_REGION_ID);
      }
    }
  });

  it('switch off: a saved branch is never sent, and is not erased', () => {
    const saved = [2];
    expect(effectiveBranchIds(saved, off)).toEqual([]);
    expect(saved).toEqual([2]);
  });

  // Fix round (F10): with the Branch control hidden (restricted user with 1 branch on a 2+ branch
  // tenant) a grouped depot pick no longer stores a branch the operator cannot see or clear.
  it('grouped depot pick stores no branch when the control is hidden', () => {
    const next = filtersForOverviewPick({ regionIds: [], branchIds: [] }, { kind: 'region', regionId: 7, branchId: 3, grouped: true }, false);
    expect(next).toEqual({ regionIds: [7], branchIds: [] });
  });
});
