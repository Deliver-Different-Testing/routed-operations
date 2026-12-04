# ROUTED OPERATIONS - Medical test round fixes (5 Dec 2026)

Owner: Kevin. He wrote most of `RecurringRouteService.cs` (19 of 22 commits), the Route Roster tab, `fnRouteCourierForDate`, `UTL_stpFinalMileDelDispatch` and the current `uspPrebookSet` body. Jacob Tobin wrote the 3 Dec route-driver migration (`20261203150000`) and the latest Route Roster tab UI commits, so he is the natural reviewer.

Source: Kenneth's ticket list, Slack 4 Dec 2026 (https://urgentcouriers.slack.com/archives/C0C87DJQ1K9/p1796351616737749)

Baseline:
- routed-operations `gl/develop` 5d674feb86a84836b3584a307f2e28e5a544c022 (4 Dec 2026)
- dbmigrationsv2 `gitlab/master` e07f0f6194e28b1d5da6693b0b8699c9d0edffa2 (4 Dec 2026). This repo has no develop branch.
- dfrntdrive_configurator `dd/develop` b2bb365bebcf57db373c72b7e07de6112f7eb1cf (4 Dec 2026). Read only to check #1054.

Deadline that matters: Medical goes live on 1 Feb 2027 and runs almost entirely on network partners. The "Rostered agents never reach the jobs" section is the largest item here and has its own milestones (M4 to M8).

## Summary

| Ticket | Problem | Cause | Size |
|---|---|---|---|
| #1168 | Removed roster entries still show on the Route Roster tab and in the 14-Day Preview | The roster list returns inactive rows and the tab never filters on `isActive` | S |
| #1168 (500) | A second Remove returns 500 | Cause not found in code. Needs the staging log | S |
| #1169 | Customer Services: Created shows NZ time, Closed By shows UTC | Created is stamped by SQL `GetDate()` (NZ server clock). Closed is stamped by `DateTime.Now` in a UTC pod. The screen then treats both as browser-local | S to M |
| #1042 | Route Viewer Overview box blinks when you click a region | The Overview query key includes the region filter, so the click throws the data away and refetches | S |
| Not a ticket (Steve, 2 Dec) | **Largest item.** A Route Roster entry for an Agent or Network Partner never lands on the nightly jobs | Every roster reader takes `CourierId` only. On an agent day the nightly prebook falls back to the route's default courier | L |

## #1168 Recurring Routes - Removed Route Roster entries still show as active

### What Kenneth saw
On Medical staging, route RNO300, 3 Dec 2026 2:44 PM PST. He removed the 14 Dec date override (courier 556). The entry stayed listed and the 14-Day Preview still marked 14 Dec as override, even after a reload. An 8 Dec override and Monday's weekly pattern (courier 20, cleared with "Clear (use default)") behaved the same. A second click on Remove gave `DELETE /api/recurring-routes/10/roster/<id> returned 500`.

### Cause 1: the list returns inactive rows and the tab shows them (confirmed in code)
`Core/Application/Services/RecurringRoute/RecurringRouteService.cs:718-726`. No `IsActive` filter. Inactive rows are only sorted last.

```csharp
public async Task<List<RouteRosterEntryDto>> GetRosterAsync(int routeId)
{
    var rows = await Context.DispatchRouteRosters
        .AsNoTracking()
        .Where(rr => rr.RouteId == routeId)
        .OrderBy(rr => rr.IsActive ? 0 : 1)
```

`RoutedOperations.Client/src/pages/recurring-routes/RouteRosterTab.tsx:106-109`. The tab uses every row it is given.

```ts
const weekly = entries.filter((e) => e.rosterDate === null);
const overrides = entries.filter((e) => e.rosterDate !== null).sort(...);
const dowEntry: Record<number, RouteRosterEntry> = {};
weekly.forEach((e) => { if (e.dayOfWeek != null) dowEntry[e.dayOfWeek] = e; });
```

