# Schedules NEW: Linehaul tab tidy-up, zone groups off depots, collection window

**For:** Kevin
**Date:** 9 December 2026
**Revision 2, 9 December:** Marcus has answered D1 to D5. Two of those answers reverse what revision 1
recommended, so Part A and Part C are rewritten rather than annotated. Read A2, A3, A4, B2 and Part C
again even if you read revision 1 this morning. The answers themselves are at the bottom, in his words.
**Source:** Marcus's recorded review of the Schedules NEW linehaul mock, 9 Dec 9:32am NZT
(Wispr Flow, 16 minutes, Marcus and Steve), plus his written answers to D1-D5 the same day.
**Mock (approved by Marcus, click-through, placeholder data):**
https://deliver-different-testing.github.io/schedules-drawer-mock/#/linehaul
**Baselines read for this spec:** routed-operations `gitlab/develop` 4b7192e, `gitlab/master`
ed3c5c1, dbmigrationsv2 `gitlab/master` 0c9e0e1. Every file and line number below is from those.

Marcus opened the review with "the mock here is good to move forward with. It shows us exactly what
we need." Everything in Part A is him comparing that mock against what is live and naming what is
missing or wrong. His closing line on the live tab is the one that matters: "I believe that Kevin's
Claude thinks that this is working. We can't work out how to work it, so we need to get the linehaul
page tidied up."

Three parts, in his priority order: the Linehaul tab (A), zone groups off depots (B), the collection
window on a schedule (C). A and B are independent and can run in parallel. C is now the smallest of
the three: his D1 answer removed the migration and the read-side change it used to need.

---

## Part A. The Linehaul tab

Live at Schedules NEW > Linehaul (`RoutedOperations.Client/src/pages/schedules/LinehaulTab.tsx`,
`Core/Application/Services/Linehaul/LinehaulRateService.cs`,
`API/Controllers/LinehaulRatesController.cs`).

### A1. "+ Speed" says it worked and nothing appears

Marcus: "If we try and add a speed to it, it says speed column added, but nothing adds."

This is a real bug, not a misreading. `LinehaulRateService.AddSpeedColumnAsync` seeds the new cell
from the run's any-speed price:

```csharp
Amount = anySpeed?.Amount,
AmountPercentage = anySpeed?.AmountPercentage
```

When the run has no any-speed price, both are null. `UpsertAsync` treats that as clearing:

```csharp
var clearing = !req.Amount.HasValue && !req.AmountPercentage.HasValue;
```

With no existing row it returns an empty DTO and writes nothing; with one, it sets `Active = false`.
`GetRunsAsync` reads active rows only, and `LinehaulTab.tsx` builds `speedColumns` from the
`speedCells` that come back, so no column appears. The client toasts success regardless
(`LinehaulTab.tsx:154`, "Speed column added, seeded from the any-speed price") and ignores the
returned DTO.

A2 removes the cause of this, because after A2 a run always has a default price to seed from. Fix the
honesty problem anyway: an action that wrote nothing must not report success, and the client must read
the returned DTO instead of assuming.

**Done when:** adding a speed produces a visible, typeable column, and no success message is shown for
an action that wrote nothing.

### A2. One default price per run, not a grid of speeds

Marcus, answering D2 on 9 Dec: "I don't think we need [line]haul speeds. We would just have a default
line[haul] schedule for the regional line[haul] speed, which is the only speed that's used for linehaul
at the moment. We don't need an override for all speeds."

So the tab is not a run-by-speed matrix. Each run carries one **Default price**. That is the row already
stored with no `SpeedId` - the one the tab calls "Any speed". The storage does not change; the
presentation does.

- The all-client `SpeedId IS NULL` row becomes the run's first and usually only column, headed
  **Default price**.
- A named speed column appears only for a speed that the run's legs actually use *and* that carries its
  own `BulkLinehaulRate` row - a deliberate override somebody typed, not a placeholder. Build the
  candidate set from the legs (distinct `tblBulkScheduleLinehaul.SpeedId` on active legs whose
  `LinehaulRunId` is this run; NULL means the leg inherits and contributes nothing), then show only the
  ones that are priced. On Urgent today every linehaul leg is Regional Link and nothing is priced per
  speed, so the tab shows Default price and nothing else, which is what Marcus is describing.
- `+ Speed` stays. It is how you create one of those deliberate overrides, and it now always has a
  figure to seed from.
- The resolution order is unchanged: client override on the schedule, then client price on run+speed,
  then the all-client speed price, then the run default.

