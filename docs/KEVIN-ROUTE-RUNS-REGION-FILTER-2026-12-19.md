# Route Viewer: route runs disappear when a Region is picked (URGENT, Cheetah)

- **For:** Kevin
- **From:** Steve (via EasyEA), 19 Dec 2026 NZ
- **Reported by:** Maria (Cheetah dispatch), email 18 Dec 2026, 10:47 US Central
- **Baseline:** dbmigrationsv2 `origin/master` (latest `RVW_stpBulkRuns_2` = `20261128100600_RVW_BulkRunsRoutePreAssignedRows.sql`, latest `RVW_stpRunOverview` = `20261127160000_RVW_RouteRunsSelfParentedJobs.sql`); routed-operations `gitlab/master` dd12a9d (17 Dec release).

## What Maria sees

Route Viewer, date 12/18/2026, **Region: South Florida**:
- Overview: "No jobs for this date. No regions have jobs on this date."
- Run List (Outbound): "No runs for this date + filter combination."

She uses Route Viewer every morning to check the right driver is on each CAPS route, and re-assigns from there. With the region picked she sees nothing, so she can't do that.

## What we checked (Cheetah prod, read-only, 19 Dec NZ)

| Call | Result |
|---|---|
| `GET /api/runviewer/runs?runDate=2026-12-18&group=Outbound` | 8 runs (all 8 CAPS routes), all with drivers |
| same + `regionIds=29` (South Florida) | **0 runs** |
| same + `regionIds=28` (Kansas City) / `28,29` | 0 runs |
| `GET /api/runviewer/runs/overview?runDate=2026-12-18` (with or without region) | `[]` |
| `GET /api/recurring-routes/1..9` | all nine CAPS routes: `depotId = null`, `direction = 2` (final mile), origin = CAPS pharmacy address |

Filters persist in localStorage (`rv-filters:*`), so once Maria picked South Florida it stayed on every day.

## Cause

In `RVW_stpBulkRuns_2`, the synthetic route-run branch (`FROM dbo.Routes r INNER JOIN dbo.tucJob j ON j.RouteId = r.RouteId`) only lets a non-LHP route job through a region filter when **either**:
1. a `tblBulkJob` row for the job has `RegionID` in `@RIDS`, **or**
2. the job's `PickUpLatitude/Longitude` **exactly equals** a picked `tblBulkRegion.PickupLatitude/Longitude`.

CAPS route jobs come from recurring bookings (no `tblBulkJob` row) and pick up at the CAPS pharmacy, not at the South Florida depot. Neither test can ever pass, so a region filter always removes every CAPS run. The same predicate is repeated in the jobs-count / job-list sub-blocks (~L361-380, ~L443-462).

`RVW_stpRunOverview`'s route branch has the same gap: it only counts route jobs that have a `tblBulkJob` region row. Your own note in `20261127160000` called this out as pre-existing and out of scope. That's why the Overview box is empty for Cheetah on every date.

**Why it showed up now (what we could check):**
- The route-run region predicate is the same in every version of `RVW_stpBulkRuns_2` since `20261117141100` (16 Nov). Nothing in the database changed it.
- The 17 Dec client release did not touch how the region filter starts or is sent. `RunViewer.tsx` starts `regionIds` from the user's saved filter (`rv-filters:<tenant>:<email>`), default empty; nothing picks a region for the user.
- So the runs only vanish once a region is picked, and the pick is remembered. We could not see when Maria first picked South Florida (it lives in her browser). Kansas City being active alongside South Florida is a likely reason she started filtering. We've asked her.
- Kevin: please confirm at M0 that nothing else in the 7-17 Dec releases (Mantine 9 / React 19 upgrade included) changed what the run list sends or how saved filters load.

## What we want

**R1 - A route has a region.** Add nullable `dbo.Routes.RegionId int` (FK-style to `tblBulkRegion.BulkRegionId`). Meaning: the region this route's runs belong to for Route Viewer filters and the Overview. It is separate from `DepotId` (the depot a final-mile route fans out from, NULL when the origin is an address, which is the CAPS case).
- Effective region for a route = `ISNULL(r.RegionId, r.DepotId)`.
- Show it as **Region** on the recurring route form (Routes tab), a dropdown of active `tblBulkRegion` rows, optional. Default it to the depot when a depot is picked.

