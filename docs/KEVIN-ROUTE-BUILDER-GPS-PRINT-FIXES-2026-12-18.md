# Route Builder: Fix GPS map goes blank + old print link + estimated delivery window + pickups + status colours + Route Viewer look (Kevin, URGENT)

**Date:** 18 Dec 2026 (rev 2: Part 3 estimated delivery window; rev 3: Part 4 pickups in Route Builder; rev 4: Part 5 status colours; rev 5: Part 6 same job list + detail look as Route Viewer; rev 6: Part 3 stop time from the rate's included wait time)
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
- **Correction (rev 6): the per-service time already exists, in rating.** The `ExtraCharges` card on each rate (client + service) has `WaitTimeIncluded` (free minutes at the stop), `WaitTimePeriod`, `WaitTimeExcess`, a driver wait rate and `ApplyWaitTimeFuel`. Since `20260728161222_DeliveryWaitTime` it is worked out separately for pickup and delivery (`UTL_fncJob_ExtraRate` @PickupWaitTime / @DeliveryWaitTime) at re-rating, from the driver's app timer. Route Builder doesn't read it. (`tucJobType.Minutes` is the booking lead time, not time on site.)
- The only "dynamic" window today is the recipient window (Garry's spec, `garry/recipient-delivery-window-navigate`). The driver app works it out when the driver taps Navigate: drive time plus 2 min per drop, with ± minutes per client speed. That is at run time on the phone. It is not shown in Route Builder and does not use service type.

### Requirements
**R1 - Service time per service type: use the rate's included wait time (Steve, 18 Dec).**
The service times Cheetah gives us (Dallin is filling in a sheet: Basic 7, Basic Plus 10, Threshold 15, White Glove 30, to confirm) are loaded **once**, as `WaitTimeIncluded` on the rate's extra charge for each client + service. That one number drives **both**:
- the free time before waiting time is charged (existing rating, unchanged), **and**
- the planned time at each stop in the Route Builder ETA (this spec).

So:
- **No new `StopMinutes` column.** For each stop, read `WaitTimeIncluded` from the extra charge on the rate the job is rated on (client + service + vehicle). Use the pickup or delivery value to match the stop type (Part 4). Return it on the bulk job DTO so the client doesn't re-rate.
- **Fallback** when the rate has no extra charge or `WaitTimeIncluded` is null/0: a tenant default in `tblSetting` (suggest `DefaultStopMinutes` = 5). This is the only new setting. Run `dfrnt-db-grants-check` for it.
- For Summit Homes appliance installs, if Cheetah says the time is per appliance, add the appliance add-on minutes. Kevin to say at M5 whether add-ons carry minutes today; if not, use the stop value.
- Loading Cheetah's values onto their rates is a set-up task (Steve / Kerran), not Kevin's.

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
| D1 | Where does the stop time come from? | **Decided 18 Dec (Steve): the rate's extra-charge `WaitTimeIncluded` per client + service; one number for ETA and billing. Tenant default only as a fallback.** |
| D2 | Window width | Client-speed early/late if set, else ±60 min |
| D3 | Show the estimate to customers? | Staff only in this spec; customer-facing comms stay with Garry's recipient window |

---

## Part 4: Pickups show in Route Builder

### What Dallin needs
Home delivery runs include **pickups**, mostly EFW returns: the driver collects from the customer's home and brings it back to the depot. Dallin needs to see these stops on the Route Builder map as pickups, at the customer's address, so he can:
- place them in the run without overloading the truck (pickups late in the run, after deliveries free up space), and
- include them in the sequence and the ETA (Part 3).

Steve: pickups currently don't show in Route Builder at all.

### What happens today (develop 5103c67)
`components/cockpit/GoogleMap.tsx`, pin builder (~L485-520):
- Plots **one pin per job, at `deliveryLatitude/Longitude` only**. The comment at ~L251 says so: "One marker per job: the delivery-side pin".
- A row with no delivery coordinates (pickup-only) is **skipped**: `if (dropLat == null || dropLng == null) return;`. So pickup-only jobs never appear on the map.
- A home pickup whose delivery is the depot is plotted **at the depot**, not at the customer's home. Every return stacks on the warehouse pin.
- `Pin['kind']` already has `'pickup'` and `makeIcon` already colours it `#43C7F4` (blue), but nothing in Route Builder ever sets `kind = 'pickup'`. Only the right-click menu reads it.

Route Viewer already does this correctly. `RvMapBox.tsx` (~L195-235) pushes a pickup pin from `pickUpLatitude/Longitude` and a delivery pin from `toLat/deliveryLatitude`. `lib/runViewerViewMode.ts` classifies a row as `pickup` / `delivery` / `both` from which coordinates it has.

### Requirements
**R1 - Classify each Route Builder stop.** Reuse the `runViewerViewMode` logic (from/to coordinates) and add one rule. A job is a **pickup stop** when:
- it has pickup coordinates and no delivery coordinates, **or**
- its delivery address is the run's depot / start location (within ~150 m, or the same depot `LocationId`).

Everything else is a **delivery stop**. A job with both a real pickup and a real delivery away from the depot (pick up at A, deliver to B on the same run) is **both**: two pins.

D4: confirm the classification rule. Kevin may know of a job flag that already marks returns/pickups; if so, use that first.

**R2 - Plot them.**
- Pickup stops plot at the **pickup address** with the blue pickup pin, with a "P" in the pin if it fits the icon.
- Delivery stops keep today's pins.
- Use the same colours as Route Viewer (blue pickup, green/red delivery) so dispatchers learn one legend.
- Unassigned pickups stay grey like other unassigned pins, but carry the "P" so Dallin can tell them apart.
- Add a small legend on the map.

**R3 - Jobs list and ZIP groups.**
- The jobs list shows a Pickup / Delivery column (or icon).
- Group by ZIP uses the stop's address: the pickup ZIP for pickups, not the depot ZIP.

**R4 - Sequencing.**
- Optimize Sequence uses each stop's own coordinates (pickup address for pickup stops).
- For "both" jobs, the pickup must come before its delivery. HERE `findsequence2` supports per-waypoint constraints. Otherwise enforce it after sequencing.
- Part 3 ETAs use the same stop coordinates and service time.

**R5 - Push live unchanged.** When the run goes live, the driver gets the pickup as a pickup, as Route Viewer already shows it. No change to the live job's addresses.

### Tests (Part 4)
13. An EFW-style return (customer home → depot) shows as a blue "P" pin at the customer's home, not at the depot.
14. A pickup-only row (no delivery coordinates) appears on the map and in the jobs list.
15. Group by ZIP puts the return under the customer's ZIP.
16. Add 2 pickups and 5 deliveries to a run and optimise. Every stop is sequenced at its own address. A "both" job's pickup comes before its delivery.
17. Push live. Route Viewer shows the same pickups in blue.

---

## Part 5: Colour pins by job status

### What Dallin needs
Home delivery orders arrive by API **before the freight is on Cheetah's dock**. They come by LTL or wait at the airport. Dallin plans ahead with them, but must only schedule freight that has arrived. He also needs to see at a glance which orders the customer has confirmed. In DispatchTrack:
- a red diamond means scheduled for the selected date;
- a black diamond means scheduled for another date.

Dallin asked for the same idea in Route Builder:
- **not on dock**: grey or black;
- **on dock**: green;
- **not scheduled / not confirmed** should look different from **scheduled**.

Maria wants the same view, so she can answer "is my order on the dock?" calls.

Steve noted the driver app already colours jobs by status. Route Builder should follow the same idea.

### What happens today (develop 5103c67)
- Route Builder pin colour comes only from run membership (`GoogleMap.tsx` ~L495-507):
  - grey = unassigned;
  - orange = in the selected run;
  - palette colour = another selected run;
  - red = in another run.
- `jobStatus` and `onHold` are on `BulkJob` (`types/index.ts` L55, L83), but the map ignores them.
- There is no "docked" field on the bulk job. In-depot scans exist (Scan Manager), but Route Builder doesn't read them.
- No colour is stored per status (`tucJobStatus` has no colour column on master). The app's colours live in the app.

### Requirements
**R1 - Pin fill = job state; pin marker = run.**
Keep run membership visible: the sequence number, plus a run-colour ring or outline. Colour the **fill** by the job's state:

| State | Rule | Colour |
|---|---|---|
| Not on dock | No in-depot scan and not marked docked | Grey / black |
| On dock, not scheduled | Docked; no confirmed date with the customer | Amber |
| On dock, scheduled for the selected date | Docked; confirmed date = the date being viewed | Green |
| Scheduled for another date | Confirmed date ≠ the date being viewed (shows when a date range is on) | Dark green outline / black diamond style |
| On hold | `onHold = 1` | Hatched or grey with an "H" |
| Pickup (Part 4) | Pickup stop | Blue, with the state as a ring |

D5: final colours. Keep them the same as the driver app where the states overlap.

**R2 - Docked state.**
A job is "on dock" when **any** of its pieces has an in-depot scan, **or** a dispatcher marks it docked by hand (right-click → Mark on dock / Mark not on dock).
- Show "x of y pieces on dock" in the job detail.
- Read the scans from the same source Scan Manager uses.

D6: partly docked (some pieces scanned) shows as amber "part docked", not green.

**R3 - Scheduled / confirmed state.**
- Add a "Confirmed with customer" flag on the bulk job, with a date. Dallin ticks it after the customer confirms on the phone.
- Jobs that arrive with a customer-confirmed date (EFW returns) come in already confirmed.
- Unconfirmed jobs can be added to a run but show as unconfirmed, so Dallin can call them or drop them.

**R4 - Legend and filter.**
- A small legend on the map.
- Filter chips: Not on dock / On dock / Confirmed / Unconfirmed / On hold. Example: Dallin shows only "on dock, unconfirmed" to work his call list.

**R5 - Same colours in the jobs list.** Put a status dot in the jobs list row and in the job detail, so the list and the map match.

### Tests (Part 5)
18. A job with no scans shows grey on the map and in the list.
19. Scan one piece in-depot (or Mark on dock). The pin turns amber ("part docked" if not all pieces are scanned) without a page refresh, or on the next refresh cycle.
20. Tick Confirmed with customer for the viewed date. The pin turns green.
21. An on-hold job shows the on-hold style.
22. The filter "On dock, unconfirmed" shows only those pins and rows.
23. The run sequence number and run outline are still visible on coloured pins.

### Decisions for Steve (Part 5)
| # | Question | Recommendation |
|---|---|---|
| D5 | Colours | As in the R1 table; match the driver app where the states overlap |
| D6 | Partly docked | Amber "part docked" until all pieces are scanned |
| D7 | Where "Confirmed with customer" lives | A flag + date on the bulk job, carried to the live job when the run is pushed live |

---

## Part 6: Route Builder uses the same job list and job detail as Route Viewer

### Steve's rule
Reuse **the same job list columns and the same modal/detail look as Route Viewer** in Route Builder. A dispatcher moving between the two pages sees one design.

### What happens today (develop 5103c67)
| | Route Builder (`components/cockpit`) | Route Viewer (`pages/route-viewer`, `components/route-viewer`) |
|---|---|---|
| Jobs list | `JobsList.tsx`: Client, Job #, D Date, R Time, To, Suburb, ZIP, Courier, Speed, Run | `RunViewer.tsx` run jobs grid (~L900): Status, Client, Job #, D Date, R Time, Address, City, Agent/NP, Courier, Speed; sortable, with show-cancelled / show-multibox toggles |
| Job detail | `JobDetail.tsx` + its own CSS | `RvJobDetail.tsx` + `EditableInfoRow` |
| GPS modal | `FixGpsModal.tsx` (Mantine modal, search + right-click pin) | `RvGpsEditModal.tsx` |

The columns, labels, styling and the GPS modal all differ.

### Requirements
- **R1 - One jobs table component.** Extract the Route Viewer run jobs grid into a shared component (e.g. `components/common/jobs-table/JobsTable.tsx`) with a column registry (id, label, accessor, width, sortable). Route Builder and Route Viewer both use it.
  - Route Builder keeps what it needs on top: drag-to-run, multi-select, ZIP grouping.
  - Labels match: "Address" / "City" (not "To" / "Suburb"); ZIP/postcode by tenant country.
  - Route Builder adds **Run** and **Pickup/Delivery** (Part 4) and the **status dot** (Part 5) as registry columns. Route Viewer gets the status dot too.
- **R2 - One job detail.** Route Builder's detail pane uses `RvJobDetail` (or a shared base of it) with `EditableInfoRow`. Route Builder-only actions (Fix GPS, Print, Send) sit in the same header icon style.
- **R3 - One GPS modal.** Use one GPS modal on both pages.
  - Options: switch Route Builder to `RvGpsEditModal`, or make `FixGpsModal` the shared one once Part 1 is fixed. Keep the HERE address search and the job's current pin on open.
  - Switching to `RvGpsEditModal` may also be the quickest fix for Part 1. Kevin's call.
- **R4 - Same modal shell.** Every Route Builder modal (build config, send selected, move date, GPS) uses the common `components/common/Modal` with the same sizes and footer buttons as Route Viewer.
- **R5 - Column editing is Jacob's.** The shared table's column registry is what Jacob's column-editing spec plugs into (reorder, hide, width inside widgets). Build R1 so each column has a stable `id`, and accept an ordered/hidden list as props. **Kevin does R1 first. Jacob builds on it.**

### Tests (Part 6)
24. The Route Builder and Route Viewer job lists show the same columns, labels, fonts and row height. Route Builder adds Run and Pickup/Delivery.
25. Job detail looks the same on both pages; Route Builder actions still work.
26. Fix GPS opens the same modal on both pages; Part 1 tests still pass.
27. Sorting and the show-cancelled toggle work in Route Builder too.

---

## Out of scope (logged from the same session, not in this spec)
- Reorder, hide and resize columns inside the widgets (Maria: run, driver, status first). This is Jacob's spec; it plugs into Part 6 R1.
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
| M6 | Service time + run start | Stop minutes read from the rate's `WaitTimeIncluded` (pickup/delivery), tenant default fallback + grants; run start time editable |
| M7 | ETA calculation + display | Per-stop ETA and window recalculate on every run change; shown in the Route Builder run list, job detail and Route Viewer; out-of-window flag |
| M8 | Staging + prod (Part 3) | Tests 7-12 pass on Cheetah staging; released; Dallin uses the windows on his confirmation calls |
| M9 | Part 4 classification agreed | Kevin confirms how a pickup stop is identified (D4): job flag, or coordinates + depot match |
| M10 | Pickups plotted + sequenced | Blue "P" pins at the pickup address, Pickup/Delivery in the jobs list, ZIP grouping by stop address, optimise uses stop coordinates, pickup-before-delivery for "both" jobs |
| M11 | Staging + prod (Part 4) | Tests 13-17 pass on Cheetah staging; released; Dallin sees EFW returns on the map |
| M12 | Part 5 design reply | Kevin confirms the docked source (in-depot scans), where Confirmed with customer is stored, D5-D7 agreed |
| M13 | Status colours + docked + confirmed | Pins and list coloured by state, run marker kept, Mark on dock / Confirmed actions, legend + filter chips |
| M14 | Staging + prod (Part 5) | Tests 18-23 pass on Cheetah staging; released; Dallin and Maria use it |
| M15 | Shared jobs table (Part 6 R1) | One JobsTable with a column registry and stable column ids used by both pages; Jacob told it's ready |
| M16 | Shared job detail + GPS modal + modal shell | R2-R4 done; tests 24-27 pass on staging |
