# Cheetah critical task: old jobs appear on a run after Assign route (UC #1101)

**For:** Kevin
**From:** Steve, 30 Nov 2026
**Status:** Not started
**Ticket:** Urgent Connection #1101 (Vincent Ho, 24 Nov 2026, status New, no developer)
**Due:** on Cheetah prod before go-live, Sun 6 Dec 2026. Assign route is the step Ruth uses every day.
**Baseline:** routed-operations `develop` e6939b9 (28 Nov), dbmigrationsv2 `master` f06e827 (29 Nov).

## What happened

Vincent recorded this on Urgent staging on 24 Nov 2026 (about 11:24 am NZ). The recording is linked on ticket #1101 and on the dash card. Times below are positions in the recording.

| Time | Step | What the screen shows |
|---|---|---|
| 0:00 to 1:25 | Route Builder | 14 Woop jobs for 24 Nov made into one run, optimised, locked, renamed `AW99`, Send to Live. |
| 1:36 | Route Viewer, date 24/11/2026, region Auckland | `AW99` is Live with 14 jobs. All 14 rows are status `D`, dated 24/11/2026, 12:00. Map shows 14 green pins in Auckland. |
| 1:36 to 1:43 | Run List, `AW99`, Assign route, Courier, `227` | Assign clicked. |
| 1:46 onwards | Same run reselected | The 14 jobs are still there, and **four more Woop rows are at the bottom of the run**. |

The four extra rows:

| Job # | Status | D Date | R Time |
|---|---|---|---|
| `WAX0054DEL` | C | blank | blank |
| `WAX0030DEL` | C | blank | blank |
| `WAX0024DEL` | C | blank | blank |
| `WAX0003DEL` | C | blank | blank |

Opening `WAX0054DEL` shows a POD time on the 4th, so these are about three weeks old. They are not part of the 14 jobs Vincent built.

Other things that changed at the same moment:

- The map gained grey pins well outside Auckland, with lines drawn from the run to them.
- The run's indicator in the Vel column went from a green dot to a red triangle.
- The Run List still showed `14 / 14` for `AW99`, so the count and the job list disagree.

## Vincent's own follow-up (ticket comment, 24 Nov)

- When he unassigned the run, it went back to normal.
- Assigning the run to other drivers looked normal.
- Assigning it back to himself (courier 227) brought the extra jobs back.
- He had completed those jobs himself in earlier testing sessions.

So the extra rows follow the courier, not the run: they look like courier 227's own old completed jobs being shown under whichever run he is assigned to. That makes item 2 under "Things to look at first" the place to start.

## What I checked

- No commit on routed-operations `develop` or dbmigrationsv2 `master` since 24 Nov mentions #1101.
- `RVW_stpBulkRunJobs` (latest body in `20261127160000`) reads a normal run with `b.bulkjobid in (select bulkjobid from tblBulkJobRun where runid = @RunID)`. On that reading the old jobs can only show if they are linked to this run, or if they come from another call. I did not find which.
- The Cheetah dispatch fixes (9229a32, 28 Nov) changed the assign path (restore, then despatch). They may change this behaviour. That is not tested.

Not checked: the staging database rows for these four jobs. I have not reproduced it.

## Things to look at first (my guesses, not findings)

1. Do the four jobs have `tblBulkJobRun` rows pointing at this run's id after the assign? If yes, which statement wrote them.
2. Were the four jobs already live on courier 227 from an earlier test? If yes, does anything in the assign or the reload pull in the courier's other live jobs.
3. Does the Route Viewer merge a second list into the run grid after an assign (pre-assigned, exceptions, siblings)?
4. The blank D Date and R Time suggest the rows have no `tblBulkJob` date, or come from a different source than the 14.

## What is wanted

- **R1.** After Assign route (and Re-assign, Transfer, Pre-assign) on a normal run, the run shows only its own jobs. No job from another day or another run is added to it, on screen or in the data.
- **R2.** The Run List count, the job grid and the map agree for the run after the action.
- **R3.** The same holds on a CAPS route run (RunId < 0) on a US tenant, since that is the Cheetah case.
- **R4.** If the cause is bad data rather than code (stale links from old staging tests), say so, and give a SELECT that finds the same pattern so Garry can run it on each prod tenant.

## Tests

1. Reproduce on Urgent staging with courier 227 before changing anything, and record what the four jobs are linked to.
2. Normal run, 14 jobs, Assign route to a courier who has older unfinished jobs: grid shows 14, count shows 14, map shows 14 pins.
3. Same with Re-assign to a second courier, then Unassign.
4. CAPS route run on US staging: Pre-assign, then Re-assign: no extra rows.
5. A courier with no older jobs: unchanged behaviour.

## Not in this spec

- **#1100** (same recording, 1:06 to 1:11): Vincent wants a "Done" box after Send to Live. Today there is a toast ("Dispatched N job assignment(s)") and the lists empty. Still open.
- **#1116**: runs with 0 jobs in the Run List, old RunViewer and Routed Ops, Urgent prod. Still open.
- **#323** (multi-selected run assigning) and **#816** (Re-assign and Unassign on pre-assigned runs): #816 looks covered by the 28 Nov route-run actions. #323 needs a retest.

## Milestones

| # | Milestone | Done when |
|---|---|---|
| M0 | Reproduce and find the cause | The four jobs' links are explained, and it is clear whether this is code or data. Post the finding in the channel. |
| M1 | Fix (R1, R2) | A normal run shows only its own jobs after every assign action. Tests 2, 3 and 5 pass. |
| M2 | Route runs (R3) | Test 4 passes on US staging. |
| M3 | Data check (R4) | If data is involved, the SELECT is handed to Steve for Garry. |
| M4 | On staging, Vincent retests | Vincent confirms on Urgent staging and #1101 moves to Testing (Staging). |
| M5 | On Cheetah prod | Released before Sun 6 Dec 2026. |
