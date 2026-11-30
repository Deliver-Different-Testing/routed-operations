# Route Viewer: Linehaul jobs return a 500 ("required column 'AgentType'")

**For:** Kevin
**From:** Steve, 1 Dec 2026
**Status:** Not started
**Due:** not set. It sits behind the two Cheetah critical items (US bulk import, due Thu 3 Dec, and UC #1101) unless Steve says otherwise.
**Baseline:** routed-operations `master` d187693 (released 30 Nov), dbmigrationsv2 `master` 81c2c6b (30 Nov).
**Scope:** routed-operations only. No migration expected.

## What happened

On Medical prod on 1 Dec 2026 (9:24am to 9:27am NZ), opening Linehaul in Route Viewer failed. The Routed Ops prod log shows 12 of these in three minutes:

```
HTTP GET /api/runviewer/jobs/linehaul responded 500
System.InvalidOperationException: The required column 'AgentType' was not present in the results of a 'FromSql' operation.
```

This is a different fault from the `fnJob_IsRouteMaster` permission error of the same morning. That one is with Kerran and Garry.

## Cause (from reading the code, not reproduced)

`RouteViewerJobService.GetLinehaulJobsAsync` reads the procedure straight into the wide job DTO:

```csharp
Context.Database.SqlQueryRaw<BulkJobDto>(@"EXEC dbo.RVW_stpLinehaulJobs ...")
```

EF needs every property of the target type to be a column in the result. `BulkJobDto` has 83 properties. The latest `RVW_stpLinehaulJobs` (dbmigrationsv2 `20260701120300`) returns about 46 of them. A text comparison finds 37 that the procedure does not return, including `AgentType`, `BookDate`, `BulkRunId`, `ClientNotes`, `MultiBox`, `RegionId`, the six scan flags, the pickup and delivery window columns, and the new `IsRouteMaster`. EF names the first one alphabetically, which is why the message says `AgentType`.

No script in dbmigrationsv2 returns a column called `AgentType` at all, so no procedure can satisfy `BulkJobDto` as it stands.

`GetBulkRunJobsAsync` already solves this for `RVW_stpBulkRunJobs`: it reads into a per-procedure row (`RawBulkRunJobRow`) and maps that to `BulkJobDto` with the missing fields defaulted. Its comment says why ("EF SqlQueryRaw is strict about column-shape"). The Linehaul path was never given the same treatment.

## Is it new?

Probably not. `AgentType` has been on `BulkJobDto` since the 10 Aug commit, and the Linehaul procedure has not changed since 1 Jul. The 30 Nov release added `IsRouteMaster` to the DTO, which is one more missing column but not the one in the error. **Confirmed older (added 1 Dec):** the Urgent prod log has the same `AgentType` error 4 times on 19 Nov (2:08 UTC), eleven days before the release. The 14-day scan covered Medical, Urgent, Cheetah and Crisis; OTG and Crossroads did not complete.

## Other calls with the same shape (to check, not confirmed broken)

Two more methods in `RouteViewerJobService` read a procedure straight into `BulkJobDto`:

| Method | Procedure | Endpoint |
|---|---|---|
| `GetPrintJobChildrenAsync` | `RVW_stpPrintJobChildren` | Print Manager child rows |
| `GetJobSearchDataAsync` | `RVW_stpBulkJobSearchData` | `GET /api/runviewer/jobs/search-data` (top bar search) |

I did not compare their column lists. If either procedure returns fewer columns than `BulkJobDto` has, it fails the same way.

## Also seen in the same three minutes (not scoped here)

- `GET /api/runviewer/runs/linehaul`: 500, SQL execution timeout (once).
- `GET /api/runviewer/scans/routed`: 500 (once).

Say in M0 whether these are the same root cause, a knock-on, or separate.

## What is wanted

- **R1.** Linehaul jobs load in Route Viewer on every tenant. Read `RVW_stpLinehaulJobs` into its own row type that matches the procedure, and map it to `BulkJobDto` with the fields the procedure does not return left at their defaults, as `GetBulkRunJobsAsync` does.
- **R2.** The same check and fix for `RVW_stpPrintJobChildren` and `RVW_stpBulkJobSearchData`.
- **R3.** A guard so this cannot come back quietly: adding a property to `BulkJobDto` must not break a procedure read. Either no procedure is read straight into `BulkJobDto`, or a test fails when a row type and its procedure's columns disagree.
- **R4.** `IsRouteMaster` is set for Linehaul rows the same way as for run rows, or it is stated that Linehaul does not need it.

## Tests

1. Reproduce on staging first: open Linehaul in Route Viewer on a tenant with linehaul jobs and record the response.
2. After the fix: Linehaul jobs list loads for a depot and run name, for tenant staff and for a network partner login.
3. Print Manager child rows load.
4. Top bar search returns rows.
5. A tenant with no linehaul jobs: empty list, no error.

## Not in this spec

- The `fnJob_IsRouteMaster` permission error (Kerran for the migration, Garry for the grant on prod).
- Adding the missing columns to the procedures. If Linehaul needs any of them on screen, say which and that becomes a dbmigrationsv2 change.

## Milestones

| # | Milestone | Done when |
|---|---|---|
| M0 | Reproduce and confirm the cause | Reproduced on staging. It is stated whether Linehaul ever worked in Routed Ops, which of the two other calls fail, and whether the two extra 500s are related. Posted in the channel. |
| M1 | Linehaul jobs fixed (R1, R4) | Tests 2 and 5 pass. |
| M2 | Print children and search checked and fixed (R2) | Tests 3 and 4 pass. |
| M3 | Guard in place (R3) | A test fails if a procedure row type and `BulkJobDto` mapping drift apart. |
| M4 | On staging | Merged to develop and checked on staging. |
| M5 | On prod | Released. |