One behaviour note, because it is a pricing change if handled carelessly. Today a leg at a speed with no
rate row is billed the Amount typed on the leg itself (`RUN_PRICE_SENTENCE`, `LinehaulTab.tsx:377-381`).
That stays true for any run that has no default price row. **Do not create default rows in bulk to make
the column look populated** - a run with no default price shows an empty Default price cell and keeps
billing off the leg until somebody types one. D5 says where the figures come from.

**Done when:** a run whose legs are all Regional Link shows exactly one column, headed Default price,
with the run's figure in it and typeable; a second column appears only after a speed is priced
separately.

### A3. "Any speed" stops being a speed column

Revision 1 recommended keeping it under the name "All speeds". Marcus's D2 answer overrides that: "We
don't need an override for all speeds."

Nothing is deleted from the database. The `SpeedId IS NULL` row is the Default price column in A2 - the
same row doing the same job under an honest name. What goes is the presentation of it as one speed among
several, and the header that reads "Any speed" (`LinehaulTab.tsx:214`).

Rewrite the footer sentence to match: a speed with no column of its own is charged the run's default
price, and a leg that carries its own Amount is charged that instead.

**Done when:** the words "Any speed" and "All speeds" appear nowhere on the tab, and the footer explains
the order in one sentence that is true.

### A4. Pick a client, see the schedules that client could book

Marcus, answering D3 on 9 Dec: "Schedules available to that client means schedules that that client
would be able to book with on the booking page: defaults that they have available due to their available
speeds or custom schedules that they have. We should apply the same rules where we don't show the default
if they have a custom, just like we would on the booking page."

That is the booking rule, not the schedule-to-client links that revision 1 recommended. Three rules, in
his order:

1. an all-client (default) schedule is listed if the client has that schedule's speed in their available
   speeds;
2. the client's own custom schedules are always listed;
3. where a custom schedule replaces a default, the default is not listed.

Rule 3 is the one to lift rather than rewrite. `UTL_fncJob_GetClientAvailableBulkRunScheduleAt` already
does custom-beats-default for the booking page; take its predicate so the two screens cannot drift.
**What not to lift:** that function also narrows by operating day, cut-off and the booking instant. This
tab is a maintenance screen and has to list every schedule the client could book in principle, not only
the ones bookable at this minute. So take the speed-availability and custom-beats-default parts and
leave the time parts out. That reading is an assumption on top of Marcus's answer - if he means the full
booking filter including days and cut-offs, it is a one-line change to this milestone.

Today `GetScheduleRatesAsync(runId, clientId)` returns only the rows that are **priced**, client rows and
defaults together, which is why Marcus saw a list where the Client column said "Default" on nearly every
line: "they're all listed as default because every schedule has one price."

With a client selected, each listed schedule shows their own price where they have one and the inherited
figure where they do not, marked as inherited. With no client selected the drill-down lists the
all-client schedules, as now. The mock shows both states.

**Done when:** picking a client on a run with 20 schedules lists only the schedules that client could
book, a default that the client's own custom schedule replaces is not in the list, and a client with no
price of their own still appears showing the figure they are charged.

### A5. The schedule id under the schedule name

Marcus: "Could be helpful to show the schedule ID as well, because what we will see is a bunch of the
same schedules with the same linehaul price as a default, all assigned to one different client, and
then we can just go over all of those schedules and squash them."

Show `BulkRunScheduleId` under the schedule name in the drill-down, small and grey, and mark the rows
whose name is shared with another row on the same run. That is the whole point of the column: finding
the copies that exist only because the price used to live on the schedule. His D5 answer makes this
load-bearing - nothing squashes those duplicates automatically, he does it by hand off these ids. The
mock does this (commit 8200c1d).

**Done when:** every drill-down row shows its id, and two schedules on one run with the same name are
visibly flagged as such.

### A6. The leg's locked Amount must say where to go

Marcus, on a schedule's own Linehaul section: "We've put a price in. It's been greyed out. It wants us
to edit it somewhere else at the moment, which we can't do properly in the current UI."

`LINEHAUL_LABELS.amountFromLinehaulTab` is the string "Set on the Linehaul tab", rendered as plain text
in `ChainBuilder.tsx:985-994` and `ScheduleEditModal.tsx:565`. It names no run and links nowhere.

Make it a link that opens the Linehaul tab with that run expanded and the client preselected. The tab
needs URL state for this: `SchedulesNew.setTab` already round-trips `?tab=`, so extend it to
`?tab=linehaul&run=<linehaulRunId>&client=<clientId>` and have `LinehaulTab` read those on mount
instead of holding every filter in local state.