**R2 - Run list filter uses the route's region.** In `RVW_stpBulkRuns_2`, for the route-run branch and its count/job-list sub-blocks, a route job passes the region filter when:
- `ISNULL(r.RegionId, r.DepotId) IN @RIDS`, **or**
- the existing tests (tblBulkJob region row, LHP depot match, exact pickup lat/long) pass, kept for routes with no region set.

Real bulk runs (`ID > 0`) are unchanged.

**R3 - Overview counts route runs.** `RVW_stpRunOverview`'s route branch groups route jobs under `ISNULL(r.RegionId, r.DepotId)` when there is no `tblBulkJob` region row, so CAPS shows a South Florida row with Total / Picked up / To do. Routes with no region at all go under an "Unassigned region" row rather than vanishing (D2).

**R4 - Data for Cheetah.** Set `RegionId = 29` (South Florida) on CAPS routes 1-9 on Cheetah prod, through the route form once it ships (Steve or Ruth), not by script. Check Medical and Urgent route lists at M0 and list any route that would need a region.

**R5 - Don't hide runs silently.** When a region filter is on and the unfiltered run list for the date has runs, show a one-line hint above the empty run list: "N runs on this date aren't in the picked region. Clear Region to see them." (Kevin to say if the extra count call is cheap enough; otherwise skip and rely on R1-R3.)

## Decisions

| # | Question | Recommendation |
|---|---|---|
| D1 | New `Routes.RegionId`, or reuse `DepotId` for address-origin routes? | New column. `DepotId` drives origin and fan-out logic; overloading it would make CAPS look like it starts at the depot. |
| D2 | Overview row for routes with no region | Show them under "Unassigned region" so they are never invisible. |
| D3 | Does the region also drive Driver Rostering / Run the day region lists? | Not in this card. Note any place that should, at M0. |

## Tests

1. Cheetah staging, CAPS routes with RegionId 29: Route Viewer 18 Dec, Region South Florida, shows all CAPS runs with the same jobs, counts and drivers as with no region.
2. Region Kansas City on the same date shows no CAPS runs.
3. No region picked: run list unchanged from today (row count and order).
4. Overview shows a South Florida row whose Total equals the sum of CAPS run jobs for the date; clicking it keeps the other rows (UC #1042 behaviour) and filters the run list to the CAPS runs.
5. A route with no RegionId and no DepotId: hidden under a region filter, shown with no filter, counted under "Unassigned region" in the Overview.
6. Real bulk runs (Urgent / Medical bulk import) filter by region exactly as before.
7. Route form: Region saves, reloads, and clears; a route with a depot defaults Region to that depot.
8. `dfrnt-db-grants-check` for the new column (Routed Ops reads and writes `Routes`).
9. R5 hint (if built): shows the right N, disappears when Region is cleared.

## Milestones

| # | Title | Done when |
|---|---|---|
| M0 | Read-back + plan | Kevin confirms the cause, answers D1-D3, lists routes per tenant (Cheetah, Medical, Urgent) that need a region, and says whether R5 is cheap |
| M1 | Routes.RegionId + route form | Migration + grants; Region dropdown on the route form saves and reloads; staging |
| M2 | Run list region filter | `RVW_stpBulkRuns_2` route branch + sub-blocks use the route region; tests 1-3, 5, 6 pass on staging |
| M3 | Overview counts route runs | `RVW_stpRunOverview` route branch by route region + Unassigned row; test 4 passes |
| M4 | Empty-list hint (optional) | R5 built, test 9 passes, or skipped with a reason |
| M5 | Production + Cheetah data | Released (migrations before app); CAPS routes 1-9 set to South Florida; Maria confirms Route Viewer with Region South Florida shows her runs |

## Until this ships

Tell Cheetah to clear the Region filter in Route Viewer. With no region picked, all CAPS runs show.
