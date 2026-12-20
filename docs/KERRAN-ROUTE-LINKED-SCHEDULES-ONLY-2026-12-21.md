# Recurring routes take other clients' jobs: linked-schedules-only switch and address-origin rule

**For:** Kerran. Jacob owns the wider route auto-assign card (3 Dec) but is on leave until 11 Jan, and this one should not wait. It stands alone: it does not depend on, or change, anything still open on Jacob's card.
**From:** Steve, 21 Dec 2026. Analysis by Claude from Marcus's recording (21 Dec), the Urgent production auto-assign log, the recurring-routes API and the code on `dbmigrationsv2` master (`ae28e37`, 20 Dec) and `routed-operations` develop (`3c9bb4e`).
**Status:** Not started.
**Related:** `docs/JACOB-KEVIN-ROUTE-AUTO-ASSIGN-NZ-2026-12-03.md` (branch `docs/route-auto-assign-nz-2026-12-03`), section 2 explains how the resolver works today.

---

## 1. What went wrong

Route 16 "Go Kiwi Coromandel Baggage" on Urgent is a final-mile route for airline baggage going to the Coromandel. It has one linked schedule ("AKL > Coromandel Baggage Service", header 2984) and an address origin at the Fiji Airways baggage desk, Ray Emery Dr, Auckland Airport (postcode 2022).

Between 9 and 17 Dec it also took jobs for Smith & Nephew, Kuehne + Nagel, Made Whole and JR Wholesale Meats. These were ordinary Auckland deliveries into postcode 2022. Eight of them had the Go Kiwi driver put on the delivery leg, and at least one was dispatched to that driver by the overnight roster run.

Marcus's team cut the route's pickup boundary to 400 m. That is not what stopped it. The log shows the wrong jobs came in on the **delivery postcode**, not the pickup boundary.

## 2. What the Urgent production log shows

Route 16, 9 to 21 Dec, 153 log rows (`RouteAutoAssignLog`, `ResolvedRouteId = 16`).

| Match | Rows | What they are |
|---|---|---|
| `FM-Addr` (pickup near the origin, delivery in a Coromandel postcode) | 16 | The real baggage jobs. Correct. |
| `Legacy`, delivery postcode 2022 | 103 | Other clients' deliveries into Māngere and the airport. Wrong. |
| `Legacy`, delivery postcode 3510 | 1 | A Coromandel delivery on 9 Dec, before the first `FM-Addr` row. |
| `LegStamp` and `Roster` rows | 33 | The driver being put on legs of the jobs above. |

The last wrong match was 16 Dec 22:13 UTC. The route was edited 17 Dec 19:13 UTC (`updatedAt`). There have been none since. Baggage jobs still matched on 17 and 20 Dec.

Today the route's postcode list holds 12 Coromandel postcodes and no 2022. **Inferred, not proven:** 2022 was on the list until the 17 Dec edit. There is no edit history on a route, so this needs one line from whoever made the edit.

**Real jobs to use as test cases**

| Job | Bulk job id | Client | Delivery | What happened |
|---|---|---|---|---|
| E16725FHS | 9819132 | Smith & Nephew | 1 Verissimo Dr, Māngere 2022 | DEL leg stamped; roster dispatched it to "Go Kiwi 1 Ryan" at 00:02 on 17 Dec; reset and reassigned by hand at 06:27 and 07:03 |
| E15813FHS | 9818684 | Kuehne + Nagel QuickSTAT | 3 Verissimo Dr, Māngere 2022 | DEL leg stamped with the Go Kiwi driver |
| E11835FHS | 9812907 | Smith & Nephew | Verissimo Dr 2022 | Same |
| E12103FHS | 9812998 | Smith & Nephew | Verissimo Dr 2022 | Same |
| E15176FHS | 9817854 | Smith & Nephew | Verissimo Dr 2022 | Same |
| E18009FHS | 9822241 | Smith & Nephew | Verissimo Dr 2022 | Same |
| E18057FHS | 9822258 | Smith & Nephew | Verissimo Dr 2022 | Same |
| E13685AH | 9814440 | Made Whole | Windrush Close, Māngere 2022 | Same |
| JR1612262 | 9819172 | JR Wholesale Meats | Westney Rd, Māngere 2022 | Route stamped, no driver |
| E17301FHS | 9819693 | Emirates baggage | Tairua 3508 | Correct `FM-Addr` match. Must still match after the change. |