**Done when:** from a locked leg Amount, one click lands on the Linehaul tab with the right run open
and the price editable.

### A7. Drop "Use run price"

Marcus, on the mock's pill: "I don't think we need it... I think it's probably saying to use the
default, but in that case you could just take their price out and it should fall back to the default.
Reset to default might be a better term."

The shipped tab has no such control and does not need one: clearing the box already deactivates the row
and lets the next level apply, which the footer says. Nothing to build; recorded so the control is not
added later. If one is ever wanted, its label is "Reset to default". Already applied to the mock.

### A8. The measure of done for Part A

Marcus can set one client's price on one run, and clear it again, without opening a schedule, and can
tell from the screen which price any schedule on that run is charged and why. If he still cannot work
it out, A1 to A6 are not finished.

---

## Part B. Zone groups stop belonging to a depot

Marcus: "the biggest key outcome for usability is to decouple the depots." Ticket UC #1123.

### B1. The sub-view switcher does not switch (bug, fix first)

Marcus: "it looks like postcode groups, postcodes and depots are all at the moment displaying the exact
same thing", and on clicking Depots, "no, it didn't".

`SchedulesNew.tsx:150`:

```ts
const viewHidden = (v: ZoneGroupsView) => (zoneGroupsView === v ? '' : 'hidden');
```

There is no `.hidden` rule in the app. Tailwind is gone (`package.json` carries Mantine and
`postcss-preset-mantine` only) and the single hidden rule left in `styles/base.css:70` is the attribute
selector `:where([hidden]:not([hidden='until-found']))`, not a class. So the class does nothing, every
sub-view that has been visited stays on screen, and they stack: clicking a third sub-view looks like it
changed nothing because the first two are still there above it.

The same line exists in `Schedules.tsx:42` and `RecurringRoutes.tsx:45`. Fix all three. The cheapest
correct fix is the attribute: `<div hidden={zoneGroupsView !== v}>`, which `base.css:70` already styles.

**Done when:** each of the three pages shows exactly one tab or sub-view at a time, with a test that
fails on the class form.

### B2. Take the Depots sub-view out, and the per-client depot limits with it

Marcus: "I think we could take depots out entirely. They're managed in settings." And answering D4 on
9 Dec: "I'm not sure what a per-client depot limit is. I don't think we need them."

Revision 1 said to rehome that editor. His answer makes it a delete instead. What goes:

- the Depots sub-view from `SchedulesNew.tsx` and from `Schedules.tsx`;
- `DepotsTab.tsx`, including the per-client editor over `tblBulkRegion_ClientLimit` (a row there means
  "this depot is switched off for this client");
- `TerritoryService.GetDepotClientLimitsAsync` / `SetDepotClientLimitAsync`
  (`Core/Application/Services/Territory/TerritoryService.cs:87-145`), their controller actions, and
  `tests/RoutedOperations.Tests/Services/Territory/DepotClientLimitTests.cs`.

Two checks before deleting, because removing an editor does not remove its data:

1. `SELECT COUNT(*) FROM tblBulkRegion_ClientLimit` on each live tenant. If there are rows, something is
   being excluded by them today and Marcus should see that list before it stops being editable.
2. Confirm nothing reads the table. Inside routed-operations and dbmigrationsv2 nothing does: at
   baseline 4b7192e the only hits are the entity, `DespatchContext`, the service methods above,
   `DepotsTab.tsx` and that one test, plus two GRANT migrations
   (`20261102093000_BulkPricingTables_GrantInternetUser.sql`,
   `20261102153000_tblBulkRegion_GrantUpdateInternetUser.sql`). The legacy despatch app is in neither
   repo, so that side is Kevin's to confirm.

If both come back clean, drop the editor and leave the table in place. No migration, nothing dropped in
the database.

**Done when:** Zone groups has two sub-views, the depot limit editor and its endpoints are gone, and the
row count from check 1 is written on the ticket.

### B3. Keep the postcode lookup

Marcus: "We used to have a list of all of our postcodes on postcodes so that you could go and find a
postcode like 1023. You would be able to see all the zone groups it was in, which I think is useful and
we could keep."

It already exists: the Zones sub-view lists one row per `BulkZonePostcode` with its group
(`ZonesTab.tsx:174-183`), and a postcode that is in several groups has a row per group. It was
unreachable because of B1. Confirm after B1 that typing a postcode in the search returns every group it
belongs to, and sort those rows together.

