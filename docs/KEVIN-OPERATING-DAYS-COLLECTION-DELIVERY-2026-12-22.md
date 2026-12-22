# Operating days: separate the collection job from the delivery window

**For:** Kevin
**From:** Steve, 22 December 2026
**Source:** Marcus's write-up of 22 December, "Operating days collection and delivery spec" (https://claude.ai/artifact/VwtsN9h3k6VDGe16raz62N). It has an annotated screenshot of the current tab and a working mock of the new day card. A copy of the mock is in this branch: `docs/mocks/operating-days-day-card-mock.html` (open it in a browser).
**Tickets:** UC #1149 (collection window), UC #992 (collection go-live time).
**Replaces:** Part C and milestone M6 of `KEVIN-SCHEDULES-LINEHAUL-ZONEGROUPS-COLLECTION-2026-12-09.md`. The rest of that spec stands.

## The problem in one paragraph

On the Operating days tab, **Collect from** and **Deliver by** are the two ends of the delivery window. Neither has anything to do with the collection job. **Collect by** and **Pickup time** are the only collection fields, and nothing reads them when a job is booked. The screen also refuses a normal collection time: on a day with delivery 12:00 pm to 6:00 pm, a 10:30 am Collect by is rejected because it is compared with the delivery start.

## What changed since 9 December

On 9 December Marcus answered D1 of the earlier spec with "Collect from should be the job start time", and release `63fe50b` (10 December) was built on that. Reading the booking procs shows `StartTime` is the start of the delivery window, so that answer described a field that does not exist yet. This spec reverses D1:

