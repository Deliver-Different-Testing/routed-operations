# Polygons that share a border can't go in different zones (bug) + bigger names in the polygon list

**For:** Kevin
**From:** Steve, 9 Dec 2026
**Reported by:** Marcus, by email 9 Dec 2026 ("Polygon Builder Bug"), Urgent prod
**Repo:** routed-operations (`Core/.../BulkPolygonService.cs`, `RoutedOperations.Client`)
**Code read:** GitLab `develop` 75a1941 (9 Dec)

## 1. What happened

Marcus drew **"Tirua to Putaruru Corridor"** (spelt that way on prod) so that it meets the end of **"Cambridge to Tirau Corridor"** at Tirau. Both are in layer *Waikato Corridors*. Cambridge to Tirau is in **Zone 6** of *Std Regional Hamilton*. When he tried to add the new corridor to **Zone 5** of the same group, he got this error:

> "Tirua to Putaruru Corridor" overlaps "Cambridge to Tirau Corridor", which is in a different zone of Std Regional Hamilton. Adjust the shapes so they share a boundary, or put both in the same zone.

He drew the shapes so they share a boundary, as the message tells him to, and he still can't place it. Neighbouring corridors that meet at a town can't be priced as different zones.

Marcus's second point: polygon names in the left-hand list are too small and get cut off ("Tirua to Putaruru C…"), so a corridor is hard to find.

## 2. Cause

`BulkPolygonService.AddToZoneAsync` (`BulkPolygonService.cs:624`) refuses whenever `FindZoneOverlapAsync` (`:699`) returns a name. That query's test is:

```sql
AND me.GeographyData.STIntersects(other.GeographyData) = 1   -- :714
```

`STIntersects` is true whenever two shapes have **any point in common**, and that includes shapes that only **touch**: a shared edge, part of an edge, or a single shared vertex. So the check catches exactly what the Builder is designed to produce. Snap-to-boundary (`polygonOps.ts:262`, custom-polygons spec 3.6) and follow-boundary deliberately place the new shape's vertices **on** the neighbour's edge. Every snapped neighbour therefore "overlaps", and two adjacent shapes can never be in different zones of one group.

The check dates from 331e754 (7 Oct, polygons as zone members). Its intent was right: two different zones claiming the same **area** is a pricing question nobody can answer afterwards. But the geometry test is wrong, because touching is not overlapping.

## 3. Changes

### 3.1 Overlap = shared area, not a shared line

In `FindZoneOverlapAsync`, keep `STIntersects` as the cheap pre-filter and add an area test on the intersection. Return the overlap area as well, so the message can show it.

```sql
SELECT TOP 1 other.Name,
       ov.Area AS OverlapM2,
       CASE WHEN me.GeographyData.STArea() < other.GeographyData.STArea()
            THEN me.GeographyData.STArea() ELSE other.GeographyData.STArea() END AS SmallerM2
FROM dbo.BulkZonePolygon bzp
JOIN dbo.tblBulkRunPolygon other ON other.PolygonId = bzp.PolygonId
CROSS JOIN dbo.tblBulkRunPolygon me
CROSS APPLY (SELECT me.GeographyData.STIntersection(other.GeographyData).STArea() AS Area) ov
WHERE me.PolygonId = @polygonId
  AND bzp.PostcodeGroupId = @groupId AND bzp.Active = 1
  AND bzp.Zone <> @zone AND bzp.PolygonId <> @polygonId
  AND ISNULL(other.Active, 0) = 1
  AND me.GeographyData IS NOT NULL AND other.GeographyData IS NOT NULL
  AND me.GeographyData.STIntersects(other.GeographyData) = 1        -- cheap pre-filter, keep
  AND ov.Area > @MinOverlapM2
  AND ov.Area > @MinOverlapPct / 100.0 *
      CASE WHEN me.GeographyData.STArea() < other.GeographyData.STArea()
           THEN me.GeographyData.STArea() ELSE other.GeographyData.STArea() END
ORDER BY ov.Area DESC;
```

- **Thresholds** are constants next to the existing `PartialZipMinOverlapPct`: `ZoneOverlapMinM2 = 500` and `ZoneOverlapMinPct = 0.5`. **Both** must be exceeded before the placement is refused.
  - A shared edge or vertex has area 0, so it never clashes.
  - Snapped edges can leave floating-point slivers of a few m², which are well under both limits.
  - A real overlap, such as one corridor drawn across another, is refused as today.
- **Message.** When refused, give the size, and stop telling the user to "share a boundary". They already do.
  > "Tirua to Putaruru Corridor" overlaps "Cambridge to Tirau Corridor" (Zone 6 of Std Regional Hamilton) by about 1.2 ha. Shapes in different zones can touch but not overlap. Reshape one of them, or put both in the same zone.

  Show the area as m² below 10,000 m² and in hectares at or above it. Update the message text in `PolygonSidebar.tsx:389` and `BindPolygonsModal.tsx:37/150` to match.
- **Unchanged:**
  - Same-zone overlap is still allowed.
  - Overlap with a whole postcode is still not checked; resolution rule 1 already wins there.
  - The client-side snap stays the first line of defence.
