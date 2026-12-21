import type { BulkRun } from '../services/routeViewerService';
import { readBranchIds } from './branchFilter';
import { sanitiseRegionIds } from './overviewBranchGroups';

// Route Viewer "runs outside your filter" hint (card
// kevin-route-runs-region-filter-2026-12-19, spec rev 2 R4) and the one-off
// saved-filter clean-up (R5). Pure logic only; RunViewer.tsx owns the two
// run queries and the localStorage key.
//
// M3 (Branch filter): the hint and the clean-up cover Branch and Region
// together. Stored JSON v3 adds `branchIds: number[]` ([] = all branches).

/** Version written inside the stored `rv-filters:<tenant>:<email>` JSON. */
export const RV_FILTERS_VERSION = 3;

/** The filter ids read from a stored JSON, whatever its version. */
export interface StoredFilterIds {
  version: number | undefined;
  regionIds: number[];
  branchIds: number[];
}

/**
 * Reads the stored JSON. v1 / v2 have no branchIds, so they migrate with
 * branchIds [] (all branches). The Unknown pseudo-region 999 is dropped, so an
 * operator stuck on it from the old Overview click gets their runs back.
 */
export function readStoredFilterIds(stored: { v?: unknown; regionIds?: unknown; branchIds?: unknown }): StoredFilterIds {
  const regionIds = Array.isArray(stored.regionIds)
    ? sanitiseRegionIds(stored.regionIds.filter((v): v is number => typeof v === 'number'))
    : [];
  return {
    version: typeof stored.v === 'number' ? stored.v : undefined,
    regionIds,
    branchIds: readBranchIds(stored.branchIds),
  };
}

/**
 * The stored JSON to write back after a read dropped something from regionIds (999 or junk), or
 * null when the stored regionIds were already clean. Every other field is kept as stored.
 */
export function sanitisedStoredFilter<T extends { regionIds?: unknown }>(stored: T): T | null {
  if (!Array.isArray(stored.regionIds)) return null;
  const clean = readStoredFilterIds(stored).regionIds;
  return clean.length === stored.regionIds.length ? null : { ...stored, regionIds: clean };
}

/** The bits of a TanStack query result this module reads. */
export interface RunsQueryState {
  isSuccess: boolean;
  data: BulkRun[] | undefined;
}

/** Same client-side courier filter RunViewer applies to the Run List. */
export function filterRunsByCourierCode(runs: BulkRun[], courierCode: string | null): BulkRun[] {
  if (!courierCode) return runs;
  return runs.filter((r) => r.courierCode === courierCode);
}

/**
 * Number of runs on the date that the region filter hides: distinct run ids
 * in the unfiltered list that are not in the filtered list. Real runs, route
 * runs (id = -RouteId), missing-job runs and split rows (several rows, one
 * id) each count once per id. Both lists get the same courier filter.
 */
export function countRunsOutsideFilter(
  filtered: BulkRun[],
  unfiltered: BulkRun[],
  courierCode: string | null,
): number {
  const shown = new Set(filterRunsByCourierCode(filtered, courierCode).map((r) => r.id));
  const all = new Set(filterRunsByCourierCode(unfiltered, courierCode).map((r) => r.id));
  let n = 0;
  all.forEach((id) => { if (!shown.has(id)) n += 1; });
  return n;
}

/**
 * N for the hint, or 0 for "show no hint". No hint without a region or branch
 * filter, while either query (or the courier lookup) is still loading, or when
 * either query failed. `unfiltered` is the list without region AND branch.
 */
export function runFilterHintCount(args: {
  regionIds: number[];
  branchIds?: number[];
  filtered: RunsQueryState;
  unfiltered: RunsQueryState;
  courierCode: string | null;
  courierPending?: boolean;
}): number {
  const { regionIds, branchIds = [], filtered, unfiltered, courierCode, courierPending } = args;
  if ((regionIds.length === 0 && branchIds.length === 0) || courierPending) return 0;
  if (!filtered.isSuccess || !unfiltered.isSuccess) return 0;
  return countRunsOutsideFilter(filtered.data ?? [], unfiltered.data ?? [], courierCode);
}

/** Hint sentence, singular / plural. "Clear filters" is the button after it. */
export function runFilterHintText(n: number): { before: string; after: string } {
  return n === 1
    ? { before: '1 run on this date is outside your filter.', after: 'to see it.' }
    : { before: `${n} runs on this date are outside your filter.`, after: 'to see them.' };
}

/** Route Builder job list hint (spec R4 "same for the Route Builder job list"). */
export function jobFilterHintText(n: number): { before: string; after: string } {
  return n === 1
    ? { before: '1 job on this date is outside your filter.', after: 'to see it.' }
    : { before: `${n} jobs on this date are outside your filter.`, after: 'to see them.' };
}

/** Distinct ids in `all` that are not in `shown` (Route Builder: bulkJobIds). */
export function countIdsOutsideFilter(shown: number[], all: number[]): number {
  const seen = new Set(shown);
  return new Set(all.filter((id) => !seen.has(id))).size;
}

/**
 * R5: what to do with a saved filter written before v3, on the first load.
 *   'skip'  nothing to decide now: already v3, or the page is on a date
 *           other than today (e.g. a `?runDate=` deep link); the check only
 *           runs on today's date, and the stored JSON stays as it is so the
 *           next load on today decides.
 *   'wait'  a filter is saved but a query has not succeeded yet.
 *   'clear' the saved region + branch together hide every run while the date
 *           has runs: clear regionIds AND branchIds and save with v: 3.
 *   'keep'  leave the filter alone, just write v: 3. A v2 filter always
 *           keeps (migrates): the operator chose it after the M1 fix.
 * The lists are compared without the courier filter, so only the region and
 * branch decide. TODO(RVR-D3): use the courier-filtered lists instead if the
 * courier filter should count.
 */
export type SavedRegionsDecision = 'skip' | 'wait' | 'clear' | 'keep';

export function shouldClearSavedFilters(args: {
  storedVersion: number | undefined;
  savedRegionIds: number[];
  savedBranchIds?: number[];
  isDeepLinkDate: boolean;
  filtered: RunsQueryState;
  unfiltered: RunsQueryState;
}): SavedRegionsDecision {
  const { storedVersion, savedRegionIds, savedBranchIds = [], isDeepLinkDate, filtered, unfiltered } = args;
  if ((storedVersion ?? 0) >= RV_FILTERS_VERSION) return 'skip';
  // TODO(RVR-D2): a date other than today (e.g. a ?runDate= deep link) leaves
  // the stored JSON untouched (no v: 3), so the clean-up still runs on the
  // next load on today. A ?runDate= link that IS today counts as today.
  if (isDeepLinkDate) return 'skip';
  // TODO(RVR-D6): a v2 filter is migrated (branchIds []) without re-running
  // the clear check, because the operator set it after M1. M1 never shipped,
  // so in practice only pre-v2 filters reach the check below.
  if (storedVersion === 2) return 'keep';
  if (savedRegionIds.length === 0 && savedBranchIds.length === 0) return 'keep';
  if (!filtered.isSuccess || !unfiltered.isSuccess) return 'wait';
  const shown = filtered.data ?? [];
  const all = unfiltered.data ?? [];
  return shown.length === 0 && all.length > 0 ? 'clear' : 'keep';
}
