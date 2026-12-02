# Route auto-assign on Urgent (NZ): why Rotorua and Taupō jobs are not reaching drivers

**For:** Jacob. Steve, 3 Dec: all of this goes to Jacob. The K items are database work (`dbmigrationsv2`) and the J items are app work; Kevin is the reviewer for the K items because he wrote the resolver and the booking-proc route stamping.
**From:** Steve, 3 Dec 2026. Analysis by Claude from Akhil's emails (1 and 2 Dec), the Urgent prod auto-assign log, the recurring-routes API and the code on `dbmigrationsv2` master and `routed-operations` develop (`eadda1d`, 2 Dec).
**Status:** Not started.

---

## 1. What Akhil reported

1. **Rotorua run** (route 1 "Waikato Outer AKL>ROT (Rotorua Run)", driver 909) and **Taupō run** (route 3 "AKL>Taupo Regional Home, Tokoroa, TeAwamutu", driver 908): jobs sat unassigned on the regional dispatch screen instead of going to the driver.
2. Test job **E1816HC** (Hamilton Afternoon Chilled) did not assign.
3. Side-by-side test, same client (HRVST), same addresses (Onehunga → Frankton → 16 Rangatira St, Taupō 3330), same day, only the speed differs:

| Job | Speed | DEL leg driver |
|---|---|---|
| E2422CH | CH | 908 ✅ |
| E2511RHD | RHD | none ❌ |
| E2527RHD | RHD | none ❌ |
| E2554RHD | RHD | none ❌ |

4. The auto-assign log shows `AssignedToRoute` with `resolvedCourierId` null, shows no leg assignments, and its time column is 13 hours off.
5. Steve: NZ and AU postcodes lose their leading zero when booked through the **bulk uploader** and the **API**, and that stops auto allocation.

---

## 2. How auto allocation works today (read from code)

Engine: `UTL_stpRouteAutoAssign_Resolve` → `UTL_stpRouteAutoAssign_ResolveOneSide` (shared by every tenant). The steps around it live in each booking proc and differ between them.

**2.1 Does it run at all**

| Booking | Runs? |
|---|---|
| One-off on a schedule speed, NZ (`WS_stpJob_Insert`, kind 5 OneOffSchedule) | Yes, gate `@FrequencyInt = 0 AND @UrgentScheduleSpeedID IS NOT NULL` |
| Recurring booking (kind 1) | At booking create; nightly uses the booking's stamped route |
| One-off on a plain Routed speed | **DD path only** (kind 6, `20261127120100`). `WS_stpJob_Insert` was deliberately left out ("same gap, separate card") |
| Speed with `tucJobType.Routed = 0` | No, no log row |

**2.2 Eligible routes:** route Active. Pickup side passes `@Direction = 1`, so only first-mile routes can claim a pickup. Delivery side uses the ladder in 2.4.

**2.3 Location match, per side:** postcode padded (NZ/AU 4 digits since `20261119093730_AuPostcodesFourDigit`). Pass 1 custom polygon (`tblBulkRunPolygon` via `tblBulkRunPolygonRoute`), pass 2 postcode list (`RouteZipcodes` → `ZipPolygon`). Nothing → `NoMatch`. **Schedules on the route play no part in this step.**