Three effects:
1. A removed date override stays under Date Overrides (line 107).
2. A cleared weekday still shows its old target. Worse: `dowEntry` keeps the LAST row per weekday and inactive rows sort last. So after you change Monday from courier A to courier B, the tab can show A (inactive) while the prebook uses B (active).
3. `FourteenDayPreview` (lines 330-331) uses `entries.find(...)` with no `isActive` test. It prefers an active row but falls back to an inactive one.

The nightly prebook and every SQL reader use `rr.IsActive = 1`, so the screen and the jobs disagree.

Other consumers of the same endpoint already filter and are fine: the Routes-tab roster modal (`pages/ScheduledRoutes.tsx`, `const visible = showInactive ? entries : entries.filter((e) => e.isActive)`) and `components/schedules-new/ScheduleDetailModal.tsx:2864` (`!e.isActive` skipped). The Routes-tab modal has a "show inactive" switch, so the endpoint must still be able to return inactive rows on request.

### Cause 2: nothing on screen when a save fails (confirmed in code)
`RouteRosterTab.tsx:111-124` (`setDow`) and `:244-259` (`add`, `remove`) await the service with no `try/catch` and no toast. A failed call is an unhandled promise rejection. The Routes-tab modal does this properly (toast on success and on error).

### Cause 3: the 500 on the second Remove (cause not found)
Ruled out:
- `DeleteRosterAsync` (`RecurringRouteService.cs:822-831`) is the same on develop and on the commit before the 1 Dec build (bf22383). It loads the row with no `IsActive` filter, sets `IsActive = false`, saves, returns true. On an already inactive row that is a no-op save and a 200.
- `RecurringRoutesController.DeleteRoster` (`API/Controllers/RecurringRoutesController.cs:181-187`) only maps false to 404.
- The two unique indexes on `Dispatch_RouteRoster` are filtered on `IsActive = 1` (`20260520150405_RoutesAndRosters.sql:99-106`), so a deactivate cannot collide.
- No trigger on `Dispatch_RouteRoster` exists in dbmigrationsv2.

Not checked (read-only brief): the Medical staging API log and any object on the staging DB that is not in migrations. M0 pulls the exception for `DELETE /api/recurring-routes/10/roster/` on Medical staging, 3 Dec 2026 22:44 to 22:46 UTC.

### Fix
Server, `RecurringRouteService.cs`:
- `public async Task<List<RouteRosterEntryDto>> GetRosterAsync(int routeId, bool includeInactive = false)`. Add `&& (includeInactive || rr.IsActive)` to the `Where`. `AddRosterAsync` calls `GetRosterAsync(routeId)` to return the new row; the new row is active, so the default works.
- `DeleteRosterAsync`: if the row is already inactive, return true without saving (idempotent). Wrap the save so a `DbUpdateException` is logged with route id and roster id before it surfaces. Adjust once M0 names the real exception.

Server, `RecurringRoutesController.cs`:
- `public async Task<IActionResult> GetRoster(int routeId, [FromQuery] bool includeInactive = false)`.

Client:
- `services/recurringRouteService.ts`: `getRoster: (routeId: number, includeInactive = false)` and append `?includeInactive=true` when set.
- `pages/ScheduledRoutes.tsx` roster modal `load()`: call `getRoster(route.routeId, true)` so its "show inactive" switch keeps working.
- `RouteRosterTab.tsx`: filter once, `const active = entries.filter((e) => e.isActive)`, and build `weekly`, `overrides`, `dowEntry` and the preview from `active`. Belt and braces with the server default.
- `RouteRosterTab.tsx`: wrap `setDow`, `add` and `remove` in `try/catch` with `toast.show(...)` the way `ScheduledRoutes.tsx` `doRemove` does.
- `FourteenDayPreview` (lines 325-331): `d.toISOString().slice(0, 10)` is the UTC date of local midnight. On a browser ahead of UTC (NZ) that is the day before, so an override is previewed one day off. Build the key from local parts (the tab already imports `localIsoDate` from `@/lib/rosterOverrides`).

