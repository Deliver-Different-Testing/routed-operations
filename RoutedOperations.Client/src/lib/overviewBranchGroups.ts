// Route Viewer Overview by branch (card kevin-route-runs-region-filter-2026-12-19,
// M4 / spec R2) and the Unknown-row fix. Pure logic; RvOverviewBox renders it
// and RunViewer applies the picks to its filters.
//
// RVW_stpRunOverview returns rows grouped by (client branch, depot) only when
// the tenant switch is on and the tenant has 2+ active branches; those rows
// carry branchName ('No branch' for a NULL branch). Otherwise the rows have no
// branch and the box renders exactly as before.
//
// The proc's "Unknown" row is ISNULL(ID, 999): jobs with no depot. 999 is not
// a real region, so it must never be stored as a Region filter (the 2026-12-19
// browser test: clicking Unknown saved regionIds [999] and showed 0 runs).

export const UNKNOWN_REGION_ID = 999;

export interface OverviewRow {
  regionId: number;
  region: string | null;
  total: number;
  sortScan: number;
  runScan: number;
  pickedUp: number;
  toDo: number;
  percent: number;
  class: string | null;
  pallet: string | null;
  active: boolean;
  /** Grouped overview only: the client branch (null = No branch). */
  branchId?: number | null;
  /** Grouped overview only: branch label ('No branch' for a null branch). Absent / null = not grouped. */
  branchName?: string | null;
}

export interface OverviewBranchGroup {
  key: string;
  branchId: number | null;
  branchName: string;
  total: number;
  toDo: number;
  sortScan: number;
  runScan: number;
  pickedUp: number;
  rows: OverviewRow[];
}

/** A response is grouped when any row carries a branch name. */
export function isGroupedOverview(rows: OverviewRow[]): boolean {
  return rows.some((r) => r.branchName != null);
}

/**
 * Branch groups with their depot rows, in the order the proc returned the
 * branches, and the "No branch" group last. Null for an ungrouped response.
 */
export function groupOverviewByBranch(rows: OverviewRow[]): OverviewBranchGroup[] | null {
  if (!isGroupedOverview(rows)) return null;
  const groups = new Map<string, OverviewBranchGroup>();
  for (const r of rows) {
    const branchId = r.branchId ?? null;
    const key = branchId == null ? 'none' : String(branchId);
    let g = groups.get(key);
    if (!g) {
      g = {
        key, branchId, branchName: r.branchName ?? 'No branch',
        total: 0, toDo: 0, sortScan: 0, runScan: 0, pickedUp: 0, rows: [],
      };
      groups.set(key, g);
    }
    g.total += r.total;
    g.toDo += r.toDo;
    g.sortScan += r.sortScan;
    g.runScan += r.runScan;
    g.pickedUp += r.pickedUp;
    g.rows.push(r);
  }
  const list = Array.from(groups.values());
  return [...list.filter((g) => g.branchId != null), ...list.filter((g) => g.branchId == null)];
}

/**
 * One row per region, summing a region split over several branches. For the
 * "Regions complete" tile, so a depot under two branches counts once and only
 * when all its jobs are done. Ungrouped rows come back as they are.
 */
export function overviewRowsByRegion(rows: OverviewRow[]): OverviewRow[] {
  if (!isGroupedOverview(rows)) return rows;
  const byRegion = new Map<number, OverviewRow>();
  for (const r of rows) {
    const seen = byRegion.get(r.regionId);
    if (!seen) { byRegion.set(r.regionId, { ...r, branchId: null, branchName: null }); continue; }
    seen.total += r.total;
    seen.toDo += r.toDo;
    seen.sortScan += r.sortScan;
    seen.runScan += r.runScan;
    seen.pickedUp += r.pickedUp;
  }
  return Array.from(byRegion.values());
}

/** Drops the Unknown pseudo-region from a Region filter (saved or picked). */
export function sanitiseRegionIds(ids: number[]): number[] {
  return ids.filter((id) => id !== UNKNOWN_REGION_ID);
}

export type OverviewPick =
  | { kind: 'branch'; branchId: number }
  | { kind: 'region'; regionId: number; branchId: number | null; grouped: boolean };

/**
 * New filters after an Overview click.
 *   branch header: Branch = that branch, Region cleared (the header is the whole branch).
 *   depot row: Region = that depot (cleared for Unknown); when grouped, Branch = the row's
 *     branch (cleared under "No branch", which is not a filter option).
 *   ungrouped depot row: Region only, Branch untouched.
 *   Branch control hidden (`branchControlShown` false): Branch is never changed, so a pick
 *     cannot store a branch the operator has no control to see or clear.
 */
export function filtersForOverviewPick<F extends { regionIds: number[]; branchIds: number[] }>(
  filters: F,
  pick: OverviewPick,
  branchControlShown = true,
): F {
  // TODO(RVR-D7): a header click clears the Region (the header stands for the whole
  // branch). The spec only says it sets the Branch filter.
  if (pick.kind === 'branch') {
    return branchControlShown ? { ...filters, branchIds: [pick.branchId], regionIds: [] } : { ...filters, regionIds: [] };
  }
  const regionIds = pick.regionId === UNKNOWN_REGION_ID ? [] : [pick.regionId];
  if (!pick.grouped || !branchControlShown) return { ...filters, regionIds };
  return { ...filters, regionIds, branchIds: pick.branchId == null ? [] : [pick.branchId] };
}

/** Highlight for a branch header: exactly that branch and no region. */
export function isPickedBranchGroup(group: OverviewBranchGroup, branchIds: number[], regionIds: number[]): boolean {
  return group.branchId != null && regionIds.length === 0
    && branchIds.length === 1 && branchIds[0] === group.branchId;
}

/** Highlight for a depot row. Grouped rows also need the row's branch to be the Branch filter. */
export function isPickedOverviewRow(row: OverviewRow, branchIds: number[], regionIds: number[], grouped: boolean): boolean {
  if (regionIds.length === 0 || row.regionId !== regionIds[0]) return false;
  if (!grouped) return true;
  const b = row.branchId ?? null;
  return b == null ? branchIds.length === 0 : branchIds.length === 1 && branchIds[0] === b;
}
