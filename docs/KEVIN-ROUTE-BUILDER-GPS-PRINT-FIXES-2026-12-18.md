# Route Builder: Fix GPS map goes blank + old print link + estimated delivery window (Kevin, URGENT)

**Date:** 18 Dec 2026 (rev 2, same day: Part 3 estimated delivery window added)
**Owner:** Kevin
**Raised by:** Steve, from the Cheetah Route Builder session with Dallin (Cheetah dispatch), 18 Dec 2026 9am NZT
**Tenant affected:** Cheetah (home delivery go-live waits on this). Applies to all tenants.
**Baseline:** routed-operations `develop` at 5103c67 (GitLab, 17 Dec 2026 20:59 UTC)

Two bugs Dallin found while building runs in Route Builder, plus one feature he needs. The bugs are small. Bug 1 blocks Cheetah's home delivery go-live: Dallin needs to fix pin positions on new-build addresses every day. Part 3 (estimated delivery window) is what Dallin needs to give customers a time window when he calls to confirm. Do Parts 1-2 first.

---

## Bug 1: Fix GPS map is blank the second time it opens

### What happens
1. In Route Builder, open a job and click **Fix GPS** (job detail header icon, or the right-click "Fix GPS" / address-row "Update GPS" shortcut).
2. The map shows. Move the pin and **Apply to Delivery**, or just close the modal without changing anything.
3. Open Fix GPS again, on the same job or a different one.
4. The map area is **blank**. No tiles and no pin. The search box still works, but nothing renders.
5. A browser refresh (F5) fixes it for **one** more open.

Dallin reproduced it several times, with and without saving.

### Likely cause (to confirm in M0)
`RoutedOperations.Client/src/components/cockpit/FixGpsModal.tsx`:

- The map is built in the effect at about lines 95-151, with deps `[open, ready]`. The effect returns early if `mapContainerRef.current` is null.
- `ready` is set to `true` on the first open (effect at lines 81-91) and **never reset**. The modal stays mounted in `CockpitPage.tsx:2004` with `open={gpsFixJob != null}`.
- **First open:** `open` flips to true, so the effect runs. `ready` then flips false to true, so the effect runs again. By the second run the Mantine modal body (portal + transition) has mounted, `mapContainerRef.current` is set, and the map is built.
- **Second open:** `open` flips to true, but `ready` is already true. The effect runs once, on the commit where `open` changed. The Mantine portal/transition has not mounted the body yet, so `mapContainerRef.current` is still null and the effect returns early. Nothing in the deps changes after that, so the effect never re-runs and the map is never built. The marker effect (`[candidate]`) also returns early because `mapRef.current` is null. That is why search results don't show either.
- A refresh resets `ready` to false, so the next open behaves like a first open. This matches what Dallin saw.

### Fix (suggested; Kevin's call on the approach)
Build the map when the container element actually exists, not when `open` changes. Either:
- **(a)** use a callback ref (`ref={setContainerEl}` with state) and add the element to the init effect's deps; or
- **(b)** reset `ready` to false on close and rebuild after the modal's `onTransitionEnd` / Mantine `transitionProps.onEntered`; or
- **(c)** pass `keepMounted` so the container survives between opens, and re-centre the existing map on each open instead of rebuilding.

Option (a) is the smallest change and doesn't depend on Mantine transition timing.

Whichever option is used:
- On every open, the map centres on the job's current pin for the chosen leg, not the tenant centre at zoom 3. Today, before a search, the map opens at `tenantMapCentre` zoom 3 with no pin. Dallin had to search before he could see where the pin was. Seed `candidate` from the job's current lat/lng for the leg when one exists.
- After **Apply to Delivery** (or Pickup), the Route Builder map pin moves to the new position without a page refresh. `loadJobsAndRuns()` already runs after save; confirm the pin redraws.