Tests: extend `RouteRosterTab.test.tsx` (inactive override not listed, inactive weekday shows Default, preview ignores inactive) and `recurringRouteService.test.ts` (query string).

No migration. No grant change.

### Done when
- On Medical staging, RNO300: add a date override, Remove it. It disappears at once and the 14-Day Preview shows the weekly pattern or default for that date. Reload: still gone.
- Clear a weekday: the row shows Default and the route default name.
- Change a weekday from one courier to another: the tab and the preview show the new one.
- Routes tab roster modal still lists inactive entries when "show inactive" is on.
- RNO200's removed 31 Dec override no longer shows.
- The 500 is explained from the staging log, and a repeat Remove returns success.

## #1169 Route Viewer - Customer Services event times aren't in tenant's timezone

### What Kenneth saw
Medical staging (Pacific). Event 1 on P7081 was created 3 Dec 2026 2:23 PM PST and closed 2:24 PM PST. Created reads 12/04/2026, 11:23 AM (NZ time, 21 hours ahead). Closed By reads 12/03/2026, 10:24 PM (UTC, 8 hours ahead).

### Cause (confirmed in code; the proc body is from the seed backup only)
Three separate faults.

1. Created is the SQL Server clock. `RVW_stpCreateBulkEvent` is a legacy proc. It is in no migration; its body is only in `DatabaseScripts/InitialState/DFRNT_SEED_2025.bak`:

```sql
INSERT INTO [dbo].[tblBulkEvent] (... ,[CreatedByName] ,[Created] ,[EventDate])
VALUES (... @Name, GetDate(), @EventDate)
```

The RDS clock is New Zealand time for every tenant, so `GetDate()` is NZ wall-clock. Called from `Core/Application/Services/RouteViewer/RouteViewerEventService.cs:237` (`CreateEventAsync`).

2. Closed is the pod clock. `RouteViewerEventService.cs:310-313`:

```csharp
.ExecuteUpdateAsync(setters => setters
    .SetProperty(e => e.ClosedDate, DateTime.Now)
    .SetProperty(e => e.ClosedByName, closedBy));
```

Pods run in UTC. The reply stamp at line 333 (`{DateTime.Now:dd/MM/yy HH:mm} via RunViewer user`) has the same fault.

3. The screen converts a value that has no zone. `RoutedOperations.Client/src/pages/route-viewer/CustomerServices.tsx:472` and `:495` call `tenantDateTime(r.created, tzOpts)` and `tenantDateTime(r.closedDate, tzOpts)`. `lib/tenantDate.ts:32-36` does `new Date(value)`. The API value has no offset, so the browser reads it as its own local time and then shifts it to the tenant zone. When browser and tenant zones match, the stored digits pass straight through (what Kenneth saw). When they differ, a correct stored value would be shifted wrong.

### Fix
Storage rule, same as job times: a naive wall-clock time in the tenant's zone. Reuse the #895 pattern: an optional `@TenantTimeZone` parameter, NULL means server time.

SQL migration `<timestamp>_RVW_stpCreateBulkEvent_TenantTimeZone.sql`:
- Take the LIVE body from `sys.sql_modules` on a tenant DB, not the seed text above. Check it is the same on Medical, Urgent, OTG and Cheetah before writing one body for all.
- `CREATE OR ALTER PROCEDURE dbo.RVW_stpCreateBulkEvent`: add `@TenantTimeZone nvarchar(64) = NULL` as the LAST parameter (after `@BulkEventID int output`) so any positional caller keeps working.
- Replace `GetDate()` with the expression `RVW_stpBulkRuns_2` already uses (`20261128100600_RVW_BulkRunsRoutePreAssignedRows.sql:94-95`):

```sql
CASE WHEN @TenantTimeZone IS NULL THEN GETDATE()
     ELSE CAST(SYSUTCDATETIME() AT TIME ZONE 'UTC' AT TIME ZONE @TenantTimeZone AS datetime) END
```

