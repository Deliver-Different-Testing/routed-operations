# Route Viewer + Route Builder: filter by Branch (pickup), not Region (URGENT, Cheetah)

- **For:** Kevin
- **From:** Steve (via EasyEA), 19 Dec 2026 NZ. **Rev 2** (rev 1 proposed a new `Routes.RegionId`; dropped, see below).
- **Reported by:** Maria (Cheetah dispatch), email 18 Dec 2026
- **Depends on:** Kerran's branch postcode rule, `dfrnt-ops` docs/branches-us-postcode-rule-2026-12-19 (`tucJob.PickupBranchId` stamped from the pickup ZIP / postcode). Milestones M2+ wait for its M3.
- **Baseline:** dbmigrationsv2 `origin/master` (`RVW_stpBulkRuns_2` = `20261128100600`, `RVW_stpRunOverview` = `20261127160000`); routed-operations `gitlab/master` dd12a9d.

## What Maria sees

Route Viewer, 12/18/2026, **Region: South Florida**: Overview "No jobs for this date", Run List "No runs for this date + filter combination". With no region picked, all 8 CAPS runs show with their drivers. Route Viewer remembers the last filter (`rv-filters:<tenant>:<email>`), so it stayed on. She has been told to clear the Region filter for now.

## Why it happens

`RVW_stpBulkRuns_2`'s route-run branch only lets a route job through a region filter when it has a `tblBulkJob` region row, or its pickup lat/long exactly equals the depot's. CAPS jobs come from recurring bookings, pick up at the CAPS pharmacy, and all nine CAPS routes have `DepotId` null, so neither test passes. `RVW_stpRunOverview`'s route branch has the same gap (noted in `20261127160000`). The predicate is unchanged since `20261117141100` (16 Nov), and the client only applies a region the user picked.

Urgent's recurring routes that don't pick up on the depot's exact point are probably hidden the same way under a depot filter. Not yet checked on Urgent data.

## Steve's decisions (19 Dec)

- **The top filter is Branch, not Region.** Branches are live (Kerran, 17 Nov), and Cheetah has two: Kansas City and South Florida.
- **A job's branch in Route Viewer and Route Builder is the branch of its pickup address.** That's `tucJob.PickupBranchId` from Kerran's spec (pickup ZIP / postcode -> branch, else suburb -> site -> branch). US tenants don't use suburbs, which is why that spec is needed first.
- **The dropdown lists the user's branches** (from the `BranchIds` claim; everything for an unrestricted user). All are ticked to start, and the user can pick one or more. Maria has both branches and can filter by either.
- **Depot stays as a second-level filter** (Urgent works by depot). No new region field on routes.

## What we want

**R1 - Branch filter (Route Viewer and Route Builder).**
- `GET /api/runviewer/filters/branches?runDate=` returns the caller's branches (claim-scoped; all active branches when unrestricted).
- A **Branch** multi-select before Region in the Route Viewer filter bar and in Route Builder. It's hidden when the user can see only one branch (or the tenant has one).
- Default = all of the user's branches. A saved choice is remembered like the other filters.
- New `@Branches` param on `RVW_stpBulkRuns_2`, `RVW_stpBulkRunJobs`, `RVW_stpRunOverview`, the linehaul list and overview, and Route Builder's job list. A job passes when `ISNULL(j.PickupBranchId, client branch) IN @Branches`. Applies to real bulk runs and synthetic route runs alike.
- This is a **filter on top of** the existing branch scope guard (`INpScopeGuard` / `BranchScopeGuard`), not a replacement. Who may see a job is unchanged.

**R2 - Overview by branch.** The Overview box groups by branch (pickup branch), with depot rows under each branch where jobs have a depot. Jobs with no branch go under "No branch" so they never vanish. Clicking a branch row sets the Branch filter (same UC #1042 behaviour: other rows stay, the picked one is highlighted).

**R3 - Depot (Region) as the second level.**
- The Region dropdown only lists depots of the picked branches. This needs `tblBulkRegion.BranchId`; add it here if Kerran's spec doesn't, and set it in Settings on the depot.
- For **route runs**, a job also passes the depot filter when `r.DepotId IN @RIDS` (the route's own depot). Keep the existing tests for routes with no depot. A route with no depot and no `tblBulkJob` region row isn't in any depot. It shows under its branch, not under a depot.

**R4 - Don't hide runs silently.** When Branch or Region narrows the list, show above the run list: "N runs on this date are outside your filter. Clear filters to see them." Same for the Route Builder job list.

**R5 - Saved filters.** On first load after release, drop a saved `regionIds` that hides every run for today, and default Branch to all. Otherwise Maria's stuck South Florida region keeps biting.

## Decisions

| # | Question | Recommendation |
|---|---|---|
| D1 | Branch of a route run whose jobs have different pickup branches | A run shows under every branch any of its jobs picks up in; its job list under a branch filter shows only that branch's jobs |
| D2 | Jobs with no `PickupBranchId` (before backfill, or ZIP on no branch) | Fall back to the client's branch; else "No branch" |
| D3 | Route Builder: same filter bar component as Route Viewer? | Yes, shared (fits Part 6 of the Route Builder spec) |

## Tests

1. Cheetah staging, South Florida ZIPs loaded (Kerran M5): Branch = South Florida shows all CAPS runs for 18 Dec with the same jobs, counts and drivers as no filter.
2. Branch = Kansas City shows no CAPS runs and shows KC runs.
3. Maria (both branches) sees the Branch dropdown with both ticked. A single-branch user sees no Branch dropdown.
4. Overview shows a South Florida row whose Total equals the sum of its runs' jobs. Clicking it filters the run list and keeps the other rows.
5. Urgent staging (one branch): no Branch dropdown; Region filter works as before for bulk runs; a recurring route with `DepotId` set shows under that depot.
6. A route with no depot: hidden under a depot filter, shown under its branch, R4 hint shows the right count.
7. A saved Region that hides everything is cleared on first load (R5).
8. Branch filter never shows a job the scope guard would hide (branch-limited user, job outside their branches).
9. `dfrnt-db-grants-check` for any new column read.

## Milestones

| # | Title | Done when |
|---|---|---|
| M0 | Read-back + plan | Kevin confirms the cause, D1-D3, lists every proc/endpoint that needs `@Branches`, and says whether `tblBulkRegion.BranchId` is his or Kerran's |
| M1 | Route-run depot fix + hint (no dependency) | Route runs match a depot filter by `r.DepotId`; R4 hint and R5 saved-filter clean-up; tests 5-7 on staging; can ship before branches |
| M2 | Branch filter API + procs | `filters/branches` + `@Branches` in the run, job, overview and Route Builder queries using `PickupBranchId` (after Kerran M3); tests 1, 2, 8 |
| M3 | Branch filter UI | Dropdown in Route Viewer and Route Builder, hidden for single-branch users; test 3 |
| M4 | Overview by branch | R2 with depot rows and "No branch"; test 4 |
| M5 | Production | Released after Kerran M5; Maria confirms Branch = South Florida shows her CAPS runs |

## Until this ships

Cheetah clears the Region filter in Route Viewer. With no region picked, all CAPS runs show. To see all of a day's deliveries, current and completed, use Job Search (completed jobs archive off the Dispatch board).
