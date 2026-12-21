// Branch filter (card kevin-route-runs-region-filter-2026-12-19, M3).
// Pure rules shared by Route Viewer, Route Builder and Linehaul. The options
// come from GET /api/runviewer/filters/branches ({ enabled, response }).
//
// - The control shows only when the tenant switch is on (`enabled`) and the
//   caller can see 2 or more branches. A network partner never sees it, the
//   same as the Client / Region controls.
// - While the control is hidden, no branch filter is sent: a saved choice
//   must never narrow a list the operator cannot see a control for.
// - A saved branch id that is no longer in the options (branch retired, or
//   removed from the user's claim) is dropped.

export interface BranchOption { id: number; label: string }

export interface BranchFilterOptions {
  /** Tenant switch RouteViewer.BranchFilter. False = hide every Branch control. */
  enabled: boolean;
  options: BranchOption[];
}

export const NO_BRANCH_OPTIONS: BranchFilterOptions = { enabled: false, options: [] };

/** True when the Branch control is shown (switch on, 2+ options, not a partner). */
export function branchControlVisible(opts: BranchFilterOptions, isNetworkPartner = false): boolean {
  return !isNetworkPartner && opts.enabled && opts.options.length >= 2;
}

/** Saved ids that are still offered. With the switch off the saved ids are left untouched (ignored, not erased). */
export function dropStaleBranchIds(saved: number[], opts: BranchFilterOptions): number[] {
  if (!opts.enabled) return saved;
  const offered = new Set(opts.options.map((o) => o.id));
  return saved.filter((id) => offered.has(id));
}

/** The branch ids ticked in the control: none while it is hidden, else the saved ids still offered. */
export function shownBranchIds(saved: number[], opts: BranchFilterOptions, isNetworkPartner = false): number[] {
  if (!branchControlVisible(opts, isNetworkPartner)) return [];
  return dropStaleBranchIds(saved, opts);
}

/**
 * The branch ids actually sent to the API: the ticked ids, none while the control is hidden. When
 * every branch is ticked the ids are still sent: the server normaliser turns "every active branch"
 * into no filter for unrestricted callers (so clients with no branch stay in), and keeps a
 * branch-limited caller narrowed to their claim. The client cannot tell which kind it is.
 */
export function effectiveBranchIds(saved: number[], opts: BranchFilterOptions, isNetworkPartner = false): number[] {
  return shownBranchIds(saved, opts, isNetworkPartner);
}

/**
 * Picked region ids still in the Region list after it re-fetched for a new Branch selection. With
 * no branch sent the list is not narrowed, so the pick is left alone. Same array back when nothing
 * is dropped, so a caller can compare by reference.
 */
export function pruneRegionIdsForBranches<T extends number | string>(
  regionIds: T[], regions: { id: number }[], branchIds: number[],
): T[] {
  if (branchIds.length === 0 || regionIds.length === 0) return regionIds;
  const listed = new Set(regions.map((r) => String(r.id)));
  const kept = regionIds.filter((id) => listed.has(String(id)));
  return kept.length === regionIds.length ? regionIds : kept;
}

/** Reads a stored branchIds value: anything that is not an array of positive ints becomes []. */
export function readBranchIds(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((v): v is number => Number.isInteger(v) && v > 0);
}
