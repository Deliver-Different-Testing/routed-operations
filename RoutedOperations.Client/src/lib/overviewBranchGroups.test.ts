import { describe, expect, it } from 'vitest';
import {
  UNKNOWN_REGION_ID, filtersForOverviewPick, groupOverviewByBranch, isPickedBranchGroup, isPickedOverviewRow,
  overviewRowsByRegion, sanitiseRegionIds, type OverviewRow,
} from './overviewBranchGroups';

// Why these matter (card kevin-route-runs-region-filter-2026-12-19, M4):
// - the Overview is the branch / region picker, so a pick must set the
//   filters the operator expects, and a tenant without branches must see the
//   old flat box unchanged;
// - the Unknown row (regionId 999, jobs with no depot) is not a region. The
//   2026-12-19 browser test clicked it, saved regionIds [999] and the Run
//   List showed 0 runs. 999 must never reach the Region filter.

const row = (regionId: number, total: number, toDo: number, branchId?: number | null, branchName?: string | null): OverviewRow => ({
  regionId, region: `R${regionId}`, total, sortScan: 1, runScan: 1, pickedUp: 1, toDo,
  percent: 0, class: 'red', pallet: null, active: true, branchId, branchName,
});

describe('groupOverviewByBranch', () => {
  it('returns null for an ungrouped response (switch off / one branch): the flat box renders unchanged', () => {
    expect(groupOverviewByBranch([row(1, 5, 2), row(2, 3, 0)])).toBeNull();
  });

  it('groups depot rows under their branch with summed header totals, No branch last', () => {
    const groups = groupOverviewByBranch([
      row(1, 5, 2, null, 'No branch'),
      row(2, 4, 1, 10, 'Auckland'),
      row(3, 6, 6, 10, 'Auckland'),
      row(2, 2, 0, 20, 'Wellington'),
    ])!;
    expect(groups.map((g) => g.branchName)).toEqual(['Auckland', 'Wellington', 'No branch']);
    expect(groups[0]).toMatchObject({ branchId: 10, total: 10, toDo: 7, sortScan: 2 });
    expect(groups[0].rows.map((r) => r.regionId)).toEqual([2, 3]);
    expect(groups[2]).toMatchObject({ branchId: null, total: 5 });
  });
});

describe('overviewRowsByRegion', () => {
  it('counts a depot split over two branches once, complete only when both parts are', () => {
    const merged = overviewRowsByRegion([row(2, 4, 0, 10, 'Auckland'), row(2, 3, 1, 20, 'Wellington')]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ regionId: 2, total: 7, toDo: 1 });
  });
  it('leaves ungrouped rows as they are', () => {
    const rows = [row(1, 1, 0)];
    expect(overviewRowsByRegion(rows)).toBe(rows);
  });
});

describe('sanitiseRegionIds', () => {
  it('drops the Unknown pseudo-region', () => {
    expect(sanitiseRegionIds([UNKNOWN_REGION_ID])).toEqual([]);
    expect(sanitiseRegionIds([3, UNKNOWN_REGION_ID, 4])).toEqual([3, 4]);
  });
});

describe('filtersForOverviewPick', () => {
  const filters = { regionIds: [5], branchIds: [20], other: 'kept' };

  it('branch header: sets that branch and clears the region', () => {
    expect(filtersForOverviewPick(filters, { kind: 'branch', branchId: 10 }))
      .toEqual({ regionIds: [], branchIds: [10], other: 'kept' });
  });

  it('grouped depot row: sets branch + region', () => {
    expect(filtersForOverviewPick(filters, { kind: 'region', regionId: 3, branchId: 10, grouped: true }))
      .toEqual({ regionIds: [3], branchIds: [10], other: 'kept' });
  });

  it('grouped depot row under No branch: clears the branch', () => {
    expect(filtersForOverviewPick(filters, { kind: 'region', regionId: 3, branchId: null, grouped: true }).branchIds).toEqual([]);
  });

  it('ungrouped depot row: region only, branch untouched', () => {
    expect(filtersForOverviewPick(filters, { kind: 'region', regionId: 3, branchId: null, grouped: false }))
      .toEqual({ regionIds: [3], branchIds: [20], other: 'kept' });
  });

  // Fix round (F10): with the Branch control hidden, a pick never stores a branch the operator
  // cannot see or clear. A header pick still narrows to its depots by clearing the Region only.
  it('Branch control hidden: depot pick sets the region only, header pick stores no branch', () => {
    expect(filtersForOverviewPick(filters, { kind: 'region', regionId: 3, branchId: 10, grouped: true }, false))
      .toEqual({ regionIds: [3], branchIds: [20], other: 'kept' });
    expect(filtersForOverviewPick(filters, { kind: 'branch', branchId: 10 }, false))
      .toEqual({ regionIds: [], branchIds: [20], other: 'kept' });
  });

  it('Unknown row never stores 999: clears the region (and sets the branch when grouped)', () => {
    expect(filtersForOverviewPick(filters, { kind: 'region', regionId: UNKNOWN_REGION_ID, branchId: null, grouped: false }).regionIds).toEqual([]);
    expect(filtersForOverviewPick(filters, { kind: 'region', regionId: UNKNOWN_REGION_ID, branchId: 10, grouped: true }))
      .toEqual({ regionIds: [], branchIds: [10], other: 'kept' });
  });
});

describe('picked highlight', () => {
  it('highlights a branch header only for exactly that branch with no region', () => {
    const g = groupOverviewByBranch([row(2, 1, 0, 10, 'Auckland')])![0];
    expect(isPickedBranchGroup(g, [10], [])).toBe(true);
    expect(isPickedBranchGroup(g, [10], [2])).toBe(false);
    expect(isPickedBranchGroup(g, [10, 20], [])).toBe(false);
  });

  it('highlights a grouped depot row only under the picked branch', () => {
    expect(isPickedOverviewRow(row(2, 1, 0, 10, 'Auckland'), [10], [2], true)).toBe(true);
    expect(isPickedOverviewRow(row(2, 1, 0, 20, 'Wellington'), [10], [2], true)).toBe(false);
    expect(isPickedOverviewRow(row(2, 1, 0, null, 'No branch'), [], [2], true)).toBe(true);
    expect(isPickedOverviewRow(row(2, 1, 0), [10], [2], false)).toBe(true);
  });
});