- Grants: `CREATE OR ALTER` keeps the existing EXECUTE grants. No table change, so no `procRefreshAllViews`. Confirm the Routed Operations DB login still has EXECUTE after the deploy (it calls the proc today).

API, `RouteViewerEventService.cs`:
- Add `SqlTimeZoneNormalizer tzNormalizer` and `IHttpContextAccessor httpContextAccessor` to the constructor, as `RouteViewerRunService` has (its lines 44-50 read the `TimeZone` claim and call `tzNormalizer.NormalizeAsync`).
- `CreateEventAsync`: add `cmd.Parameters.Add(new SqlParameter("@TenantTimeZone", (object?)normalizedTz ?? DBNull.Value))`.
- `CloseEventAsync` line 312 and `AddEventReplyAsync` line 333: replace `DateTime.Now` with `TimeZoneUtility.GetTenantNow(httpContextAccessor)` (`Core/Application/Utilities/TimeZoneUtility.cs:11`).
- Deploy order: migration first. The API passing an unknown parameter fails with Msg 8145 (the same note sits on the `RVW_stpBulkRuns_2` call).

Client:
- `lib/tenantDate.ts`: add `tenantWallClockDateTime(value: string | null | undefined, opts: TenantDateOptions): string`. It formats the stored digits with no zone shift: parse the value as UTC (append `Z` when it has no offset) and format with `timeZone: 'UTC'`, same locale and 12/24-hour rule as `tenantDateTime`.
- `CustomerServices.tsx:472` and `:495`: use the new helper. The sort at line 71 can stay.
- Unit test in the tenantDate test file: `2026-12-03T14:23:00` renders `12/03/2026, 02:23 PM` for a US tenant whatever the browser zone.

Known limits, say so in the MR:
- Other writers of `tblBulkEvent` are not changed here (DespatchWeb has INSERT on the table, `20251007160826_PermissionsTblBulkEventforDespatchWeb.sql`; legacy RunViewer calls the same proc without the new parameter and keeps NZ time).
- `TimeZoneUtility.GetTenantNow` falls back to UTC when the token has no `TimeZone` claim.
- Rows written before the fix keep their old values. See D4.

### Done when
- Medical staging: create an event on a routed job at a known Pacific time. Created shows that Pacific time and date.
- Close it with Include closed ticked. Closed By shows the Pacific time.
- Add a reply. The stamp in the note is Pacific time.
- Same three checks from a browser set to a different zone give the same digits.
- Urgent (NZ) staging: created and closed times are unchanged NZ times.

## #1042 Route Viewer - Overview box reloads when you click a region in it

Similar ticket, same app, no developer, no dashboard card. Logged 16 Nov 2026 (Medical prod and staging, also Urgent).

### What was seen
The first click on a region empties the Overview box and redraws it about 0.2 seconds later.

### Cause (confirmed in code)
`RoutedOperations.Client/src/components/route-viewer/RvOverviewBox.tsx:45-55`. The query key includes `(regionIds ?? []).join(',')` and the fetch passes `regionIds`. A row click calls `onRegionPick`, the parent changes its region filter, the key changes, and React Query starts a new query with no previous data. The rows vanish until the fetch returns.

### Fix
The Overview is the region picker, so it should not be filtered by the region it sets.
- Stop passing `regionIds` into the Overview query and its key. Keep `clientIds` and `speedIds`.
- Add `placeholderData: keepPreviousData` so a client or speed change does not blank the box either.
- Mark the picked region's row (bold or the selected row style) so the click has a visible result.

### Done when
- Clicking a region in the Overview changes the Region filter and the run list. The Overview rows do not disappear or move. The picked row is marked.
- No extra Overview request fires on a region click (network tab).

## Rostered agents and network partners never reach the nightly jobs (LARGEST ITEM, not a UC ticket)

Found by Steve on 2 Dec 2026. Blocks Medical go-live on 1 Feb 2027.

