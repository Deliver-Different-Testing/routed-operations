# Schedules NEW: Linehaul tab tidy-up, zone groups off depots, collection window

**For:** Kevin
**Date:** 9 December 2026
**Source:** Marcus's recorded review of the Schedules NEW linehaul mock, 9 Dec 9:32am NZT
(Wispr Flow, 16 minutes, Marcus and Steve)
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
window on a schedule (C). A and B are independent and can run in parallel. C is small but carries the
one decision that has to be answered before any code (D1).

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

**Done when:** adding a speed to a run with no any-speed price produces a visible, empty, typeable
column, and no success message is shown for an action that wrote nothing.

### A2. The speed columns are the speeds linked to the run

This is Marcus's model and it also removes the cause of A1. He said it twice:

> "any speeds which are linked to it, which at the moment there will only be regional leg, so we
> won't have these other columns. But any speeds which are linked to that run somewhere would be
> displayed with the default price."

Today a speed gets a column only if some rate row already exists for it, which is backwards: the
column has to exist before anybody can type the first price into it.

Build the column set from the legs instead: the distinct `tblBulkScheduleLinehaul.SpeedId` on active
legs whose `LinehaulRunId` is this run (NULL means the leg inherits, so it contributes no column),
unioned with any speed that already carries a `BulkLinehaulRate` row. On Urgent today that is Regional
Link, so the tab shows one speed column, as Marcus expects. `+ Speed` stays, for pricing a speed
before a leg uses it, and simply adds the column to the view.

**Done when:** a run whose legs are all Regional Link shows exactly one speed column, and the cell is
typeable with no price in it.

### A3. "Any speed" is read as a mistake

Marcus: "Says any speed, which is confusing."

Do not delete it. It is the fallback that applies when no per-speed row matches, and the tab's own
empty-state text already says what happens without it: a leg at an unpriced speed "is billed the price
on its own leg in the schedule editor" (`RUN_PRICE_SENTENCE`, `LinehaulTab.tsx:377-381`). Rename it
**All speeds**, put it to the right of the named speed columns rather than before them, and keep the
footer sentence that explains the order. See D2 if Marcus wants it gone anyway.

**Done when:** the column reads "All speeds", sits after the named speeds, and the footer says in one
sentence when it is used.

### A4. Pick a client, see that client's schedules

Marcus: "if you put a client in, you'd want to only see schedules that are available to that client.
And then if they've got their own price on one of these schedules or one of the linehauls, their price
override shows like that."

Today `GetScheduleRatesAsync(runId, clientId)` returns the rows that are **priced**, client rows and
defaults together, which is why Marcus saw a list where the Client column says "Default" on nearly
every line: "they're all listed as default because every schedule has one price."

With a client selected the drill-down should list every schedule on this run that the client can book,
priced or not: their own price where they have one, the inherited figure where they do not, marked as
inherited, and nothing for schedules they cannot book. With no client selected it lists the all-client
schedules, as now. The mock shows both states.

**Done when:** picking a client on a run with 20 schedules shows only the schedules that client can
book, and a client with no price of their own still appears, showing the figure they are charged.

### A5. The schedule id under the schedule name

Marcus: "Could be helpful to show the schedule ID as well, because what we will see is a bunch of the
same schedules with the same linehaul price as a default, all assigned to one different client, and
then we can just go over all of those schedules and squash them."

Show `BulkRunScheduleId` under the schedule name in the drill-down, small and grey, and mark the rows
whose name is shared with another row on the same run. That is the whole point of the column: finding
the copies that exist only because the price used to live on the schedule. The mock does this (commit
8200c1d).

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

### B2. Take the Depots sub-view out of Zone groups

Marcus: "I think we could take depots out entirely. They're managed in settings."

Remove it from the Zone groups sub-views in `SchedulesNew.tsx` and from `Schedules.tsx`. Note before
deleting anything: `DepotsTab.tsx` is not only a depot list, it is also the per-client depot limit
editor over `tblBulkRegion_ClientLimit`, and that editor has no other home today. See D4.

**Done when:** Zone groups has two sub-views, and per-client depot limits are still reachable from
wherever D4 puts them.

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
  #1153.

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

### C1. Today's labels say something that is not true

The day grid labels `StartTime` "Collection" and `EndTime` "Delivery"
(`ScheduleDetailModal.tsx:2797-2812`, comment "M12 / R1"). Marcus, looking at a 6 to 8 schedule: "That's
actually the delivery window from six to eight, but instead it says collection six, delivery eight."

Relabel that pair as one window: **Delivery window**, from and to.

### C2. Add the collection window to the base schedule

Marcus: "collect from, collect by. So there's a window. The job would go live at 8 AM, which is the
collect from time, and it would be expected to be picked up by 12 PM, which is the collect by time. And
then the delivery is set for [the delivery window]."

The shape already exists one level up. `BulkRunScheduleOverride` carries `PickupTimeMode`
("window" / "fixed" / "on_demand"), `PickupWindowStart` and `PickupWindowEnd`, and they are editable per
client in the override panel today (`ScheduleDetailModal.tsx:2323-2356`). `ScheduleService` even notes
the gap: "Base has no PickupTimeMode column so any override value is itself a delta from the implicit
default" (`ScheduleService.cs:4632`).