**2.4 Delivery ladder, first to resolve wins:** 1 `FM-Depot` (final-mile route whose depot is the DEL leg's origin depot), 2 `FM-Addr` (final-mile route with an address origin within `OriginRadiusM` of the pickup), 3 `Legacy` (any route by postcode or polygon, no direction filter).
**In `WS_stpJob_Insert` the depot is never passed** ("`@DeliveryOriginDepotId` is NOT set"), and routes 1 and 3 have no address origin, so on Urgent every delivery match is `Legacy`.

**2.5 Tie-breaks, only with more than one candidate:** schedule binding (any day row of the job's schedule), then the schedule window (day + time), then priority, then lowest RouteId. One candidate wins with no schedule or window check.

**2.6 Leg stamping in `WS_stpJob_Insert` (kind 5):**
- Parent + LHP + non-trunk legs get the **pickup** route, or the delivery route only when the delivery was won by `FM-Depot` / `FM-Addr`.
- DEL leg gets the delivery route, else the pickup route.
- Trunk legs (LH1..n, `LinehaulRunID`) never stamped. Existing stamps never overwritten (COALESCE).
- So **pickup `NoMatch` + delivery `Legacy` = only the DEL leg is assigned; the parent stays unassigned** (behaviour since 9 Oct).

**2.7 Driver:** `Dispatch_RouteRoster` for that date, else for that day of week, else `Routes.DefaultCourierId`. Looked up in the booking proc **after** the log row is written, which is why the log's `resolvedCourierId` is null for NZ rows.

**2.8 Live job:** stamps go on `tblBulkJob`; they reach `tucJob` only when the schedule has AutoBook on, the booking is recurring, or the push is forced.

---

## 3. What the Urgent prod data shows (read-only, 2–3 Dec)

**Route setup**

| Route | Direction | Depot | Postcodes | Polygons | Schedules |
|---|---|---|---|---|---|
| 1 Rotorua Run | 1 (first-mile) | none | 3010 3015 3410 | none | 2 (the two CNT Hamilton Chilled) |
| 3 Taupō | 2 (final-mile) | Auckland | 3330 3379 3384 3411 3420 | none | 57 (incl. one `#Disabled` CNT and a duplicate "Regional Home Deliveryy") |

The "322 / 318 stops" Akhil saw are built from the schedules, not from the postcodes, which is why it looked as if every job belonged to the route.

**Auto-assign log, 25 Nov – 3 Dec:** 5,096 rows, **every one `OneOffSchedule` / `BookingCreate`**. In the 30 Nov – 2 Dec slice, ~97 % are `NoMatch` on both sides. Of 14 jobs that matched route 1 or 3, 10 matched on the delivery side only (`Legacy`) with a pickup `NoMatch`.

**Akhil's test jobs**

| Job | tucJob / bulk id | Log rows | Result |
|---|---|---|---|
| E1816HC | 26528057 / 9798993 | **none** | 1061 Onehunga → 3214 Fairfield, Hamilton: in neither route's postcodes anyway |
| E2422CH | 26529071 / 9799185 | pickup 1061 `NoMatch`, delivery 3330 `Legacy` route 3 | DEL leg 9799186 → 908 ✅, parent unassigned (2.6) |
| E2511RHD | 26529196 / 9799254 | **none** | resolver never ran → nothing assigned (voided since) |
| E2527RHD | 26529232 / 9799266 | **none** | same (voided since) |
| E2554RHD | not found | – | job number search returns an older 6 Oct job of the same number |
| (Akhil's) 9799249 RHD | – | pickup `NoMatch`, delivery `Legacy` route 3 | DEL leg should get 908; parent stays unassigned |

So the CH vs RHD difference is **not** in the leg stamping: the RHD bookings E2511RHD and E2527RHD never reached the resolver. The likely cause is the kind-5 gate in 2.1 (the RHD booking arriving with a plain speed id rather than a schedule-encoded one, or `@FrequencyInt > 0`), but this is **not yet proven**. 9799249, also RHD, did reach it.

**Postcodes:** every log row has a 4-digit postcode, because the procs pad before matching. The log therefore cannot show the leading-zero problem. See 4.J3.

---

## 4. Changes (all Jacob; K = database, J = app)

### Database (`dbmigrationsv2`), Kevin reviews

Re-emit baselines: the latest emitter on master at build time, not any file named here.

**K1. Legacy delivery match leaves the parent unassigned (the main cause).**
`WS_stpJob_Insert`, `WS_stpBulkScheduleJob_Insert`, `UTL_stpJob_InsertFromTblBulkJob`, and the `DD_` equivalents for parity. Steve decides between (D1):
- **A (recommended):** treat a delivery match as a final-mile win when the matched route is `Direction = 2`, whatever the strategy, so the whole family (parent + LHP + DEL, never trunk legs) moves to the delivery route and driver. Keep the 9 Oct rule for `Legacy` matches on non-final-mile routes.
- **B:** pass `@DeliveryOriginDepotId` (the DEL leg's origin depot) so `FM-Depot` can fire. Needs every regional route's depot to equal the DEL leg's origin depot. Route 3 is Auckland, but its DEL legs leave from Frankton, so B alone would not fix Taupō.

**K2. RHD bookings never reach the resolver.**
Start: capture the `WS_stpJob_Insert` inputs for E2422CH (9799185) vs E2511RHD (9799254): `@SpeedID`, `@UrgentScheduleSpeedID`, `@FrequencyInt`, `@BulkRunScheduleId`. Find which gate skips the RHD booking and fix it. Expected: an RHD one-off on a Taupō schedule writes two log rows like the CH one.

**K3. Kind 6 in the NZ path.** Port the 27 Nov `DD_stpJob_InsertExcelerator` change (one-off on a plain `Routed = 1` speed calls the resolver, BookingKind 6) into `WS_stpJob_Insert`. Start: list the NZ plain speeds with `Routed = 1` on Urgent.

**K4. Recurring and nightly on Urgent write no log rows.**
5,096 log rows in eight days, none kind 1 and none from a nightly re-stamp (Medical shows `FunnelRestamp` rows each night). Akhil's first report was recurring jobs on the morning of 2 Dec. Confirm whether Urgent recurring bookings get `tucJobBooking.RouteId` at all, whether the nightly build re-resolves or only copies the stamped route, and what happens to bookings created before the route was set up or changed.

**K5. Log the outcome that matters.**
After the stamping in 2.6, write the leg result to `RouteAutoAssignLog`: leg job id, leg type (parent / LHP / DEL), route, driver id. Either new rows with `TriggerSource = 'LegStamp'`, or update `ResolvedCourierId` on the side row. Pick one and show it in J2.

**K6 (after K1–K5). One shared post-resolve proc.**
Move "when to call, which depot to pass, how to stamp legs, which driver" into one proc that `WS_` and `DD_` both call, so a fix lands for every tenant at once. Before/after comparison on staging. Steve decides timing (D2).

### App (`routed-operations`, `api`)

**J1. Auto-assign log time is 13 h off.**
`wwwroot/app/react/pages/AutoAssignLog.tsx` `formatDate()` does `new Date(iso).toISOString()`. The API returns `CreatedAtUtc` with no `Z` (e.g. `2026-12-02T01:41:55.2261174`), so the browser reads it as NZ local and subtracts 13 h. Fix at the source: `DateTime.SpecifyKind(..., Utc)` in `AutoAssignLogService` (or a JSON converter), so every consumer gets the `Z`. Check `formatDateShort` and the CSV export too.

**J2. Show leg assignments and job numbers in the log.**
Show K5's leg rows under each job, with route and driver. Show the job number beside the id: the log's `jobId` is the bulk job id, not the tucJob id, and operators search by job number.

**J3. Leading zero dropped from NZ/AU postcodes (bulk uploader and API).**
Every layer holds postcodes as `int` (`PickupJobCreateDto.FromPostCode`, `BulkJobDto`, the `api` repo's `WS_stpJob_InsertAsync` / `DD_stpJob_InsertExceleratorAsync` params), so 0627 becomes 627. The SQL resolver callers pad back, but the C# does not where an int becomes text:
- `BulkImportRatingService.cs` ~L310 and ~L396: `j.ToPostCode.ToString()` compared against text postcode lists (`activePostCodes`, `ZoneZips.Zip`). 627 ≠ 0627, so the row falls out of the active zone and pricing, and the schedule/speed it is booked on can be wrong or missing. Then the resolver gate (2.1) never fires.
- `BulkImportJobFactory.cs` ~L1557/1567: `FromZipCode` / `ToZipCode = j.FromPostCode.ToString()` unpadded.
- AU goes through the non-NZ branches (`IsNzTenant()` false), so NT 0xxx postcodes get the US handling.
- `AddressUtility.FormatPostCode` exists; give it the tenant country and use it at every int-to-text point in Bulk Import and the API.

Start: reproduce with one real job number per path (bulk uploader, API) whose postcode starts with 0. Steve to supply one if possible. Show where the 3-digit value is compared or saved. Then grep both repos for `PostCode.ToString()` / `ZipCode.ToString()`.

**J4. Make the route editor say what actually decides allocation.**
- Rename "Mapped stops" to something like "Stops on bound schedules", and show coverage (postcode and polygon count) next to it.
- Warn when a bound schedule's stops have postcodes outside the route's coverage. The 18 Nov final-mile spec's `POST /api/recurring-routes/schedules/coverage-match` can feed this.
- Show direction and depot with a short note on what they change (2.2, 2.4).

### Operations — no code (Akhil, now)

- **Route 1 (Rotorua):** add every delivery postcode the run serves (or draw a polygon). Set direction and depot to match how the run actually works. Re-test with an address inside the coverage.
- **Route 3 (Taupō):** remove the `#Disabled` CNT schedule and check the duplicate "Auckland - Taupo Regional Home Deliveryy".
- Until K1 is live, a delivery-only match assigns only the DEL leg. Allocate the parent by hand.

---

## 5a. Existing cards this touches (checked 3 Dec)

- **Kevin `kevin-oneoff-routed-speed-auto-assign-2026-11-26`** (In review): kind 6 on the DD path only; its migration says the NZ path is "a separate card". There is no such card, so K3 is new work here. Reuse Kevin's kind-6 block as the template.
- **Kevin `kevin-final-mile-route-setup-master-optional-schedule-filter-2026-11-18`** (In review): adds `POST /api/recurring-routes/schedules/coverage-match`. J4's coverage warning should call it rather than build a second one.
- **Jacob `au-postcode-padding-crisis`** (In review): the AU 5-digit padding fix. J3's AU part continues it; check what that branch already covers before changing the same code.
- Nothing else on Kevin's or Jacob's board covers K1, K2, K4, K5, J1 or J2.

## 5. Decisions for Steve

| # | Question | Recommendation |
|---|---|---|
| D1 | K1 rule for delivery-only matches | A: final-mile route (`Direction = 2`) claims the whole family |
| D2 | K6 shared post-resolve proc: now or after K1–K5 | After; scope it once K1–K5 are live |

---

## 6. Milestones

| # | Owner | Milestone | Done when |
|---|---|---|---|
| M0 | Jacob | K2 cause found | Gate that skips E2511RHD named, with the input values |
| M1 | Jacob | J1 log time fixed | Log screen time matches the JSON UTC time for job 9799249 (02 Dec 01:41) |
| M2 | Jacob | J3 repro + fix | Bulk upload and API booking of a 0xxx postcode reach the resolver with the right postcode and schedule; tests cover NZ, AU (incl. NT 08xx) and US |
| M3 | Jacob | K1 (after D1) + K2 fix | On staging, a CH and an RHD one-off Onehunga → Taupō both put the parent and DEL leg on route 3 with 908 |
| M4 | Jacob | K3 kind 6 in NZ | One-off on an NZ `Routed = 1` plain speed writes kind 6 log rows and gets its route |
| M5 | Jacob | K4 recurring/nightly | Written answer, plus a fix if Urgent recurring jobs are not re-stamped |
| M6 | Jacob | K5 + J2 leg logging | Log page shows each leg's route and driver, with job numbers |
| M7 | Jacob | J4 route editor | Coverage, direction and the schedule-coverage warning visible on the route editor |
| M8 | Jacob | K6 shared proc (after D2) | `WS_` and `DD_` call one post-resolve proc; staging before/after diff clean |

## 7. References

- Akhil's emails: "Recurring route jobs not assigning to drivers – Rotorua and Taupō runs", 1 and 2 Dec 2026.
- `dbmigrationsv2`: `20261113110000_RouteBindingAppliesEveryScheduleDay` (resolver, at time of writing), `20260930170200_Feature5_2_Resolve_DeliveryLadder`, `20261117150000_UndoParkedPushGate` (`WS_stpJob_Insert` body), `20261119093730_AuPostcodesFourDigit`, `20261127120100_OneOffRoutedSpeedJoinsRoute`.
- Related specs: one-off routed speed auto-assign (Kevin, 26 Nov), final-mile route setup (Kevin, 18 Nov).