### What happens today
You can roster an Agent or Network Partner on a route (weekly pattern or date override). The row is saved with `TargetType` 2 or 3 and `AgentId` (`RecurringRouteService.AddRosterAsync`, table columns added by `20260602115635_RecurringRoutesExtendRosterAssignment.sql`). The tab says so itself, `RouteRosterTab.tsx:171-173`:

> Agent / NP assignments are recorded here for configuration, but are not yet materialised into jobs - prebook still resolves a courier only.

### Cause (confirmed in code)
There are five places that read the roster. All take a courier only.

| # | Reader | Where | What it does with an agent row |
|---|---|---|---|
| 1 | `uspPrebookSet` tail (nightly) | latest body `20261113110200_AvailabilityLinkedDefaultsAndBlockDefaults.sql:2073-2113` | `RosterToday` selects `rr.CourierId` only, then `SET jb.CourierID = COALESCE(rt.CourierId, r.DefaultCourierId, jb.CourierID)`. An agent row has `CourierId` NULL, so the booking gets the route's DEFAULT COURIER. The partner is skipped and the wrong driver is stamped |
| 2 | `UTL_stpFinalMileDelDispatch` | `20261113110400_FinalMileDelDispatchSwitchFirstAndPrechecks.sql` (calls `fnRouteCourierForDate` at line 119) | Result `AGENT_ROSTER`: the DEL is left unassigned and an audit row is written. Deliberate ("PART C3") |
| 3 | `WS_stpJob_Insert` (NZ booking-time route join) | `20261203180000_RouteAutoAssignLogSpeedNotRouted.sql:1290-1301` and the delivery twin below it | `COALESCE(rr.CourierId, r.DefaultCourierId)`. Same fall to the default courier |
| 4 | `UTL_stpJob_RestampScheduledRelease` | `20261203150000_RouteDriverOnDelLegOnly.sql:2659-2670` | Same `COALESCE` |
| 5 | `DD_stpJob_InsertExcelerator` (US booking, Medical uses this) | `20261127120100_OneOffRoutedSpeedJoinsRoute.sql:1058-1073` | `SET c.ucjbCourierID = rr.CourierId` from DATE rows only (`rr.RosterDate = CONVERT(date, c.ucjbDate)`). No weekday pattern, no route default, no agent |

Correction to the brief: the nightly prebook does not call `fnRouteCourierForDate`. It has its own inline copy of the rule (row 1). The function is only called by row 2.

Two more faults in the nightly tail, found while reading it. Confirm in M4:
- It looks up the roster for `@TodayDate` (the night it runs), not the job's date. Bookings with `RecurringInitialDays > 0` are for `today + RecurringInitialDays`, so they get the wrong day's roster.
- It ignores `Routes.DefaultTargetType` / `Routes.DefaultAgentId`. A route whose DEFAULT target is a partner gets nothing.

### What already exists and can be reused
- `dbo.fnRouteCourierForDate(@RouteId INT, @Date DATE)` (`20261111170500_FinalMileDelDispatchOnLastLinehaul.sql:108-140`) already returns the winning row of ANY target type: `CourierId` (filled only for `TargetType = 1`), `TargetType`, `AgentId`, `Source` (`DATE` / `WEEKDAY` / `DEFAULT`). It uses `IsActive = 1`, the route default including `DefaultAgentId`, and a weekday calculation that does not depend on `DATEFIRST`. No new function is needed.
- The booking template can hold an agent: `tucJobBooking.AgentId` (`20260526140000_AddAgentIdToTucJobBooking.sql`) and `tucJobBooking.NpAgentId`.
- The nightly materialisation already copies them to the job: `UTL_stpJobBooking_InsertSchedule` (latest `20261009164000_RouteStamp_PassJobBookingIdOnUsSchedulePath.sql:735-756`) sets `j.AgentID = jb.AgentId, j.NpAgentId = jb.NpAgentId` on the parent and its child legs when both are NULL. `UTL_stpJobBooking_InsertJob` carries the same two columns (`20260721160000_AddDimensionsTypeToInitialPhaseJobs.sql:1056`).