So: add the same three columns to the schedule day row in dbmigrationsv2, put them on the base day in
the detail modal with the same words the override panel uses, and let the client override keep
overriding them.

### C3. Which field the booking path reads (D1 gates this)

`ScheduleAvailabilityService` reads `StartTime` as `PickupWindowStart` (line 216) and returns
`NextCollectionAt = day + StartTime` (line 171); the cut-off is measured back from it (line 255).
`EndTime` is the deliver-by in `WS_stpBulkScheduleJob_Insert` (UC #1016). Once Collect from exists,
either it takes over as the collection instant or there are four times on the day and two of them mean
two things at once. See **D1**: this is the decision to settle before writing the migration.

### C4. Nothing else on the day grid changes

Marcus was explicit: "I don't think we need to change the way everything else looks, though. We just
need to have those fields in there so that we can set them... I think just getting this bit in will be
enough." Operating days, the layout, the colours and the fonts stay exactly as they are.

**Done when:** a schedule can be set to collect from 08:00, collect by 12:00 and deliver 13:00 to
17:00, the booking path reads the field D1 names, and no existing schedule changes behaviour on
deploy.

---

## Milestones

| # | Milestone | Done when |
|---|---|---|
| M0 | Decisions answered | D1 to D5 each have a written answer in UC #1123 / #1149; nothing below starts without D1 (Part C) or D3 (A4) |
| M1 | Sub-view switching fixed | `SchedulesNew.tsx:150`, `Schedules.tsx:42` and `RecurringRoutes.tsx:45` hide with the `hidden` attribute, one view visible at a time, with a test |
| M2 | Linehaul columns honest | Speed columns come from the run's legs (A2), "+ Speed" adds a typeable empty column (A1), "Any speed" renamed "All speeds" and moved right (A3) |
| M3 | Linehaul client view | Picking a client lists every schedule that client can book with their price or the inherited one (A4), schedule ids and same-name flags shown (A5) |
| M4 | Leg links to the tab | The locked leg Amount links through to `?tab=linehaul&run=&client=` with the run open (A6) |
| M5 | Zone groups tidied | Depots sub-view gone with per-client limits rehomed per D4 (B2), postcode lookup confirmed working (B3) |
| M6 | Collection window stored and editable | Day row carries PickupTimeMode / PickupWindowStart / PickupWindowEnd, editable on the base schedule, delivery pair relabelled (C1, C2), migration copies today's values so nothing changes behaviour |
| M7 | Collection window read side | Booking and cut-off read the field D1 names, with the before-and-after on one real schedule per tenant (C3) |
| M8 | Zone groups off depots | `BulkZoneRate.PostcodeGroupId` backfilled, depot arm removed from `PricingService` and from both lookups in `fncT_BulkZoneRate_WithLinehaul`, after #1152 / #1153 (B4) |
| M9 | Marcus signs off | Marcus sets and clears a client price on a run without opening a schedule, and agrees the tab reads correctly (A8) |

---

## Decisions

**D1 (Steve / Marcus, blocks M6 and M7). What does Collect from do to StartTime?**
Recommendation: Collect from becomes the collection instant, so `NextCollectionAt` and the cut-off are
measured from it, and `StartTime` / `EndTime` become the delivery window outright. The migration copies
each day row's `StartTime` into `PickupWindowStart` so every schedule behaves identically on deploy, and
the read side switches in a second step. The alternative, leaving `StartTime` as the collection instant
and adding Collect by alone, is less work and leaves the day carrying two meanings for one field, which
is what produced Marcus's complaint in the first place.

**D2 (Marcus). Does "All speeds" stay?**
Recommendation: yes, renamed. It is the only thing stopping a leg at an unpriced speed from falling back
to the price typed on the leg itself. Deleting it is a pricing change, not a screen change.

**D3 (Marcus / Kevin, blocks M3). What does "schedules available to that client" mean on the tab?**
Either the schedule-to-client links that Schedules NEW already reads, or
`UTL_fncJob_GetClientAvailableBulkRunScheduleAt`, which is the booking rule and also applies days,
cut-offs and depots. Recommendation: the client links. The tab is a maintenance screen, and a schedule
that is linked but not bookable today still needs its price visible.

**D4 (Marcus / Steve, blocks M5). Where do per-client depot limits live once the Depots sub-view goes?**
`tblBulkRegion_ClientLimit` is edited only in `DepotsTab.tsx` today. Recommendation: move the editor to
Settings beside depots, since that is where Marcus says depots are managed.

**D5 (Marcus, affects M8). What happens to the 1,400-odd per-schedule linehaul prices?**
Carried over from the 27 Nov spec and still open. The suggestion on the table is that the most common
price for each run and speed becomes the run default and the rest come across as flagged overrides to
be tidied. Until this is answered, Part A changes the screen and not the data.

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
  here. Part A is the screen only.