- `StartTime` and `EndTime` are the **delivery window** and keep that meaning. Booking, Deliver By (#1016) and the older cut-offs depend on it.
- The collection job gets its own fields, and those fields set the time on the collection job.

## What I checked (22 December)

Baselines: `routed-operations` gitlab/develop `efc8848`, `dbmigrationsv2` master `a85b3aa`. File names below are "at time of writing"; re-emit each proc from its latest emitter on master at build time.

| Claim | Where | Result |
|---|---|---|
| `StartTime` and `EndTime` are written into the job as the delivery window | `WS_stpBulkScheduleJob_Insert`: `@ScheduleName = ... ' delivery between ' + StartTime + ' and ' + EndTime` | Confirmed |
| `EndTime` becomes Deliver By on the parent and DEL leg | Both child-jobs procs, `@ScheduleDeliverBy` block | Confirmed |
| The collection (LHP) leg time ignores the schedule's collection fields | Both child-jobs procs: ready time, else pickup cut-off minutes off `@ScheduleDateTime`, else the time of booking | Confirmed |
| Collect by must be after `StartTime` | `collectWindow.ts` `collectByError`; `ScheduleService.cs` about lines 4042 to 4060 | Confirmed |
| `PickupWindowEnd` and `PickupTimeMode` are stored and shown only | `63fe50b` commit message; no proc reads them | Confirmed |
| The view `tblBulkRunSchedule` does not carry the pickup columns | `TblBulkRunScheduleDay.cs` comment | Confirmed |
| `uspScheduleConvert` does not compare the pickup columns | `63fe50b` follow-up note | Confirmed |
| New schedule form still says "Window" and has no collection fields | `NewScheduleModal.tsx` about line 651 | Confirmed |
| `ScheduleAvailabilityService` gives the day at `StartTime` as the next collection | Lines 203 to 255 | Confirmed |
| `fnScheduleForClient` falls back to `StartTime` / `EndTime` for the pickup window | `COALESCE(cl.PickupWindowStart, s.StartTime)` | Confirmed |
| September fold script filled override pickup windows from delivery times | `2026-09-22_FoldClientOverridesToDeltas.sql` lines 349 to 353 | Confirmed |
| NZ collection speed is hard-coded | `SET @PickupSpeedId = 142` in `WS_stpBulkScheduleJob_InsertChildJobs` | Confirmed |

Not checked: no bookings were run and no live data was queried. How many schedules or overrides hold values entered under the wrong labels is unknown (M0). Which field Despatch uses to mark a collection as late was not traced. The rates procs and Booking's `ReadyNowBulk` (`booking/Core/Application/Services/JobService.cs`) were located, not read.

One difference from Marcus's write-up: develop and master are not identical. Develop is 8 files ahead (recurring route work), none of it in these files.

## Part A. The day card

Each ticked day reads top to bottom in the order things happen.

| Section | Fields | Meaning |
|---|---|---|
| 1. Cut-off | Day, Time | Bookings for this run close. No change. |
| 2. Collection, type Window | Day, From, To | The collection job goes live at From and is due by To. |
| 2. Collection, type Fixed | Day, Goes live at | The collection job goes live at this time. It is due by its collection speed: a 1 hour job live at 10:30 am is due at 11:30 am. |
| 2. Collection, type On demand | No time fields | The collection job goes live when it is booked, or at the client's ready time if that is later. |
| 2. Collection, type Not set | No time fields, note "Works as it does today" | Existing behaviour. |
| 3. Delivery window | Start, End | The delivery job starts at Start and is due by End. |

- The day at the top of the card is the delivery day, as now.
- Remove the labels Collect from, Collect by, Deliver by and Pickup time from this tab.
- If the schedule books no collection leg, replace section 2 with "No collection on this schedule".
- Use the same card in the New schedule form.
- Copy Monday copies every field and moves the collection day along with each day, as it already does for the cut-off day. Schedule copy and the duplicate-row comparison carry the new fields too.

**Checks on save**

- Refuse: Window without both times, Fixed without a time, a window whose To is not after its From.
- Warn but allow: collection ending after the delivery window starts; cut-off after the collection window closes.
- Remove the check that compares collection with `StartTime`, on the screen and the server.

**Files:** `ScheduleDetailModal.tsx` (Operating days, about lines 2835 to 2885), `NewScheduleModal.tsx` (about lines 636 to 685), `collectWindow.ts`, `copyMondayToDays.ts`, `ScheduleService.cs` (about lines 4042 to 4067, plus the comments and DTO notes that call `StartTime` "Collect from"), `TblBulkRunScheduleDay.cs`.

## Part B. Database

- Add `PickupWindowStart TIME(0) NULL` and `PickupDay TINYINT NULL` to `tblBulkRunScheduleDay`. Keep `PickupWindowEnd` and `PickupTimeMode`.
- Window uses start and end. Fixed uses `PickupWindowStart` only. On demand uses neither. `PickupDay` NULL means the delivery day.
- Do not convert existing `PickupWindowEnd` values. They were entered under the wrong label and forced to be later than the delivery start. List them for Marcus to review (M0).
- A Window or Fixed row with no start time books as Not set.
- The booking procs read the view `tblBulkRunSchedule`, which does not carry the pickup columns. Add them to the view or join to the day table; your call, say which in M0.
- `uspScheduleConvert`: compare the four pickup columns when it merges duplicate weekday rows.
- Run the grants check for anything new the app login reads.

## Part C. When the collection job goes live

1. **Window and Fixed:** the later of the schedule's collection time and the client's ready time.
2. **Booked after that time but before cut-off:** it goes live straight away. A window job is still due by the window's To time.
3. **On demand:** the ready time, or now.
4. **Not set:** exactly what happens today, so no existing schedule changes until someone picks a type.

Rule 1 matters because the API stamps the current time as the ready time on a "ready now" schedule booking, and the procs let a ready time beat everything else (`IF @PickupReadyDateTime IS NOT NULL` comes first). If that order stays, every ready-now booking skips the collection window.

**Procs**

- `WS_stpBulkScheduleJob_Insert`: the parent job's first-leg time (`@FirstLegDate` / `@FirstLegTime`).
- `WS_stpBulkScheduleJob_InsertChildJobs` and `DD_stpBulkScheduleJob_InsertChildJobs`: the LHP leg's date and time.
- Write the window's To time as Deliver By on the collection leg, as #1016 did for the delivery leg. Fill the job's existing `PickupWindowStart` and `PickupWindowEnd` too; the insert trigger keeps values already set.
- Fixed due time uses the collection speed. On NZ that is the hard-coded `142`; confirm it is right, and say what the US proc uses.
- `ScheduleAvailabilityService.cs`: return the collection start as the next collection when one is set.
- Booking `ReadyNowBulk`: when a held job is released to a later run, move the collection leg to that run's collection time. This is in the booking repo; agree with Kerran who makes the change.

## Part D. After-hours fee

Base the fee on the time the collection job goes live, in the quote as well as the booking, so the quoted and charged amounts match. `fncBulkSchedule_PickupAfterHoursAmount` is already shared by the parent proc, the child procs and the quote; the change is the date and time passed in. Check `WS_stpJobType_Rates` and `WS_stpJob_Scheduler_Rates`, which price from `@DateTime`. Rating is Kerran's area, so tell him before you touch those two.

## Part E. Client overrides

- Relabel the override fields to match the day card and require the same fields for each type.
- **Check the data first.** The September fold script filled `PickupWindowStart` / `PickupWindowEnd` on overrides from each client's `StartTime` / `EndTime`, which are delivery times. Where it was run, using those values for collections sends jobs live at the wrong time. List them per tenant (M0) before Part C reads any override.
- `fnScheduleForClient`: stop falling back to `StartTime` / `EndTime` for the pickup window. Fall back to the base day's collection fields.

## Release order

My recommendation is two releases, because Part C changes job times on every tenant and Part A does not.

1. **First (small):** relabel `StartTime` / `EndTime` as Delivery window Start and End, and remove the Collect by check. That clears #1149's false error. Hide Collect by and Pickup time in this release so nobody enters more values that do nothing.
2. **Second:** Parts A to E together. The collection fields appear on screen only in the release where the procs read them. Both earlier attempts saved and reopened correctly without changing a single collection job; do not ship a third.

Migration goes to every tenant before the app, as with `20261210180000`.

## Decisions (assumed; Marcus to confirm)

| # | Question | Assumed answer |
|---|---|---|
| D1 | Should collection have its own day, like cut-off? | Yes, defaulting to the delivery day. The #992 example (live from 2:00 pm, delivered 8:00 am next day) cannot be set up without it. |
| D2 | Does On demand mean live when booked, or at the ready time if later? | Yes. |
| D3 | Goods ready after the window's To time? | The booking page does not offer that run. |
| D4 | Do the new collection settings replace Pickup cut-off minutes (Advanced)? | Yes once a type is picked; it keeps working for schedules with none. |

## Done when

| Set up | Do this | Expect |
|---|---|---|
| Tuesday: cut-off 10:30 am, Fixed 10:30 am, delivery 12:00 pm to 6:00 pm | Save, then book at 9:00 am, ready now | It saves. The collection job goes live at 10:30 am. The delivery job starts at 12:00 pm and is due by 6:00 pm. |
| Monday: cut-off 11:00 am, Window 10:30 am to 11:30 am | Book one job at 8:00 am and one at 9:45 am, both ready now | Both collection jobs go live at 10:30 am and are due by 11:30 am. |
| Same Monday schedule | Book at 10:45 am, ready now | The collection job goes live at 10:45 am and is due by 11:30 am. |
| Thursday: cut-off Wed 1:00 pm, Window Wed 2:00 pm to 4:00 pm, delivery from 8:00 am | Book Wednesday at 11:00 am | Collection goes live Wednesday 2:00 pm. Delivery starts Thursday 8:00 am. |
| Weekday schedule with a daytime collection | Quote and book on Sunday | No after-hours collection fee in either. |
| Existing schedule with no type set | Open, save unchanged, then book | Same job times and price as before the release. |
| Schedule with no collection leg | Open Operating days | Cut-off and delivery window only. |

Test the job times, not only the screen. Include a recurring booking, a held job that is later released, one NZ tenant and one US tenant.

## Milestones

| # | Milestone | Done when |
|---|---|---|
| M0 | Read, confirm, count | You have confirmed the findings table, listed per tenant the day rows with `PickupWindowEnd` or `PickupTimeMode` set and the overrides with pickup window values, said how the procs will read the new columns (view or join), and replied with an estimate and any change to D1 to D4. |
| M1 | First release: labels and check | Delivery window Start / End labels on both forms; Collect by check gone on screen and server; Collect by and Pickup time hidden. The Tuesday day in the screenshot saves. |
| M2 | Migration | `PickupWindowStart` and `PickupDay` added; procs can read all four pickup columns; `uspScheduleConvert` compares them; grants checked. |
| M3 | Day card | Cut-off, Collection, Delivery window card in the schedule and New schedule forms; save checks and warnings; Copy Monday, schedule copy and duplicate-row comparison carry the new fields; no-collection state. |
| M4 | Collection job times | Parent first-leg time and LHP leg in the WS and DD procs follow Part C rules 1 to 4; collection leg Deliver By and pickup window filled; availability service returns the collection start. |
| M5 | After-hours fee | Quote and booking both price from the go-live time and match. |
| M6 | Client overrides | Override fields relabelled; fold-script values reviewed with Marcus; `fnScheduleForClient` fallback fixed. |
| M7 | Held and recurring | A held job released to a later run moves its collection leg; a recurring booking follows the same rules. |
| M8 | Tested on staging | Every row of Done when passes on one NZ and one US tenant, job times read from the jobs. |
| M9 | Released | Migration on every tenant, then the app; Marcus has set up the #992 example on Urgent. |