### Also check
- `components/route-viewer/RvGpsEditModal.tsx` (Route Viewer's GPS edit) uses a similar `mapRef.current` guard. Confirm it doesn't have the same problem when opened twice.
- `FixGpsModal.test.tsx`: add a test that opens, closes and re-opens the modal and checks that `google.maps.Map` is constructed against a non-null container on the second open.

---

## Bug 2: a print link opens the old print manager

### What happens
While looking at a live job (opened from the job number at the top of the job detail), Dallin clicked **Print**. It opened the **old print manager** page (legacy form, "Payable side consideration: None"), which is not usable for Cheetah. The new **Print Manager** in Routed Operations (`/route-viewer/print`) is the right place. That is where he printed the 4x6 label, which looked good.

### What we know from the code
The two print buttons inside Routed Ops are fine:
- Route Builder job detail Print → `CockpitPage.handlePrintJobLabel` → `printBulkJobLabelPdf` (new label PDF).
- Route Viewer job detail Print → `RunViewer.doPrintJobReport` → new label PDFs.

So the old print link is on a page **reached from** Routed Ops. Most likely it is the page opened by the job number / "Open Track-It link" (`RvJobDetail.tsx:236-244`, `job.trackingLink`), or a Dispatch job page linked from the job number. Steve's notes from the call: the page showed a map with the pickup in green and the delivery in red, then a print option that led to the legacy print form.

### Fix
1. **M0:** find the exact link. Open a Cheetah live route job in Route Viewer, click the job number, then Print, and note the URL. Check the CloudWatch logs or the browser history from Dallin's session if needed.
2. Point that print action at the new Print Manager with the job pre-selected: `/route-viewer/print` with the job's run date and job id in the query, or straight to the single-job label PDF, as Route Viewer does.
3. If the link lives in another app (Dispatch / Track-It), change the link there and note which repo in the MR.
4. No page reached from Routed Ops sends the user to the legacy print manager.

---

## Part 3: Estimated delivery window per stop

### What Dallin needs
Once a run is built and sequenced, every stop shows an **estimated arrival time and delivery window**, worked out from:
- the run's start time (leaving the depot),
- drive time between stops, and
- **service (stop) time for each stop's service type**, so a long stop pushes out every stop after it.

Cheetah's service times (from their DispatchTrack settings, shown in the session; Dallin to confirm Basic):

| Service type | Service time included |
|---|---|
| Basic | 7 min (Dallin also said 10; to confirm) |
| Basic Plus | 10 min |
| Threshold | 15 min |
| White Glove | 30 min |

Example from Dallin: a White Glove stop at 9:00 with 30 minutes on site and 20 minutes' drive means the next stop's window starts no earlier than 9:50.

Dallin calls each customer to confirm before a run goes out. He needs this window on screen when he calls.

### What happens today (develop 5103c67)
- Every job in Route Builder shows the same 7 AM ready time and the same static pickup window. `JobDetail.tsx:129` shows `scheduleWindowStart/End`, which is the **booked schedule window**, not an estimate.
- **Optimize Sequence returns stop order only, no times.**
  - `RouteOptimizationService` (RouteSavvy, `OptimizeType = "distance"`) sends `Departure = DateTime.Now`, not the run's start.
  - `HereMapService.SequenceTypedAsync` (HERE `findsequence2`) gets leg times back in `interconnections[].time` and the total in `results[0].time`, but only the total is surfaced (`TotalMinutes`). No per-stop arrival is kept.
  - Neither call sends a service time per stop.
- **There is no per-service-type stop time anywhere.** There's no column on `tucJobType` or `tblClientAvailableSpeed`, and nothing on master (`dbmigrationsv2` 5d4b9c5). `tucJobType.Minutes` is the booking lead time, not time on site.
- The only "dynamic" window today is the recipient window (Garry's spec, `garry/recipient-delivery-window-navigate`). The driver app works it out when the driver taps Navigate: drive time plus 2 min per drop, with ± minutes per client speed. That is at run time on the phone. It is not shown in Route Builder and does not use service type.

### Requirements
**R1 - Service time per service type.**
- Add a nullable `StopMinutes` (int) to `tucJobType`.
- Fallback when it's blank: a tenant default in `tblSetting` (suggest `DefaultStopMinutes` = 5).
- Set it in Settings on the service (speed) form. This is Kerran's Settings area (`dfrntdrive_configurator`), so agree with him who adds the field (D1).
- Run `dfrnt-db-grants-check` for the new column and setting.
- Load Cheetah's values once the field exists.

**R2 - Run start time.**
- The run has a start time (depot departure).
- Default: the earliest ready time on the run's jobs, else 07:00 tenant local.
- The dispatcher can edit it on the run (right-click run, Set start time).
- Store it on the run (`tblBulkRun`; add a column if none fits).

**R3 - Calculate arrival per stop.**
- When a run's stop order changes, work out each stop:
  - `arrival = previous departure + drive time`
  - `departure = arrival + stop minutes`
  - where stop minutes come from the job's service type, else the tenant default.
- "Changes" means Optimize Sequence applied, manual reorder, add/remove/transfer stop, Move Date, or start time edited.
- Drive times come from HERE.
  - Preferred: pass the run start as `departure=` and each stop's service time as `st:<seconds>` on the `findsequence2` waypoints, then read per-stop arrival from the response.
  - Otherwise, sum `interconnections[].time` plus stop minutes in code.
  - For a manual order (no re-sequence), use HERE routing for the fixed order.
- Times are in tenant local time (Cheetah = US Central). Do not use server time or NZ time.
- Fix the RouteSavvy `Departure = DateTime.Now` to use the run start too, or retire that path if HERE is the one in use (Kevin to say).

**R4 - Window from the arrival.**
- Window = arrival rounded down to 15 min, then minus the early minutes and plus the late minutes.
- Use the client-speed `TrackingEtaEarlyMinutes` / `TrackingEtaLateMinutes` from Garry's recipient-window work if they exist on the tenant. Otherwise use a tenant default (suggest 60/60).
- D2: window width.

**R5 - Show it.**
- Route Builder run list: per stop, `ETA 9:40 · 9:00-11:00`.
- Job detail: "Est. delivery window" under the booked window.
- Route Viewer: the same per stop until the driver taps Navigate. After that, the live recipient window from Garry's work takes over.
- If the estimated window falls outside the job's booked schedule window, or the run ends after a set finish time, flag the stop (amber or red) so Dallin moves it before he calls the customer.

**R6 - Store it.**
- Save the estimate on the bulk job (new `EstArrival`, `EstWindowStart`, `EstWindowEnd`, or the run-job row) so it survives a reload and is carried to the live job when the run is pushed live.
- **Do not overwrite** `DeliveryWindowStart/End` or the schedule window. Those are the booked window, and the recipient-window automation clips to them.
- D3: whether the estimate is shown to the customer (tracking page / confirmation) or kept to staff for now.

### Decisions for Steve
| # | Question | Recommendation |
|---|---|---|
| D1 | Who adds the Stop minutes field to the Settings service form? | Kerran adds the field on the form; Kevin owns the column, the calculation and the display |
| D2 | Window width | Client-speed early/late if set, else ±60 min |
| D3 | Show the estimate to customers? | Staff only in this spec; customer-facing comms stay with Garry's recipient window |

---

## Out of scope (logged from the same session, not in this spec)
- Reorder fields inside the Route Builder jobs panel (Maria: run, driver, status first).
- Pin colours by status / on dock, and pickup vs delivery pins.
- Date range (Mon-Fri) in Route Builder.
- ZIP boundary highlight when a ZIP group is clicked.
- Lasso select on the map.
- Extra-time (waiting) charges when a stop goes over its included service time. Steve is checking rating set-up separately.

Steve will decide which of these to spec next.

## Tests
1. Route Builder: Fix GPS open → close (no change) → open on another job. The map renders with that job's pin.
2. Fix GPS: open → move pin → Apply to Delivery → open again on the same job. The map renders with the new pin, and the Route Builder map pin has moved.
3. Five opens in a row with no refresh. The map renders every time.
4. Pickup leg (`defaultLeg='FromAddress'`) from the address-row shortcut: same checks.
5. Route Viewer GPS edit: open twice. The map renders both times.
6. The print path from M0 opens the new Print Manager or the label PDF, never the legacy form.
7. Part 3: run starting 07:00 with stops of Basic (7), White Glove (30) and Threshold (15).
   - Each ETA = the previous departure plus the HERE drive time.
   - The stop after the White Glove is 30 minutes later than it would be with zero service time.
8. Part 3: reorder two stops, transfer one out, and change the run start. The ETAs recalculate each time without a page refresh.
9. Part 3: a stop whose estimate falls outside its booked window is flagged.
10. Part 3: times show in US Central for Cheetah. Check with the browser set to NZ time.
11. Part 3: push the run live. The estimate is on the live job and `DeliveryWindowStart/End` is unchanged.
12. `npm run test` and the xUnit tests pass, including the new re-open test and calculation unit tests (service time, fallback default, time zone).

## Milestones

| # | Title | Done when |
|---|---|---|
| M0 | Confirm both causes | Kevin replies: the GPS cause confirmed (or corrected), and the exact URL/component of the old print link |
| M1 | Fix GPS re-open fix | The map renders on every open with no refresh; it opens on the job's current pin; re-open test added |
| M2 | Print link repointed | The print action from M0 goes to the new Print Manager / label PDF |
| M3 | Staging test (Parts 1-2) | Tests 1-6 pass on Cheetah staging; Steve or Kenneth ticks |
| M4 | Production (Parts 1-2) | Released to Cheetah prod; Dallin confirms Fix GPS works twice in a row without a refresh |
| M5 | Part 3 design reply | Kevin confirms the HERE approach (st:/departure vs summing legs), where the run start and estimates are stored, D1 agreed with Kerran |
| M6 | Service time + run start | `StopMinutes` column + tenant default + grants migration; run start time editable; Cheetah values loaded |
| M7 | ETA calculation + display | Per-stop ETA and window recalculate on every run change; shown in the Route Builder run list, job detail and Route Viewer; out-of-window flag |
| M8 | Staging + prod (Part 3) | Tests 7-12 pass on Cheetah staging; released; Dallin uses the windows on his confirmation calls |