## 3. Why it happens (read from code)

`UTL_stpRouteAutoAssign_ResolveOneSide`, latest emitter at time of writing `20261113110000_RouteBindingAppliesEveryScheduleDay.sql`.

1. **One covering route wins with no schedule test.** After the two coverage passes, `IF @CandidateCount = 1` assigns and returns. Rule 4 (the linked-schedule filter) sits below it and never runs.
2. **Linked schedules are a preference only.** In Rule 4, `@BoundCount = 0` keeps every candidate. A job from a schedule that is not linked to the route can still take it.
3. **An address-origin route can be taken without its origin test.** `UTL_stpRouteAutoAssign_Resolve` attempt 3 (`Legacy`) calls `ResolveOneSide` with no direction, no depot and `@MatchOrigin = 0`. Any route whose postcode list or polygon covers the delivery qualifies, including one that is meant to fan out from a single address.

The roster then does its job: `RouteRosterApplyToJobs` assigns every job stamped with the route. So a wrong stamp becomes a wrong dispatch.

## 4. Changes

Re-emit baselines: the latest emitter on master at build time, not the files named here.

### Part A. Per-route switch: "Only take jobs from linked schedules"

**A1. Column.** `ALTER TABLE dbo.Routes ADD LinkedSchedulesOnly BIT NOT NULL CONSTRAINT DF_Routes_LinkedSchedulesOnly DEFAULT 0`. Guarded, re-runnable. Default 0 means no route changes behaviour on release.

**A2. Resolver.** In `UTL_stpRouteAutoAssign_ResolveOneSide`, after pass 2 and before the `@CandidateCount = 0` and `= 1` returns, remove strict routes that are not linked to the job's schedule:

```sql
DELETE c
FROM @Candidates c
INNER JOIN dbo.Routes r ON r.RouteId = c.RouteId
WHERE r.LinkedSchedulesOnly = 1
  AND NOT EXISTS (
        SELECT 1
        FROM dbo.tblRouteSchedule rs
        INNER JOIN dbo.tblBulkRunScheduleDay bd
                ON bd.BulkRunScheduleId = rs.ScheduleId
        INNER JOIN dbo.tblBulkRunScheduleDay src
                ON src.ScheduleId        = bd.ScheduleId
               AND src.BulkRunScheduleId = @SourceScheduleId
        WHERE rs.RouteId = c.RouteId
          AND rs.Active  = 1);

SET @CandidateCount = (SELECT COUNT(*) FROM @Candidates);
```

- Same header-level join as Rule 4 (N1, 12 Nov), so a link on any day row of the schedule counts.
- `@SourceScheduleId` NULL removes every strict route. A job with no schedule cannot be from a linked schedule. See D3.
- Rule 4, the window test and the priority tie-break stay as they are.

**A3. App.** `Core/Domain/Despatch/Route.Direction.cs` (or `Route.cs`) gets the property; the recurring-route DTOs and `RecurringRouteService` read and save it; `RoutedOperations.Client/src/services/recurringRouteService.ts` carries it.

**A4. Route editor.** `RoutedOperations.Client/src/pages/ScheduledRoutes.tsx`, in the Schedules section: a switch **"Only take jobs from linked schedules"**. Help text: "On: this route only takes jobs booked on the schedules listed here. Off: it takes any job in its area." If the switch is on and no schedule is linked, block the save with "Link at least one schedule, or turn this off."