**Done when:** searching 1023 lists every zone group that holds it, with its zone.

### B4. The decoupling itself

What Marcus wants: "You would want all zone groups not to be tied to a depot, and instead, when you
apply them to a schedule, it would use the depot from the schedule." With his linehaul example: if the
delivery comes out of Qantas Auckland, the last depot on the linehaul, "then that's the depot that we
use for the from portion of the delivery job. And we just use the postcode zone group for pricing."

So: the depot comes from the schedule (and for a delivery off a linehaul, from the run's last depot);
the zone group decides the zone and nothing else.

Most of the model is already there and half-finished:

- `BulkZonePostcodeGroup.DepotId` is the tie to remove on the group itself.
- `BulkZoneRate` is still identified by `(DepotId, Zone, SpeedId, ClientId)`. `PostcodeGroupId` was
  added in Phase 1A for exactly this change and the backfill left it NULL on all 5,323 rows on Urgent,
  so `PricingService.RatesForGroupAsync` (`PricingService.cs:184-185`) matches
  `PostcodeGroupId == group OR (PostcodeGroupId IS NULL AND DepotId == the group's depot)` and the grid
  reports which path it used. Writes already stamp both columns. **Phase 2 is: backfill
  `PostcodeGroupId` on the live rows, then delete the depot arm.**
- Rating, delivery side: `fncT_BulkZoneRate_WithLinehaul` (latest emitter
  `20261127171000_LinehaulLegAmountOrZonePercent.sql`, line 196) filters
  `BulkZoneRate.DepotId = @SiteID OR BulkZoneRate.DepotId IS NULL` and breaks ties with
  `ORDER BY ... PostcodeGroupId DESC, DepotId DESC`. Once the rows carry the group, the group match is
  the key and the depot arm goes.
- Rating, collection side: the same function, lines 259-260, joins
  `BulkZonePostcode bpc ON ISNULL(bpc.PostcodeGroupId,0) = ISNULL(s.PickupPostcodeGroupId,0) AND
  bpc.PostCode = @FromPostCode` and then **requires** `bpc.DepotId = S.PickupDepotId`. That hard
  equality, with no NULL arm, is the collection-leg form of the same coupling: a group whose postcodes
  were saved under a different depot prices nothing at all.
- Schedule offer side: `UTL_fncJob_GetClientAvailableBulkRunScheduleAt`, the other half of UC #1152 /
  #1153. A4 reads from the same function, so do A4 first or expect a merge.

**Order this after UC #1152 / #1153.** Those two are the same coupling showing up as a live pricing
failure and already have a spec (`docs/KEVIN-KERRAN-ZONE-GROUP-DEPOT-MISMATCH-1152-1153-2026-12-04.md`,
branch `docs/zone-group-depot-mismatch-1152-1153-2026-12-04`); as of today no migration for them has
reached dbmigrationsv2 master. Land that first, then this, or the two will fight over the same lines.

**Done when:** a zone group has no depot, a schedule using it prices from its own depot, and the
Coromandel case in #1153 prices correctly with the group's rows stamped under any depot.

### B5. One source of truth

Marcus: "we seem to still be looking at client manager for zone groups, even though we've got all of
this stuff in the new UI... she had this Coromandel Go Kiwi zone group and didn't have any zones in it
in Client Manager, but it did in Route Operations. And then the system was looking at Client Manager
and going, nothing... the zone grid should be the same table."

He is right that it is the same table: `BulkZonePostcode` and `BulkZonePostcodeGroup`, read by both
apps. So the two screens were not showing different data, they were filtering it differently, almost
certainly on `DepotId` (both tables carry one) or on the group's own `ClientId`. Confirm that against
the Go Kiwi Coromandel group before assuming anything; if it is the depot stamp, B4 removes the cause.

Retiring Client Manager's zone screens is a separate piece of work and is not in this spec.

**Done when:** the filter difference is identified in writing, with the group id and the two queries.

---

## Part C. The collection window on a schedule

UC #1149. Marcus: "We were asking for a specific collection time or collection window."

His D1 answer shrank this part. There is no migration of existing times, no read-side switch and no
second meaning for any field. One new column, one new mode column, and three labels.

### C1. Collect from is the job start time, and StartTime keeps doing it

Marcus, answering D1 on 9 Dec: "The 'collect from' start time should be the job start time and the job
speed controls the time on the job from there just like a delivery job. We would generally set the
schedule window to match the job time."

That settles it the opposite way to revision 1's recommendation, and it is the cheaper answer.
`StartTime` is already the job start: `ScheduleAvailabilityService` reads it as `PickupWindowStart`
(line 216), returns `NextCollectionAt = day + StartTime` (line 171) and measures the cut-off back from
it (line 255). Marcus is saying that behaviour is correct and should stay. So:

- **No read-side change and no migration of `StartTime`.** The "collection window read side" milestone
  from revision 1 is dropped.
- `StartTime` is relabelled **Collect from** on the day grid, replacing "Collection"
  (`ScheduleDetailModal.tsx:2797-2812`, comment "M12 / R1"). It is the one collection instant and
  nothing duplicates it.
- The delivery time is not a second thing to store on the schedule. The job's speed sets it from the
  collect-from time, exactly as it would on a delivery job. That is the whole of "the job speed controls
  the time on the job from there".

### C2. Add Collect by

His example from the recording: "collect from, collect by. So there's a window. The job would go live at
8 AM, which is the collect from time, and it would be expected to be picked up by 12 PM, which is the
collect by time."

Two new nullable columns on the schedule day row in dbmigrationsv2:

- `PickupWindowEnd` - Collect by.
- `PickupTimeMode` - window / fixed / on_demand, so the base row says which shape it is.

**Not** `PickupWindowStart`. `StartTime` is the collect-from time (C1), and adding a second column for
it would recreate the exact fault this part is fixing.

Both names already exist on `BulkRunScheduleOverride` with those meanings and are editable per client
today (`ScheduleDetailModal.tsx:2323-2356`). Use the same names on the day row and the same words in the
UI, and keep the override overriding: a per-client `PickupWindowStart` overrides the base `StartTime`,
and `PickupWindowEnd` overrides the new base column. `ScheduleService.cs:4632`'s comment ("Base has no
PickupTimeMode column so any override value is itself a delta from the implicit default") stops being
true - update it in the same change.

Backfill nothing. A day row with a NULL `PickupWindowEnd` behaves exactly as it does today, so nothing
changes on deploy.

### C3. What EndTime is called (D6, a confirm, not a blocker)

`EndTime` is the deliver-by that `WS_stpBulkScheduleJob_Insert` stamps on the job (UC #1016), and on
9 Dec Marcus read a 6-to-8 schedule as "actually the delivery window from six to eight". With C1
settled, the honest set on the day grid is **Collect from** (`StartTime`), **Collect by** (new), and
**Deliver by** (`EndTime`).

This spec assumes `EndTime` keeps its current job behaviour and is relabelled only - no read side
changes for it. See D6.

### C4. Nothing else on the day grid changes

Marcus was explicit: "I don't think we need to change the way everything else looks, though. We just
need to have those fields in there so that we can set them... I think just getting this bit in will be
enough." Operating days, the layout, the colours and the fonts stay exactly as they are.

**Done when:** a schedule can be set to collect from 08:00 and collect by 12:00, its existing deliver-by
is unchanged, the per-client override still overrides, and no existing schedule changes behaviour on
deploy.

---

## Milestones

| # | Milestone | Done when |
|---|---|---|
| M0 | Decisions answered | Done 9 Dec. D1 to D5 answered by Marcus, recorded below in his words; D6 is a confirm and blocks nothing |
| M1 | Sub-view switching fixed | `SchedulesNew.tsx:150`, `Schedules.tsx:42` and `RecurringRoutes.tsx:45` hide with the `hidden` attribute, one view visible at a time, with a test |
| M2 | Linehaul grid honest | A run shows one column headed Default price (A2), the words "Any speed" are gone (A3), a named speed column appears only where a speed is priced separately, and "+ Speed" adds a typeable column without reporting success for a write that did not happen (A1) |
| M3 | Linehaul client view | Picking a client lists the schedules that client could book on the booking page - speed-available defaults plus their own customs, with the default suppressed where a custom replaces it (A4, D3) - and every row shows its schedule id with same-name rows flagged (A5) |
| M4 | Leg links to the tab | The locked leg Amount links through to `?tab=linehaul&run=&client=` with the run open (A6) |
| M5 | Depots out of Zone groups | Depots sub-view, the per-client depot limit editor, its endpoints and its test deleted after both checks in B2, with the live row count written on the ticket (D4) |
| M6 | Collect by on the base schedule | Day row carries `PickupWindowEnd` and `PickupTimeMode`, editable on the base day, `StartTime` relabelled Collect from and `EndTime` Deliver by, columns nullable so nothing changes on deploy (C1, C2) |
| M7 | Old prices land as defaults | The existing per-schedule linehaul prices show as those schedules' default price with no transformation (D5), and Marcus can squash the duplicates by hand from the ids in A5 |
| M8 | Zone groups off depots | `BulkZoneRate.PostcodeGroupId` backfilled, depot arm removed from `PricingService` and from both lookups in `fncT_BulkZoneRate_WithLinehaul`, after #1152 / #1153 (B4) |
| M9 | Marcus signs off | Marcus sets and clears a client price on a run without opening a schedule, and agrees the tab reads correctly (A8) |

---

## Decisions

D1 to D5 were answered by Marcus in writing on 9 December. His words are quoted; the line under each is
what it means in the code.

**D1 ANSWERED. Collect from is the job start time.**
> "The 'collect from' start time should be the job start time and the job speed controls the time on the
> job from there just like a delivery job we would generally set the schedule window to match the job
> time."

`StartTime` is the collect-from time and keeps every job it has today. No migration, no read-side
switch, no `PickupWindowStart` on the base row. Part C is one new column, one mode column and three
labels. Revision 1's recommendation (make Collect from a new column and turn `StartTime` / `EndTime`
into a delivery window) is dropped.

**D2 ANSWERED. No speed grid. One default price per run.**
> "I don't think we need [line]haul speeds. We would just have a default line[haul] schedule for the
> regional line[haul] speed, which is the only speed that's used for linehaul at the moment. We don't
> need an override for all speeds."

The `SpeedId IS NULL` row becomes the run's Default price column; named speed columns appear only where
a speed is priced separately. Nothing is deleted in the database and the resolution order does not
change. Runs with no default price row today keep billing off the leg Amount - do not create default
rows in bulk to populate the column.

**D3 ANSWERED. The client filter is booking-page eligibility.**
> "Schedules available to that client means schedules that that client would be able to book with on the
> booking page: defaults that they have available due to their available speeds or custom schedules that
> they have. We should apply the same rules where we don't show the default if they have a custom, just
> like we would on the booking page."

Lift the speed-availability and custom-beats-default rules from
`UTL_fncJob_GetClientAvailableBulkRunScheduleAt` so the tab and the booking page cannot drift. Revision
1's recommendation (the schedule-to-client links) is dropped. Assumption on top of his answer: the day,
cut-off and booking-instant filters in that function are **not** applied, because the tab has to show
what the client could book in principle. Say so if that is wrong.

**D4 ANSWERED. Per-client depot limits are not needed.**
> "I'm not sure what a per-client depot limit is. I don't think we need them."

The table is `tblBulkRegion_ClientLimit`; a row there switches one depot off for one client, and
`DepotsTab.tsx` is the only place it can be edited. Delete the editor, the two service methods, the
endpoints and the test, after the two checks in B2. Leave the table in the database. Revision 1's
recommendation (move the editor to Settings) is dropped.

**D5 ANSWERED. Old per-schedule prices come through as those schedules' default price.**
> "The old per-schedule line-haul prices will come through as the default price for those schedules."

No transformation at migration time: each schedule's existing linehaul price stays on that schedule and
reads as its default. The idea carried over from the 27 Nov spec - most common price per run and speed
becomes the run default, the rest flagged as overrides - is superseded. Squashing the duplicates is
Marcus's manual job off the schedule ids in A5, which is why A5 is not cosmetic.

**D6 OPEN (Marcus, blocks nothing). Is `EndTime` "Deliver by"?**
With D1 settled, the day grid reads Collect from, Collect by, Deliver by. `EndTime` already stamps the
job's deliver-by (UC #1016), so this spec relabels it and changes no behaviour. One line from Marcus
confirms the wording; M6 does not wait on it.

---

## Not in this spec

- **The drawer redesign.** Marcus is happy with a slide-out from the side and wants it resizable and
  without the backdrop blur, but he was clear he does not want the colours, fonts and layout changed:
  "like it's changed the sizing, it's got more writing, this is not a drop down anymore." That is the
  Schedules NEW redesign work, not Kevin's, and it is being specced separately.
- **Retiring Client Manager** (B5 names the overlap only).
- **UC #1152 / #1153**, which have their own spec and must land before M8.
- The linehaul pricing model itself: the resolution order, the four leg ticks and the zone percentage
  are settled in Marcus's "Linehaul Pricing Tab - Spec and Build Plan" (27 Nov) and are not reopened
  here, except where D5 supersedes its migration suggestion. Part A is the screen only.