So the pipe from booking to job is there. Nothing puts the rostered agent INTO the booking, and the copy sets the ids only.

### How Route Viewer's assign puts an agent on jobs today
`Core/Application/Services/RouteViewer/RouteViewerAssignmentService.cs`, `AssignAsync`:
- Agent (lines 176-190): one EF update on the picked jobs plus their one-level children: `AgentId = target`, `UcjbStatus = 105` (`StatusGroundAgentAssigned`), `UcjbDispDate = now.Date`, `UcjbDispTime = now`, with `now = DateTime.UtcNow`.
- Network Partner (lines 192-212): checks `TucAgents.IsNetworkPartner`, then the same update plus `NpAgentId = target`.
- Courier: `uspRestoreJob`, then `DES_stpJob_AutoDespatchSelectedJobs` and `DES_stpJob_AutoDespatchChildJobs`.
- Unassign for Agent / NP sets status 0 and clears the ids and dispatch stamps.
- The run-level actions (`RVW_stpPreAssignRun`, `RVW_stpTransferRun`, `RVW_stpReleaseRun`) take a courier code only.

Note: the dispatch stamps are UTC. Job times are tenant wall-clock. Same class of fault as #1169; fix it in the shared proc below.

### What to build
One rule, one resolver, one writer.

**A. One writer for "agent assigned".** New proc `dbo.UTL_stpJob_AssignAgent @JobID INT, @AgentId INT, @IsNetworkPartner BIT`. Sets `AgentID`, `NpAgentId` (when `@IsNetworkPartner = 1`), `ucjbStatus = 105`, `ucjbDispDate` / `ucjbDispTime` from `dbo.UTL_GetTenantLocalDateTime()`, and clears `ucjbCourierID`. One row at a time (the tucJob triggers are not multi-row safe, per the 9 Nov D3 finding). Skips a job that is void, done, or already has a courier or agent. Exact status handling is D3.