### Part B. An address-origin route is only matched by its origin test

In both coverage passes of `ResolveOneSide`, add to the route predicate:

```sql
AND (@MatchOrigin = 1
     OR NOT (r.Direction = 2
             AND r.DepotId IS NULL
             AND r.OriginLatitude  IS NOT NULL
             AND r.OriginLongitude IS NOT NULL))
```

A final-mile route with an address origin and no depot can then only be taken through attempt 2 (`FM-Addr`), where the pickup must be inside the route's radius. Depot routes and first-mile routes are untouched, so the NZ split-route arrangement that `Legacy` protects (e.g. route 3 Taupō, final-mile with a depot) does not change.

This applies to every tenant with no switch (see D2). M0 measures what it would have changed before anything is built.

### Part C. Log why a route was passed over

When Part A or Part B removes the last candidate, the log row should say so instead of plain `NoMatch`. Proposed `Outcome` values: `NotLinkedSchedule` and `OriginTestRequired`. Only do this if M0 shows no caller branches on the text `'NoMatch'`; otherwise keep `NoMatch` and say so (D4).

### Not in this spec

- No change to the roster procs. With A and B the wrong stamps stop at the source.
- No route edit history. Worth having (we could not see who changed route 16), but separate.
- No change to Jacob's open items (K2 to K6, J1 to J4).

### Grants

One new column on `dbo.Routes`, which the Routed Ops login already reads and writes. No new table or proc, so no grant migration is expected. Confirm in M1.

## 5. Decisions for Steve

| # | Question | Recommended |
|---|---|---|
| D1 | Default for the switch | Off for every existing and new route. Turn it on for route 16 after release. No behaviour change on release day. |
| D2 | Part B scope | All tenants, no switch. An address-origin route claimed without its origin test is never wanted. |
| D3 | A job with no schedule (plain routed speed, kind 6) | Can never join a strict route. |
| D4 | New outcome text in the log | Yes, if M0 shows nothing branches on `'NoMatch'`. |

Treat the recommended answers as yes unless Steve says otherwise.

## 6. Until this ships

- Keep 2022 off route 16's postcode list.
- An address-origin route must not list the postcode of its own origin unless it really delivers there.

## Milestones

| # | Milestone | Done when |
|---|---|---|
| M0 | Estimate and impact check | Kerran posts an estimate and, per tenant, (a) the routes with an address origin and no depot, (b) the count of `Legacy` log rows in the last 30 days that resolved to one of those routes, (c) every caller of `Resolve` and `ResolveOneSide` and whether it passes `@MatchDeliveryOriginAddress = 1`, (d) whether any caller branches on `Outcome = 'NoMatch'`. |
| M1 | Column and resolver change | Migration on a branch: `Routes.LinkedSchedulesOnly`, Part A and Part B in `ResolveOneSide`, Part C if D4 is yes. Collision-review header names the emitter used. Grants confirmed. |
| M2 | App and route editor | Switch saves and reloads in the route editor; save is blocked when on with no linked schedule. |
| M3 | Staging test with the real cases | On Urgent staging, a route set up like route 16 with 2022 added to its postcode list and the switch on: a Smith & Nephew 4HRS delivery to Verissimo Dr 2022 does not take the route; a baggage-schedule job to Tairua 3508 still matches `FM-Addr`. Repeat with the switch off: Part B alone still keeps the Smith & Nephew job off. |
| M4 | No-change check | With every switch off, replay the last 7 days of Urgent and Medical log rows on staging: the only differences are the rows counted in M0 (b). |
| M5 | Production | Released. Switch turned on for route 16. Kerran runs a read-only check for open jobs still stamped with route 16 that are not on schedule header 2984 and posts the list; nothing is changed without Steve's yes. |
| M6 | One week on | No `Legacy` row resolves to route 16, and no non-baggage job carries it. |