- **Performance.** `STIntersection` only runs on pairs that pass `STIntersects`, which in practice means a handful of neighbours, once per "Add to zone" click.

### 3.2 Booking: a point exactly on a shared border

Once neighbours touch, an address lying **exactly** on the shared line intersects both shapes, so it could resolve to two zones of the same group.
- With real geocoded addresses this is vanishingly rare, but it must give one answer, not both.
- **Default (unless Steve says otherwise):** the lower zone number wins.

Check where polygon zone resolution happens today, in `UTL_fncJob_GetClientAvailableBulkRunSchedule` and the rating resolution from the polygon-touch spec, and make each return one zone per group per job end. If that is already guaranteed, note in M0 where it is guaranteed. If not, add the tie-break in the same re-emit as the next availability change, using the latest emitter on master at build time, not this spec's baseline.

### 3.3 Polygon names in the list are easier to read

`PolygonSidebar.tsx:246-248`, style `.c25` in `PolygonSidebar.module.css:113`:

- **Font size** up one step from the current inherited xs (Mantine `sm`, about 14 px), and **weight 600**.
- **Wrap to two lines** instead of cutting off: drop `white-space: nowrap`, and use `-webkit-line-clamp: 2` with `overflow: hidden`. Only cut off after the second line.
- Keep the full name in the tooltip (the existing title text, with the name in front of it).
- Zone line under the name: unchanged (xs, dimmed).
- The polygon card heading (`PolygonCard.tsx:51`) already shows the full name. Leave it.

## 4. Data check first (M0, read-only, Urgent prod)

**Marcus's corridors: done.** Steve checked the two shapes on 9 Dec. They touch at Tirau and do not overlap, so nothing needs reshaping and the fix alone unblocks Marcus. You don't need to run the query below for these two; it is kept as the template for the wider check.

```sql
SELECT a.PolygonId, a.Name, b.PolygonId, b.Name,
       a.GeographyData.STIntersects(b.GeographyData)                 AS Intersects,
       a.GeographyData.STIntersection(b.GeographyData).STArea()      AS OverlapM2,
       a.GeographyData.STIntersection(b.GeographyData).STDimension() AS Dim,   -- 2 = area, 1 = line, 0 = point
       a.GeographyData.STArea() AS AreaA_M2, b.GeographyData.STArea() AS AreaB_M2
FROM dbo.tblBulkRunPolygon a
JOIN dbo.tblBulkRunPolygon b ON b.PolygonId <> a.PolygonId
WHERE a.Name LIKE 'Tir%Putaruru%' AND b.Name = 'Cambridge to Tirau Corridor';
```

Still to do in M0: run it across all active zone-group polygons on Urgent and Crisis. List every pair in different zones of one group where `Intersects = 1`, along with its `OverlapM2`. These pairs show how many placements the old check would refuse today, and the area values confirm that 500 m² / 0.5% are sensible limits.

## 5. Tests

xUnit, using the SQL Server harness the `PolygonAppAutoTagSqlServerTests` already use:
1. Two squares sharing a full edge, placed in Zone 1 and Zone 2 of one group: **allowed**.
2. Two squares sharing only a corner vertex: **allowed**.
3. Square B's edge snapped onto the middle of square A's edge (a T-junction), different zones: **allowed**.
4. Squares overlapping by 10% of the smaller one: **refused**, and the message names the other shape and its zone and gives the area.
5. A sliver under 500 m² or under 0.5%: **allowed**.
6. Same zone and overlapping: **allowed**, as today.

Vitest: a list row with a 40-character name renders on two lines and shows the full name in its tooltip.

## 6. Acceptance (Urgent staging)

1. Copy Marcus's two corridors to staging. Cambridge to Tirau goes in Zone 6. Tirua to Putaruru goes in Zone 5, and that is now accepted.
2. Draw a shape that clearly crosses into a Zone 6 shape and add it to Zone 5. It is refused, and the message gives the overlap size.
3. A quote to an address in Putaruru on the corridor gets Zone 5. One in Tirau inside Cambridge to Tirau gets Zone 6.
4. The polygon list shows "Tirua to Putaruru Corridor" in full over two lines, at the larger size.

## Milestones

| M | Title | Done when |
|---|---|---|
| M0 | Data check + resolution check | The Urgent + Crisis pair list from section 4 is posted (Marcus's two corridors already confirmed by Steve: touching, no overlap). Where the "one zone per group per end" guarantee lives (3.2) is confirmed or found missing. |
| M1 | Overlap = shared area | `FindZoneOverlapAsync` uses the area test and thresholds, the new message is live in the API and both client wordings, and section 5 tests 1-6 pass |
| M2 | Bigger, wrapping names | The list name is sm and weight 600, wraps to two lines, and keeps its tooltip. The vitest passes. |
| M3 | Border tie-break (only if M0 finds it missing) | Lower zone wins for a point on a shared border, in the next availability re-emit |
| M4 | Staging acceptance | Section 6 checks 1-4 pass on Urgent staging |
| M5 | Prod + Marcus retest | Released. Marcus places Tirua to Putaruru in Zone 5 on prod. |