**B. Nightly prebook.** Migration replacing the tail of `uspPrebookSet` (full body from the latest emitter, `20261113110200`, with the collision-review header):
- Replace the `RosterToday` CTE with `OUTER APPLY dbo.fnRouteCourierForDate(jb.RouteId, <job date>) f`, where job date is `CONVERT(date, jb.ucbkDate)` when `RecurringInitialDays > 0`, else `CONVERT(date, jb.ucbkNextDue)`.
- `f.TargetType = 1`: `jb.CourierID = f.CourierId`, `jb.AgentId = NULL`, `jb.NpAgentId = NULL`.
- `f.TargetType IN (2, 3)`: `jb.AgentId = f.AgentId`, `jb.NpAgentId = CASE WHEN f.TargetType = 3 THEN f.AgentId END`, `jb.CourierID = NULL`.
- No row from the function: leave the booking alone (today's behaviour).
- The booking is a template reused every night, so each branch must clear the other side. Otherwise Monday's partner stays on Tuesday's courier job. See D1.

**C. Materialisation.** In `UTL_stpJobBooking_InsertSchedule` and `UTL_stpJobBooking_InsertJob`, replace the bare `SET j.AgentID = ..., j.NpAgentId = ...` with a call to `UTL_stpJob_AssignAgent` per leg, so a prebooked job ends in the same state as a Route Viewer assign. Which legs get it is D2. M4 must check how child booking rows (`BookingParentID`, their own `RouteId`) flow, because today the parent booking's agent is copied to every child leg.

**D. Final-mile DEL dispatch.** In `UTL_stpFinalMileDelDispatch`, the `AGENT_ROSTER` branch calls `UTL_stpJob_AssignAgent` for the DEL and audits `AGENT_ASSIGNED` in the existing `tblBulkScan` row. It needs `@AgentId` read from the function (today it reads `CourierId`, `TargetType`, `Source` only).

**E. Booking-time joins.** `DD_stpJob_InsertExcelerator`, `WS_stpJob_Insert` and `UTL_stpJob_RestampScheduledRelease`: resolve through `fnRouteCourierForDate` and branch on `TargetType`. Minimum for this spec: an agent day must never fall to `Routes.DefaultCourierId`. Full agent stamping on these three paths is M7. For the Excelerator this also adds the weekday pattern and route default it lacks today; check with Steve before changing courier behaviour there (D5).

**F. Routed Operations app.**
- `RouteRosterTab.tsx:168-174`: remove the "not yet materialised" warning when B to D are live on the tenant. Reword the paragraph so it is true for all three target types.
- `RouteViewerAssignmentService.AssignAsync` Agent / NP branches: call `UTL_stpJob_AssignAgent` per job so there is one definition. This also fixes the UTC dispatch stamps. Needs `GRANT EXECUTE ON dbo.UTL_stpJob_AssignAgent` to the Routed Operations DB login (the login granted in `20260721100500_RoutedOperationsGrantRoutesWrites.sql`).
- Route Viewer: check in M4 how a route run whose jobs carry an agent and no courier is listed (`RVW_stpBulkRuns_2` groups by courier). The run must show with the partner's name.

Grants: no new table. Procs changed with `CREATE OR ALTER` keep their grants. Proc-to-proc calls need no grant. The one new grant is the EXECUTE in F.

Tenant-neutral: a tenant with no agent roster rows and no agent route defaults gets the same courier stamping as today, except the job-date fix in B (advance bookings now read the roster for their own date).

Out of scope: partner notifications and the partner portal screens; partner pay; linehaul run rosters (`Dispatch_LinehaulRunRoster`, a different table).

### Done when
- Medical staging: roster a network partner on a route for a weekday, and a different partner as a date override. After the nightly prebook, that day's jobs on the route carry the right partner (`AgentID`, `NpAgentId`), no courier, and the agreed status. Route Viewer shows the run with the partner.
- The next day, rostered to a courier, has the courier and no partner.
- A route whose default target is a partner, with no roster rows, gets the partner.
- A day rostered to an Agent (type 2) gets `AgentID` only.
- A booking with `RecurringInitialDays > 0` gets the roster of its job date.
- A final-mile DEL on a partner day is assigned to the partner when the last linehaul leg is picked up, with an `AGENT_ASSIGNED` audit row.
- Urgent staging (couriers only): nightly courier stamping is unchanged for same-day bookings.
- The Route Roster tab no longer carries the warning.

## Decisions for Steve

- **D1. Does the route roster override an agent or courier set by hand on the recurring booking?** Today the roster courier already overrides the booking's courier every night. Recommendation: yes, same for partners. The roster is the single source for a routed booking; clear the other side each night.
- **D2. Which legs of a multi-leg family get the rostered partner?** Your 3 Dec rule for couriers: the parent never gets the route driver, only the leg on that route (DEL), because the parent holds the full charge. Recommendation: same rule for partners. Each leg takes the target of its own route; the parent of a family is left alone; a single-leg job takes it. Note the 3 Dec migration says the nightly prebook is NOT yet covered by that rule for couriers either. Recommendation: fix both in M5.
- **D3. What state is a prebooked partner job in when it is created?** Route Viewer's assign sets status 105 and the dispatch date and time at once. Recommendation: the same, so "assigned to a partner" means one thing everywhere. M4 confirms what the partner portal filters on before this is locked.
- **D4. #1169, events already saved with NZ or UTC times.** Recommendation: leave them. They are test events on Medical and Cheetah; on Urgent NZ time is already right. A backfill cannot tell NZ-stamped rows from UTC-stamped closes reliably.
- **D5. Booking-time joins on the US Excelerator.** It only reads DATE roster rows today (no weekday pattern, no route default). Moving it to the shared function changes courier stamping for one-off US bookings that join a route. Recommendation: yes, do it in M7, announced in the release notes, because the Route Roster tab already tells users the weekday pattern applies.
- **D6. Ship order.** Recommendation: M1 to M3 go out in the next staging release on their own MR. The partner work (M4 to M8) is a separate MR pair (dbmigrationsv2 then routed-operations) and must be on Medical staging by mid January to leave time before 1 Feb.

## Already covered / Not included

Already covered, not re-specced:
- #1001 to #1006 and #855: `docs/KEVIN-MEDICAL-WILLCALL-ROUTE-VIEWER-FIXES-2026-11-09.md` (dbmigrationsv2 GitHub branch `docs/medical-willcall-route-viewer-fixes-2026-11-09`).
- #870, #895, #896, #897, #980, #1017, #1018 and the rest of the backlog: `docs/ROUTED-OPS-OUTSTANDING-TICKETS-2026-11-12.md` (routed-operations GitHub branch `docs/routed-ops-outstanding-tickets-2026-11-12`).
- #1134: Kevin has a spec.
- #1168 and #1169 are not in any `docs/` folder on any remote branch of routed-operations or dbmigrationsv2, and not in the memory notes.

Similar tickets not included:
- #1054 (zone group's Settings link opens the Settings dashboard): the fault is in the Settings app, not this one. Routed Operations builds the right address (`lib/settingsLinks.ts:30-39`). Settings develop (b2bb365) now has routes for `settings/driver-locations/:id` and `settings/locations/:id`; the ticket (17 Nov) predates the Driver Location Lists page. Likely already fixed. Retest on Medical staging, and check the second route block in `App.tsx:351-352` that still redirects those paths to `/settings`.
- #1067 (Bulk Import From Contact check skipped): cause not found within budget. `wizardState.ts:835-840` already marks From Contact required for both import types (since a73d368, 29 Oct), yet the ticket reproduces on 19 Nov. Something else drops the row when "Route starts from client site" is ticked. Needs its own look.
- #1111 (Bulk Import On-Demand fuel surcharge database error): SQL-side rating path, not investigated. Medical staging has no fuel surcharge row covering the dates, which is also a data fix.
- #1116 (0 job runs in Run List): prod data and `RVW_stpBulkRuns_2`, in both old and new viewers. Not investigated.
- #1100 (Route Builder Done box after send live): a small enhancement, not a bug from this round. Not investigated.

## Milestones

| Key | Title | Done when |
|---|---|---|
| M0 | Confirm causes and reply with plan | Dev has read this spec, pulled the staging log for the #1168 500, confirmed the live body of `RVW_stpCreateBulkEvent` on each tenant, and replied with a plan and dates |
| M1 | #1168 Route Roster shows active entries only | Removed overrides and cleared weekdays vanish from the tab and the preview; errors show a toast; the 500 is explained and a repeat Remove succeeds |
| M2 | #1169 Customer Services times in tenant time | Created, Closed By and reply stamps show tenant time on Medical staging from any browser zone; Urgent unchanged |
| M3 | #1042 Overview box does not blink on region click | Region click filters the page without emptying the Overview; picked row marked |
| M4 | Agents: confirm design and D1 to D3 | Dev has traced child booking rows, the partner portal filter and the Route Viewer run listing, and Steve has answered D1, D2, D3 and D5 |
| M5 | Agents: nightly prebook stamps the rostered partner | `UTL_stpJob_AssignAgent` exists; `uspPrebookSet` resolves through `fnRouteCourierForDate` for the job's date; materialised jobs carry the partner on the right legs with the agreed status |
| M6 | Agents: final-mile DEL goes to the rostered partner | `UTL_stpFinalMileDelDispatch` assigns the partner and audits `AGENT_ASSIGNED` |
| M7 | Agents: booking-time route joins honour the roster target | Excelerator, `WS_stpJob_Insert` and the release restamp never fall to the default courier on a partner day, and stamp the partner |
| M8 | Agents: app side | Route Viewer assign uses the shared proc (tenant-time stamps); Route Viewer lists partner runs; the Route Roster warning is removed |
| M9 | Released to staging and Kenneth retests | M1 to M3 on Medical staging and retested by Kenneth; M5 to M8 on Medical staging with a partner rostered on a real Medical route for a full week of nightly runs, before 1 Feb 2027 |
