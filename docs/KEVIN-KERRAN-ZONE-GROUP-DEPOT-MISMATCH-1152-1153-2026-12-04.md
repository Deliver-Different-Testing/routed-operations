# Zone groups: postcodes and rates saved on the wrong depot (UC #1152, #1153)

**For:** Kevin (Routed Operations) and Kerran (rating and data)
**From:** Steve, 4 Dec 2026
**Status:** Not started
**Priority:** Critical. A live client is being undercharged and a new schedule could not be booked.
**Tickets:** UC #1152 (schedule not offered), UC #1153 (wrong price). Related: #1113, #1122, #1123.

## Summary

A baggage schedule from Auckland to the Coromandel was built entirely in Schedules (NEW) on Urgent prod. Two things then went wrong on the Booking page:

1. **The schedule was not offered** (#1152) until one postcode was re-keyed in the old Client Manager.
2. **The price was wrong for zones 4 to 10** (#1153). Zone 4 quoted a base of $20.08 where Pricing shows $115.22.

Both have one cause. A zone group's postcode rows and rate rows each carry their own depot, stamped when the row is saved. The Booking page and the rating function match on that row depot. When the group or the schedule later moves to another depot, the rows stay behind and stop matching, and nothing on screen says so.

This spec is the stopgap. The lasting fix is #1123 (zone groups no longer tied to a depot), which is out of scope here.

## Evidence (Urgent prod, 4 Dec 2026)

Zone group 105 "Coromandel - Go Kiwi", speed 4HourSchedule. Rate rows returned by Kerran:

| Zone | Rows on depot 37 (saved 3 Dec) | Rows on depot 8, Auckland | Booking page result |
|---|---|---|---|
| 1 to 3 | Client row active, default row inactive | Default rows 8016, 8017, 8018 (created June), holding the new amounts | Correct |
| 4 to 10 | Client row and default row, both active | None for this group | Old Auckland rate |

- Every rate entered on 3 Dec carries `DepotId = 37`. The schedule's delivery leg is on Auckland (depot 8).
- Zones 1 to 3 are right only because three older rows already sat on depot 8 for this group.
- Zone 7 quoted a base of $67.41, which is neither the new rate ($178.26) nor the old Auckland default ($26.76). The row behind it has not been identified yet (M0).

Not yet confirmed from data: the group's postcode rows by depot, and whether any old Auckland default rate rows were re-stamped with group 105 (see K3). Both queries are with Kerran.

## Cause, from the code (develop, 3 Dec 2026)

**Booking page (which schedules are offered)**

- `UTL_fncJob_GetClientAvailableBulkRunScheduleAt` (dbmigrationsv2 `20261127113000_BulkRunScheduleAtInlineTally.sql`) requires the resolved postcode row's depot to equal the delivery leg's Region: `tr.DepotId = s.Region` (line 345) and `p.DepotId = s.Region` (line 251), plus the group match.

**Rating (which rate is charged)**

- `fncT_BulkZoneRate_WithLinehaul` (dbmigrationsv2 `20261127171000_LinehaulLegAmountOrZonePercent.sql`, lines 190 to 202) takes a rate row only when `DepotId = @SiteID OR DepotId IS NULL`. A row for the schedule's own group on another depot is skipped, and the price falls through to an old depot row with no group.

**Routed Operations (what gets saved)**

- `TerritoryService.UpdatePostcodeGroupAsync` (line 656): changing a group's depot updates the group only. Its postcode rows and rate rows keep the old depot.
- `TerritoryService` postcode adds (lines 754, 1054, 1181): the row's depot is `req.DepotId ?? group.DepotId`, so a row can be saved on a depot other than its group's.
- `PricingService.UpsertZoneRateAsync` (lines 213 to 276): a new rate row is stamped with the group's depot at that moment and never moved afterwards.
- Same method: an existing row is matched by group OR by "no group and same depot". On a group that has no row of its own yet, the save finds the old depot-wide row, overwrites its amount and stamps it with this group (`if (keep.PostcodeGroupId == null) keep.PostcodeGroupId = req.PostcodeGroupId`). That was safe with one group per depot. With several groups on one depot it takes the rate away from every other group on that depot.

## What is needed

### Kerran

**R0. Check and repair the data (first, today).**

- Group 105: move its active rate rows from depot 37 to depot 8, after confirming every schedule on the group delivers from depot 8. Statement and checks are in Slack, 4 Dec.
- Find the row behind the zone 7 quote.
- Answer whether any old depot rate rows now carry group 105. If so, list them for a decision (D2).
- Run the tenant-wide checks in the appendix on Urgent and post the counts. Fix nothing else until the list is agreed.

**R1. The rating function accepts the schedule group's own rows whatever their depot.**

- In `fncT_BulkZoneRate_WithLinehaul`, the depot test becomes: `DepotId = @SiteID OR DepotId IS NULL OR PostcodeGroupId = @PostcodeGroupId`.
- The order of preference does not change (client, sheet, group, depot, speed, package size).
- Read through the sibling functions for the same depot test and list them before changing any: `fncT_BulkZoneRate`, `fncBulkSchedule_ChargePerConsignment`, the pickup leg call, and the rerate and quantity-edit paths.
- This follows the decision already made on #1123: the rate belongs to the zone group, and two depots do not price the same group differently.

### Kevin

**K1. Changing a group's depot carries its rows with it.**

- `UpdatePostcodeGroupAsync` updates `DepotId` on the group's `BulkZonePostcode` rows and on its `BulkZoneRate` rows (`PostcodeGroupId` = the group) in the same transaction.
- Before saving, the screen says how many postcode rows and rate rows will move, and lists any schedule using the group whose Region is not the new depot.

**K2. A postcode row is never saved on a depot other than its group's.**

- All three add paths use the group's depot. A request that names a different depot is refused with a clear message.
- A duplicate of a postcode already in the group is refused. Group 105 currently shows each postcode twice.

**K3. Saving a rate never re-stamps another group's row.**

- An existing row is matched for update only by `PostcodeGroupId`.
- When the only match is an old depot-wide row (no group), the save inserts a new row for the group and leaves the old row untouched.
- On every save, the row's `DepotId` is set to the group's current depot.
- The read side keeps showing the depot-wide row greyed as the fallback, as it does today.

**K4. The schedule editor warns when a delivery leg cannot be booked or priced.**

- For each delivery leg: "X of Y postcodes in this group can be booked on this leg", using the same depot test as the Booking page.
- For each delivery leg: a warning listing any zone with no rate on the leg's depot for the leg's speed.
- "Next runs offered" shows no runs when no postcode matches.

**K5. A zone group health list.**

- One read-only list under Zone groups: groups whose postcode rows or rate rows sit on a depot other than the group's, and groups used by a schedule on another depot. Same checks as the appendix.

## Out of scope

- #1123, removing the depot from zone group matching altogether. R1 and K1 to K3 are written so they still hold after it.
- The depot test in `UTL_fncJob_GetClientAvailableBulkRunScheduleAt`. It stays as it is until #1123; K1 and K2 keep the data matching it.
- #1122 (default zone groups not showing) and #1149 (collection window).

## Decisions for Steve

- **D1.** R1 now, or wait for #1123? Recommended: now. It is one predicate, and without it a moved group silently charges an old rate.
- **D2.** If R0 finds old depot rate rows that were re-stamped with a group, restore them as depot-wide rows and give the group its own copies? Recommended: yes.

## Milestones

| # | Milestone | Owner | Done when |
|---|---|---|---|
| M0 | Data checked and group 105 repaired | Kerran | Zones 1 to 10 quote the Pricing amounts for the baggage client; the zone 7 row is explained; tenant-wide counts are posted |
| M1 | Rating accepts the group's rows on any depot (R1) | Kerran | A group with rates on depot A, used by a schedule on depot B, prices from the group; sibling functions listed and aligned |
| M2 | Group depot change moves rows; adds use the group's depot (K1, K2) | Kevin | Acceptance tests 3, 4 and 5 pass |
| M3 | Rate save inserts for the group and keeps the depot in step (K3) | Kevin | Acceptance tests 6 and 7 pass |
| M4 | Editor warnings and health list (K4, K5) | Kevin | Acceptance tests 8 and 9 pass |
| M5 | On staging | Both | All acceptance tests pass on Urgent staging |
| M6 | On prod | Both | Health list is empty on Urgent prod, or every entry is explained |

## Acceptance tests

1. Booking as the baggage client from the Auckland airport postcode 2022 to postcode 3576 (zone 4) offers the Coromandel schedule at a base of $115.22, and to 3591 (zone 7) at $178.26.
2. Every postcode in group 105 is offered, with no rows added by hand in Client Manager.
3. Create a zone group on depot A, add postcodes and rates, then change the group to depot B. Every postcode row and rate row is now on depot B.
4. A schedule on depot B using that group is offered on the Booking page and prices from the group's rates.
5. Adding a postcode that is already in the group is refused. Adding one with a different depot is refused.
6. On a new group with no rates of its own, type a rate into one cell. A new row exists for the group; the old depot-wide row has the same amount, group and id as before.
7. Another group on the same depot still prices from the depot-wide row after test 6.
8. A delivery leg whose group has no matching postcodes shows the warning, and the preview shows no runs.
9. The health list names a group that was deliberately broken in test data, and is empty once it is fixed.
10. Existing schedules are offered and priced exactly as before. Compare a sample of quotes on staging before and after.

## Appendix: read-only checks

Column names are from the EF entities; confirm the physical names before running.

```sql
-- A. Postcode rows on a depot other than their group's
SELECT g.Id, g.Name, g.DepotId AS GroupDepot, p.DepotId AS RowDepot, COUNT(*) AS Rows
FROM BulkZonePostcode p
JOIN BulkZonePostcodeGroup g ON g.Id = p.PostcodeGroupId
WHERE ISNULL(p.DepotId, 0) <> ISNULL(g.DepotId, 0)
GROUP BY g.Id, g.Name, g.DepotId, p.DepotId
ORDER BY g.Name;

-- B. Active rate rows on a depot other than their group's
SELECT g.Id, g.Name, g.DepotId AS GroupDepot, r.DepotId AS RowDepot, COUNT(*) AS Rows
FROM BulkZoneRate r
JOIN BulkZonePostcodeGroup g ON g.Id = r.PostcodeGroupId
WHERE r.Active = 1 AND ISNULL(r.DepotId, 0) <> ISNULL(g.DepotId, 0)
GROUP BY g.Id, g.Name, g.DepotId, r.DepotId
ORDER BY g.Name;

-- C. Schedules delivering through a group that sits on another depot
SELECT s.BulkRunScheduleId, s.Name, s.Region, g.Id AS GroupId, g.Name AS GroupName, g.DepotId AS GroupDepot
FROM tblBulkRunSchedule s
JOIN BulkZonePostcodeGroup g ON g.Id = s.PostcodeGroupId
WHERE ISNULL(g.DepotId, 0) <> ISNULL(s.Region, 0)
ORDER BY g.Name, s.Name;

-- D. Duplicate postcodes inside one group
SELECT p.PostcodeGroupId, p.PostCode, COUNT(*) AS Rows, COUNT(DISTINCT p.DepotId) AS Depots
FROM BulkZonePostcode p
WHERE p.PostcodeGroupId IS NOT NULL
GROUP BY p.PostcodeGroupId, p.PostCode
HAVING COUNT(*) > 1
ORDER BY p.PostcodeGroupId, p.PostCode;
```
