using System.Globalization;
using System.Security.Claims;
using System.Text;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.BulkPolygon;
using RoutedOperations.Core.Application.Services.Schedule;
using RoutedOperations.Core.Application.Utilities;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;
using Serilog;

namespace RoutedOperations.Core.Application.Services.BulkPolygon;

/// <summary>
/// CRUD for operator-drawn coverage polygons (Stage 3 - Polygon Builder).
/// Storage:
///   parent -> dbo.tblBulkRunPolygon
///   points -> dbo.tblBulkRunPolygonPoint (one row per vertex, OrderIndex ascending)
///   route link -> dbo.tblBulkRunPolygonRoute (M:N junction)
///
/// GeographyData on the parent is populated / kept-in-sync via raw SQL at
/// insert / reshape time. We assemble WKT client-side from the points list
/// (well-formed POLYGON string with the ring closed by repeating the first
/// vertex), then let SQL Server materialise a geography from it via
/// STGeomFromText + MakeValid + orientation-fixup (see the SQL block in
/// CreateAsync). The frontend never sees the geography and never sees
/// WKT - it only sees the points list.
///
/// Write path uses the AsAsyncEnumerable / await-foreach-break dance around
/// SqlQueryRaw INSERT-OUTPUT because EF Core 8 refuses to compose LINQ
/// operators over an INSERT ... OUTPUT statement (learned in Stage 2 E2E).
/// </summary>
public class BulkPolygonService(
    IDbContextFactory<DynamicDespatchDbContext> contextFactory,
    IHttpContextAccessor httpContextAccessor)
    : BaseService(contextFactory)
{
    /// <summary>Active polygons, by name. <paramref name="apps"/> null or empty = every polygon
    /// (the Builder); otherwise only polygons tagged with ANY of the listed apps in
    /// tblBulkRunPolygonApp (perimeter spec 4.3). Unknown codes throw InvalidOperationException.</summary>
    public async Task<List<BulkPolygonDto>> GetAllAsync(IReadOnlyCollection<string>? apps = null)
    {
        var appFilter = apps is { Count: > 0 } ? PolygonApps.Normalise(apps) : null;
        // "?app=" with only blank values asked for a filter but named no app. Refuse it like an
        // unknown code rather than fall back to every polygon (review C7).
        if (appFilter is { Count: 0 })
        {
            throw new InvalidOperationException(
                $"Name at least one polygon app. Allowed: {string.Join(", ", PolygonApps.All)}.");
        }

        // Schedule-name bindings via tblSchedulePolygon (Phase-8 junction).
        // Small table - one dictionary lookup is cheaper than a per-row
        // subquery and lets the projection stay as EF-translatable as
        // possible.
        // tblSchedulePolygon is retired (custom-polygons spec 3.4) and the
        // table is dropped by 20261007180000, so this can no longer be read.
        // The binding it showed was never real: no SP read that junction, so a
        // polygon "attached to a schedule" had no effect on booking. What
        // replaces it is the zone membership below, which is the thing zone
        // groups actually decide bookability from.
        var scheduleBindings = new Dictionary<int, List<string>>();

        // Zone / postcode-group name lookups so the sidebar chip can render
        // "zone Fleet" instead of "zone #17". Both reference tables are tiny
        // (dozens - low hundreds per tenant) - one dictionary fetch beats a
        // per-row join and keeps the main projection EF-translatable.
        var zoneNames = await Context.ZoneNames.AsNoTracking()
            .Select(z => new { z.ZoneNameId, z.ZoneName1 })
            .ToDictionaryAsync(z => z.ZoneNameId, z => z.ZoneName1);
        var groupNames = await Context.BulkZonePostcodeGroups.AsNoTracking()
            .Select(g => new { g.Id, g.Name })
            .ToDictionaryAsync(g => g.Id, g => g.Name);

        // Zone memberships for every polygon in one hit (custom-polygons spec
        // 3.1), same reasoning as the dictionaries above: a per-row join
        // would not translate and the table is small.
        var memberships = (await (
                from zp in Context.BulkZonePolygons.AsNoTracking()
                join g in Context.BulkZonePostcodeGroups.AsNoTracking() on zp.PostcodeGroupId equals g.Id
                join d in Context.TblBulkRegions.AsNoTracking() on g.DepotId equals d.BulkRegionId into dd
                from d in dd.DefaultIfEmpty()
                where zp.Active
                select new
                {
                    zp.PolygonId, zp.Id, zp.PostcodeGroupId,
                    GroupName = g.Name, g.DepotId, DepotName = d.Name, zp.Zone
                }).ToListAsync())
            .GroupBy(x => x.PolygonId)
            .ToDictionary(
                grp => grp.Key,
                grp => grp.Select(x => new BulkPolygonZoneMembershipDto(
                        x.Id, x.PostcodeGroupId, x.GroupName, x.DepotId ?? 0,
                        x.DepotName ?? $"#{x.DepotId}", x.Zone))
                    .OrderBy(x => x.DepotName).ThenBy(x => x.Zone)
                    .ToList());

        var query = Context.BulkRunPolygons
            .AsNoTracking()
            .Where(p => p.Active);
        if (appFilter is { Count: > 0 })
        {
            query = query.Where(p => p.Apps.Any(a => appFilter.Contains(a.AppCode)));
        }

        var rows = await query
            .OrderBy(p => p.Name)
            .Select(p => new
            {
                p.PolygonId,
                p.Name,
                p.ColorHex,
                p.SourceType,
                p.SourceCode,
                p.CentroidLatitude,
                p.CentroidLongitude,
                p.Active,
                p.PartiallyIncludedZips,
                p.CreatedUtc,
                p.CreatedBy,
                p.LastModifiedUtc,
                p.UpdatedBy,
                p.ZoneNameId,
                p.PostcodeGroupId,
                p.TagLocation,
                AttachedRouteCount = p.Routes.Count(r => r.Active),
                AttachedRoutes = p.Routes
                    .Where(r => r.Active)
                    .OrderBy(r => r.Name)
                    .Select(r => new BulkPolygonAttachedRouteDto(r.RouteId, r.Name ?? string.Empty))
                    .ToList(),
                Points = p.Points
                    .OrderBy(pt => pt.RingIndex).ThenBy(pt => pt.OrderIndex)
                    .Select(pt => new PolygonPointDto(pt.RingIndex, pt.OrderIndex, pt.Lat, pt.Lng))
                    .ToList(),
                Apps = p.Apps.Select(a => a.AppCode).ToList()
            })
            .ToListAsync();

        // Touched postcodes for every active polygon in one hit, same
        // reasoning as the memberships above (no per-polygon query).
        var touchedZips = (await (
                from z in Context.BulkRunPolygonZips.AsNoTracking()
                join p in Context.BulkRunPolygons.AsNoTracking() on z.PolygonId equals p.PolygonId
                where p.Active
                select z).ToListAsync())
            .GroupBy(z => z.PolygonId)
            .ToDictionary(grp => grp.Key, ToTouchedZipDtos);

        return
        [
            .. rows.Select(r => new BulkPolygonDto(
                r.PolygonId, r.Name, r.ColorHex, r.SourceType, r.SourceCode,
                r.CentroidLatitude, r.CentroidLongitude, r.Active,
                r.Points, r.AttachedRouteCount, r.AttachedRoutes,
                memberships.TryGetValue(r.PolygonId, out var ms) ? ms : [],
                r.PartiallyIncludedZips,
                r.CreatedUtc, r.CreatedBy, r.LastModifiedUtc, r.UpdatedBy,
                r.ZoneNameId, r.PostcodeGroupId,
                scheduleBindings.TryGetValue(r.PolygonId, out var names) ? names : [],
                r.ZoneNameId is { } zid && zoneNames.TryGetValue(zid, out var zName) ? zName : null,
                r.PostcodeGroupId is { } gid && groupNames.TryGetValue(gid, out var gName) ? gName : null,
                NormaliseLayer(r.TagLocation),
                touchedZips.TryGetValue(r.PolygonId, out var tz) ? tz : [],
                PolygonApps.Order(r.Apps)))
        ];
    }

    /// <summary>BulkRunPolygonZip rows to DTOs: fully covered first, then by overlap
    /// descending, then zip, so every caller gets one stable order.</summary>
    private static List<BulkPolygonZipDto> ToTouchedZipDtos(IEnumerable<BulkRunPolygonZip> rows) =>
    [
        .. rows.OrderByDescending(z => z.IsFull)
            .ThenByDescending(z => z.OverlapPct)
            .ThenBy(z => z.Zip, StringComparer.Ordinal)
            .Select(z => new BulkPolygonZipDto(z.Zip, z.IsFull, z.OverlapPct))
    ];

    public async Task<BulkPolygonDto?> GetByIdAsync(int id)
    {
        // Retired with the junction (spec 3.4); see GetAllAsync.
        var scheduleNames = new List<string>();

        var row = await Context.BulkRunPolygons
            .AsNoTracking()
            .Where(p => p.PolygonId == id)
            .Select(p => new
            {
                p.PolygonId,
                p.Name,
                p.ColorHex,
                p.SourceType,
                p.SourceCode,
                p.CentroidLatitude,
                p.CentroidLongitude,
                p.Active,
                p.PartiallyIncludedZips,
                p.CreatedUtc,
                p.CreatedBy,
                p.LastModifiedUtc,
                p.UpdatedBy,
                p.ZoneNameId,
                p.PostcodeGroupId,
                p.TagLocation,
                AttachedRouteCount = p.Routes.Count(r => r.Active),
                AttachedRoutes = p.Routes
                    .Where(r => r.Active)
                    .OrderBy(r => r.Name)
                    .Select(r => new BulkPolygonAttachedRouteDto(r.RouteId, r.Name ?? string.Empty))
                    .ToList(),
                Points = p.Points
                    .OrderBy(pt => pt.RingIndex).ThenBy(pt => pt.OrderIndex)
                    .Select(pt => new PolygonPointDto(pt.RingIndex, pt.OrderIndex, pt.Lat, pt.Lng))
                    .ToList(),
                Apps = p.Apps.Select(a => a.AppCode).ToList()
            })
            .FirstOrDefaultAsync();

        if (row is null)
        {
            return null;
        }

        // Single-row hydration for the two name lookups. Cheap - one 1-row
        // query each when the binding exists, skipped when it doesn't.
        string? zoneName = null;
        if (row.ZoneNameId is { } zid)
        {
            zoneName = await Context.ZoneNames.AsNoTracking()
                .Where(z => z.ZoneNameId == zid).Select(z => z.ZoneName1).FirstOrDefaultAsync();
        }
        string? groupName = null;
        if (row.PostcodeGroupId is { } gid)
        {
            groupName = await Context.BulkZonePostcodeGroups.AsNoTracking()
                .Where(g => g.Id == gid).Select(g => g.Name).FirstOrDefaultAsync();
        }
        return new BulkPolygonDto(
            row.PolygonId, row.Name, row.ColorHex, row.SourceType, row.SourceCode,
            row.CentroidLatitude, row.CentroidLongitude, row.Active,
            row.Points, row.AttachedRouteCount, row.AttachedRoutes,
            await GetZoneMembershipsAsync(row.PolygonId),
            row.PartiallyIncludedZips,
            row.CreatedUtc, row.CreatedBy, row.LastModifiedUtc, row.UpdatedBy,
            row.ZoneNameId, row.PostcodeGroupId, scheduleNames,
            zoneName, groupName, NormaliseLayer(row.TagLocation),
            // Read after the overlay on create / reshape (both return through
            // here), so the panel gets the refreshed rows.
            ToTouchedZipDtos(await Context.BulkRunPolygonZips.AsNoTracking()
                .Where(z => z.PolygonId == row.PolygonId).ToListAsync()),
            PolygonApps.Order(row.Apps));
    }

    public async Task<BulkPolygonDto> CreateAsync(CreateBulkPolygonRequest req)
    {
        ValidateName(req.Name);
        ValidatePoints(req.Points);
        var layer = NormaliseLayer(req.Layer);
        ValidateLayer(layer);
        // A new drawing defaults to Schedules (spec 4.3); validated before the insert so a bad
        // code never leaves a half-saved polygon.
        var apps = req.Apps is null ? [PolygonApps.Schedules] : PolygonApps.Normalise(req.Apps);
        var createdBy = CurrentUser();
        var wkt = BuildPolygonWkt(req.Points);

        // The polygon row, its points, the postcode overlay and the app tags are one unit
        // (review C8): if the tag save failed on its own, the polygon would exist with no tags
        // and no picker would ever list it. Every helper below goes through Context.Database,
        // so it runs on this transaction. When the caller already has a transaction open, use
        // a savepoint so a failure here undoes only this create.
        var outerTx = Context.Database.CurrentTransaction;
        await using var ownTx = outerTx is null ? await Context.Database.BeginTransactionAsync() : null;
        if (outerTx is not null)
        {
            await outerTx.CreateSavepointAsync(CreateSavepoint);
        }

        int newId;
        try
        {
            // Insert parent + compute GeographyData in one round-trip so a
            // malformed / self-intersecting ring surfaces atomically (no
            // orphan parent row). MakeValid handles self-intersection;
            // EnvelopeAngle > 90 signals an inverted ring and we ReorientObject
            // (Google Maps click order is CW-in-map-coords which SQL Server
            // reads as "interior = everything outside the shape").
            try
            {
                newId = await InsertPolygonRowAsync(req, layer, wkt, createdBy);
                if (newId == 0)
                {
                    throw new InvalidOperationException("BulkRunPolygon insert did not return an id.");
                }
            }
            catch (SqlException ex)
            {
                throw new InvalidOperationException(
                    $"Bulk polygon insert rejected by SQL Server (likely an invalid geometry): {ex.Message}", ex);
            }

            await InsertPointsAsync(newId, req.Points);
            await RefreshPartiallyIncludedZipsAsync(newId);
            if (apps.Count > 0)
            {
                Context.BulkRunPolygonApps.AddRange(apps.Select(code => new BulkRunPolygonApp
                {
                    PolygonId = newId, AppCode = code, CreatedUtc = DateTime.UtcNow
                }));
                await Context.SaveChangesAsync();
            }

            if (ownTx is not null)
            {
                await ownTx.CommitAsync();
            }
            else
            {
                await outerTx!.ReleaseSavepointAsync(CreateSavepoint);
            }
        }
        catch
        {
            // Our own transaction rolls back when it is disposed uncommitted.
            if (outerTx is not null)
            {
                await outerTx.RollbackToSavepointAsync(CreateSavepoint);
            }

            throw;
        }

        Log.Information(
            "BulkRunPolygon {Id} ({Name}) created; source={Src}, code={Code}, points={PointCount}, apps={Apps}",
            newId, req.Name, req.SourceType, req.SourceCode ?? "(null)", req.Points.Count, string.Join(",", apps));
        return (await GetByIdAsync(newId))! with { PerimeterChanged = apps.Contains(PolygonApps.Perimeter) };
    }

    /// <summary>Raw geography INSERT ... OUTPUT. Protected virtual so a test subclass can stand in
    /// for the SQL-Server-only geography statement. Returns 0 when no id came back.</summary>
    protected virtual async Task<int> InsertPolygonRowAsync(
        CreateBulkPolygonRequest req, string? layer, string wkt, string createdBy)
    {
        var stream = Context.Database
            .SqlQueryRaw<int>(
                """
                DECLARE @Geog geography = geography::STGeomFromText(@wkt, 4326).MakeValid();
                IF @Geog.EnvelopeAngle() > 90 SET @Geog = @Geog.ReorientObject();
                INSERT INTO dbo.tblBulkRunPolygon
                    (Name, SourceType, SourceCode, TagLocation,
                     CentroidLatitude, CentroidLongitude,
                     GeographyData, Active,
                     CreatedUtc, CreatedBy)
                OUTPUT INSERTED.PolygonId AS Value
                VALUES
                    (@name, @sourceType, @sourceCode, @layer,
                     @lat, @lng,
                     @Geog, 1,
                     GETUTCDATE(), @createdBy);
                """,
                new SqlParameter("@name", req.Name.Trim()),
                new SqlParameter("@sourceType", req.SourceType),
                new SqlParameter("@sourceCode",
                    (object?)req.SourceCode?.Trim() ?? DBNull.Value),
                new SqlParameter("@layer", (object?)layer ?? DBNull.Value),
                new SqlParameter("@lat", req.CentroidLatitude),
                new SqlParameter("@lng", req.CentroidLongitude),
                new SqlParameter("@wkt", wkt),
                new SqlParameter("@createdBy", createdBy))
            .AsAsyncEnumerable();

        var newId = 0;
        await foreach (var id in stream) { newId = id; break; }
        return newId;
    }

    public async Task<BulkPolygonDto?> UpdateShapeAsync(int id, UpdateBulkPolygonShapeRequest req)
    {
        ValidatePoints(req.Points);
        var updatedBy = CurrentUser();
        var wkt = BuildPolygonWkt(req.Points);

        // Shape, zone-overlap check, points and overlay are one unit (fix round 4 R1): the
        // check reads the NEW geography from the row (so it runs the very same SQL as
        // AddToZone, after MakeValid / ReorientObject), and a refusal rolls the shape back,
        // leaving the row, its points and its overlay exactly as they were. A caller's open
        // transaction gets a savepoint instead, as in CreateAsync.
        var outerTx = Context.Database.CurrentTransaction;
        await using var ownTx = outerTx is null ? await Context.Database.BeginTransactionAsync() : null;
        if (outerTx is not null)
        {
            await outerTx.CreateSavepointAsync(ReshapeSavepoint);
        }

        try
        {
            if (!await WriteShapeAsync(id, req, wkt, updatedBy))
            {
                // Not found or inactive: nothing was written, so the rollback is a no-op.
                if (outerTx is not null)
                {
                    await outerTx.RollbackToSavepointAsync(ReshapeSavepoint);
                }

                return null;
            }

            await EnsureNoZoneOverlapAfterReshapeAsync(id);

            // Replace the child points wholesale.
            await Context.Database.ExecuteSqlRawAsync(
                "DELETE FROM dbo.tblBulkRunPolygonPoint WHERE PolygonId = @id;",
                new SqlParameter("@id", id));
            await InsertPointsAsync(id, req.Points);
            await RefreshPartiallyIncludedZipsAsync(id);

            if (ownTx is not null)
            {
                await ownTx.CommitAsync();
            }
            else
            {
                await outerTx!.ReleaseSavepointAsync(ReshapeSavepoint);
            }
        }
        catch (Exception ex)
        {
            // A deadlock (1205) means two neighbouring shapes were saved at the same moment:
            // the reshape writes its own row, then reads its neighbours for the overlap check.
            // SQL Server has already rolled the whole transaction back, so there is no
            // savepoint left to return to. Report it as a 400 the operator can act on.
            var deadlock = IsDeadlock(ex);

            // Our own transaction rolls back when it is disposed uncommitted.
            if (outerTx is not null && !deadlock)
            {
                await outerTx.RollbackToSavepointAsync(ReshapeSavepoint);
            }

            if (deadlock)
            {
                throw new InvalidOperationException(
                    "Someone else saved a neighbouring shape at the same moment, so this shape was not saved. Try saving it again.",
                    ex);
            }

            throw;
        }

        Log.Information("BulkRunPolygon {Id} shape updated ({PointCount} points)", id, req.Points.Count);
        return await GetByIdAsync(id);
    }

    /// <summary>The geography UPDATE behind a reshape. False when no active polygon has
    /// this id.</summary>
    private async Task<bool> WriteShapeAsync(int id, UpdateBulkPolygonShapeRequest req, string wkt, string updatedBy)
    {
        int rows;
        try
        {
            rows = await Context.Database.ExecuteSqlRawAsync(
                """
                DECLARE @Geog geography = geography::STGeomFromText(@wkt, 4326).MakeValid();
                IF @Geog.EnvelopeAngle() > 90 SET @Geog = @Geog.ReorientObject();
                UPDATE dbo.tblBulkRunPolygon
                   SET GeographyData     = @Geog,
                       CentroidLatitude  = @lat,
                       CentroidLongitude = @lng,
                       LastModifiedUtc   = GETUTCDATE(),
                       UpdatedBy         = @updatedBy
                 WHERE PolygonId = @id
                   AND Active = 1;
                """,
                new SqlParameter("@wkt", wkt),
                new SqlParameter("@lat", req.CentroidLatitude),
                new SqlParameter("@lng", req.CentroidLongitude),
                new SqlParameter("@updatedBy", updatedBy),
                new SqlParameter("@id", id));
        }
        catch (SqlException ex)
        {
            throw new InvalidOperationException(
                $"Bulk polygon reshape rejected by SQL Server (likely an invalid geometry): {ex.Message}", ex);
        }

        return rows > 0;
    }

    /// <summary>
    /// Reshape applies the same rule as "Add to zone": for every zone group the
    /// polygon is in, its (already written) shape must not share more than the
    /// allowed area with a shape in a different zone of that group. Throws the
    /// AddToZone message on the first clash. A polygon in no zone group is not
    /// checked.
    /// </summary>
    private async Task EnsureNoZoneOverlapAfterReshapeAsync(int polygonId)
    {
        var memberships = await (
                from zp in Context.BulkZonePolygons.AsNoTracking()
                join g in Context.BulkZonePostcodeGroups.AsNoTracking() on zp.PostcodeGroupId equals g.Id
                where zp.Active && zp.PolygonId == polygonId
                orderby g.Name, zp.Zone
                select new { zp.PostcodeGroupId, zp.Zone, GroupName = g.Name })
            .ToListAsync();
        if (memberships.Count == 0)
        {
            return;
        }

        var name = await Context.BulkRunPolygons.AsNoTracking()
            .Where(p => p.PolygonId == polygonId)
            .Select(p => p.Name)
            .FirstAsync();
        foreach (var m in memberships)
        {
            var clash = await FindZoneOverlapAsync(polygonId, m.PostcodeGroupId, m.Zone);
            if (clash != null)
            {
                throw new InvalidOperationException(ZoneClashMessage(name, clash, m.GroupName));
            }
        }
    }

    public async Task<BulkPolygonDto?> UpdateMetaAsync(int id, UpdateBulkPolygonMetaRequest req)
    {
        ValidateName(req.Name);
        var layer = NormaliseLayer(req.Layer);
        ValidateLayer(layer);
        // Null = leave the apps alone (spec 4.3), so older callers that only rename keep working.
        var apps = req.Apps is null ? null : PolygonApps.Normalise(req.Apps);
        var row = await Context.BulkRunPolygons.FirstOrDefaultAsync(p =>
            p.PolygonId == id && p.Active);
        if (row is null)
        {
            return null;
        }

        row.Name = req.Name.Trim();
        row.TagLocation = layer;
        row.LastModifiedUtc = DateTime.UtcNow;
        row.UpdatedBy = CurrentUser();
        var perimeterChanged = false;
        if (apps is not null)
        {
            var existing = await Context.BulkRunPolygonApps.Where(a => a.PolygonId == id).ToListAsync();
            perimeterChanged = ApplyApps(id, existing, apps.Except(existing.Select(e => e.AppCode)),
                existing.Select(e => e.AppCode).Except(apps));
        }
        await Context.SaveChangesAsync();
        Log.Information("BulkRunPolygon {Id} renamed to {Name}, layer {Layer}, apps {Apps}",
            id, row.Name, layer ?? "(none)", apps is null ? "(unchanged)" : string.Join(",", apps));
        return (await GetByIdAsync(id))! with { PerimeterChanged = perimeterChanged };
    }

    /// <summary>Bulk "Used by: Set..." (spec 4.4.2): add then remove apps on many polygons in one
    /// save. Only active polygons are touched; unknown ids are skipped. Naming the same app in
    /// both Add and Remove is refused because the result would depend on order.</summary>
    public async Task<BulkPolygonAppsBulkResult> SetAppsBulkAsync(BulkPolygonAppsBulkRequest req)
    {
        var ids = (req.PolygonIds ?? []).Distinct().ToList();
        if (ids.Count == 0)
        {
            throw new InvalidOperationException("Pick at least one polygon.");
        }

        if (ids.Count > MaxBulkPolygons)
        {
            throw new InvalidOperationException($"At most {MaxBulkPolygons} polygons can be updated at once.");
        }

        var add = PolygonApps.Normalise(req.Add ?? []);
        var remove = PolygonApps.Normalise(req.Remove ?? []);
        var both = add.Intersect(remove).ToList();
        if (both.Count > 0)
        {
            throw new InvalidOperationException($"{string.Join(", ", both)} is both added and removed.");
        }

        if (add.Count == 0 && remove.Count == 0)
        {
            return new BulkPolygonAppsBulkResult(0, false);
        }

        var polygons = await Context.BulkRunPolygons
            .Where(p => ids.Contains(p.PolygonId) && p.Active)
            .ToListAsync();
        var activeIds = polygons.Select(p => p.PolygonId).ToList();
        var existingByPolygon = (await Context.BulkRunPolygonApps
                .Where(a => activeIds.Contains(a.PolygonId))
                .ToListAsync())
            .GroupBy(a => a.PolygonId)
            .ToDictionary(g => g.Key, g => g.ToList());

        var updatedBy = CurrentUser();
        var updated = 0;
        var perimeterChanged = false;
        foreach (var polygon in polygons)
        {
            var existing = existingByPolygon.TryGetValue(polygon.PolygonId, out var list) ? list : [];
            var codes = existing.Select(e => e.AppCode).ToList();
            var toAdd = add.Except(codes).ToList();
            var toRemove = remove.Intersect(codes).ToList();
            if (toAdd.Count == 0 && toRemove.Count == 0)
            {
                continue;
            }

            perimeterChanged |= ApplyApps(polygon.PolygonId, existing, toAdd, toRemove);
            polygon.LastModifiedUtc = DateTime.UtcNow;
            polygon.UpdatedBy = updatedBy;
            updated++;
        }
        await Context.SaveChangesAsync();
        Log.Information(
            "BulkRunPolygon bulk apps: {Updated} of {Requested} polygons changed (add {Add}, remove {Remove}) by {User}",
            updated, ids.Count, string.Join(",", add), string.Join(",", remove), updatedBy);
        return new BulkPolygonAppsBulkResult(updated, perimeterChanged);
    }

    private const int MaxBulkPolygons = 1000;

    private const string CreateSavepoint = "BulkPolygonCreate";

    private const string ReshapeSavepoint = "BulkPolygonReshape";

    /// <summary>True when <paramref name="ex"/> or any inner exception is SQL Server
    /// error 1205 (chosen as deadlock victim).</summary>
    private static bool IsDeadlock(Exception? ex)
    {
        for (; ex is not null; ex = ex.InnerException)
        {
            if (ex is SqlException { Number: 1205 })
            {
                return true;
            }
        }

        return false;
    }

    /// <summary>Stages app row inserts / deletes on the context (caller saves). Returns true when
    /// PERIMETER is among the changes.</summary>
    private bool ApplyApps(int polygonId, List<BulkRunPolygonApp> existing,
        IEnumerable<string> toAdd, IEnumerable<string> toRemove)
    {
        var perimeter = false;
        foreach (var code in toRemove.ToList())
        {
            Context.BulkRunPolygonApps.RemoveRange(existing.Where(e => e.AppCode == code));
            perimeter |= code == PolygonApps.Perimeter;
        }
        foreach (var code in toAdd.ToList())
        {
            Context.BulkRunPolygonApps.Add(new BulkRunPolygonApp
            {
                PolygonId = polygonId, AppCode = code, CreatedUtc = DateTime.UtcNow
            });
            perimeter |= code == PolygonApps.Perimeter;
        }
        return perimeter;
    }

    /// <summary>Layer names are trimmed; blank means "no layer" and is stored as NULL so the
    /// sidebar's no-layer group never splits into "" and NULL.</summary>
    private static string? NormaliseLayer(string? layer)
    {
        var trimmed = layer?.Trim();
        return string.IsNullOrEmpty(trimmed) ? null : trimmed;
    }

    private static void ValidateLayer(string? layer)
    {
        if (layer is not null && layer.Length > 200)
        {
            throw new InvalidOperationException("Bulk polygon layer is limited to 200 characters.");
        }
    }

    /// <summary>Soft delete. Junction rows survive (Active=0 filter on the resolver's join hides them).</summary>
    public async Task<bool> SoftDeleteAsync(int id)
    {
        var row = await Context.BulkRunPolygons.FindAsync(id);
        if (row is null || !row.Active)
        {
            return false;
        }

        row.Active = false;
        row.LastModifiedUtc = DateTime.UtcNow;
        row.UpdatedBy = CurrentUser();
        await Context.SaveChangesAsync();
        Log.Information("BulkRunPolygon {Id} soft-deleted", id);
        return true;
    }

    // ─── HELPERS ───────────────────────────────────────────────────────────

    protected virtual async Task InsertPointsAsync(int polygonId, List<PolygonPointDto> points)
    {
        // Small batches (< 1k vertices in normal use) - individual INSERTs
        // are simpler than table-valued params and adequate at this volume.
        // Wrapped in a single ExecuteSqlRaw per point so parameterisation
        // is safe. Order preserved by (RingIndex, OrderIndex) column pair.
        foreach (var pt in points.OrderBy(p => p.RingIndex).ThenBy(p => p.OrderIndex))
        {
            await Context.Database.ExecuteSqlRawAsync(
                "INSERT INTO dbo.tblBulkRunPolygonPoint (PolygonId, RingIndex, OrderIndex, Lat, Lng) VALUES (@pid, @ri, @oi, @lat, @lng);",
                new SqlParameter("@pid", polygonId),
                new SqlParameter("@ri", pt.RingIndex),
                new SqlParameter("@oi", pt.OrderIndex),
                new SqlParameter("@lat", pt.Lat),
                new SqlParameter("@lng", pt.Lng));
        }
    }

    /// <summary>
    /// Place a polygon in a zone of a zone group (custom-polygons spec 3.1).
    ///
    /// Refuses when the shape shares area with another polygon that is already
    /// in a DIFFERENT zone of the same group, naming it, its zone and the
    /// overlap size (spec 3.6, shared-border spec 3.1). Touching (a shared
    /// edge, part of one, or a vertex) is not overlap and is allowed. Overlap is
    /// prevented where shapes are authored rather than resolved at booking
    /// time, because two different zones for one point is a pricing question
    /// nobody can answer after the fact. Same-zone overlap is allowed: it is
    /// harmless, both answers agree.
    ///
    /// Overlap with a whole postcode is NOT checked, deliberately. Resolution
    /// rule 1 means a postcode that is already in a zone always wins, so a
    /// polygon can never contradict it.
    /// </summary>
    public async Task<BulkPolygonZoneMembershipDto> AddToZoneAsync(
        int polygonId, int postcodeGroupId, int zone, string actor)
    {
        var polygon = await Context.BulkRunPolygons
            .FirstOrDefaultAsync(p => p.PolygonId == polygonId)
            ?? throw new InvalidOperationException($"Polygon {polygonId} not found.");
        var group = await Context.BulkZonePostcodeGroups.AsNoTracking()
            .FirstOrDefaultAsync(g => g.Id == postcodeGroupId)
            ?? throw new InvalidOperationException($"Zone group {postcodeGroupId} not found.");

        var existing = await Context.BulkZonePolygons
            .FirstOrDefaultAsync(z => z.PolygonId == polygonId && z.PostcodeGroupId == postcodeGroupId);
        if (existing is { Active: true } && existing.Zone == zone)
        {
            return (await GetZoneMembershipsAsync(polygonId)).First(m => m.Id == existing.Id);
        }

        var clash = await FindZoneOverlapAsync(polygonId, postcodeGroupId, zone);
        if (clash != null)
        {
            throw new InvalidOperationException(ZoneClashMessage(polygon.Name, clash, group.Name));
        }

        if (existing != null)
        {
            existing.Zone = zone;
            existing.Active = true;
        }
        else
        {
            existing = new BulkZonePolygon
            {
                PolygonId = polygonId,
                PostcodeGroupId = postcodeGroupId,
                Zone = zone,
                Active = true,
                CreatedUtc = DateTime.UtcNow,
                CreatedBy = actor
            };
            Context.BulkZonePolygons.Add(existing);
        }
        // Zone groups are the Schedules axis: a shape placed in a zone joins the
        // Schedules pickers in the same save (perimeter spec 4.5, Q1).
        await PolygonAppTags.EnsureAsync(Context, [polygonId], PolygonApps.Schedules);
        // Part F: placing or re-zoning a shape changes the group's members.
        await ZoneGroupStamp.StampAsync(
            Context, ScheduleHeaderStamp.ContactId(httpContextAccessor.HttpContext?.User), postcodeGroupId);
        await Context.SaveChangesAsync();
        Log.Information(
            "BulkZonePolygon: polygon {PolygonId} placed in zone {Zone} of group {GroupId} by {Actor}",
            polygonId, zone, postcodeGroupId, actor);
        return (await GetZoneMembershipsAsync(polygonId)).First(m => m.Id == existing.Id);
    }

    /// <summary>Remove a polygon from a zone group.</summary>
    public async Task<bool> RemoveFromZoneAsync(int membershipId)
    {
        var row = await Context.BulkZonePolygons.FirstOrDefaultAsync(z => z.Id == membershipId);
        if (row == null)
        {
            return false;
        }

        Context.BulkZonePolygons.Remove(row);
        await ZoneGroupStamp.StampAsync(
            Context, ScheduleHeaderStamp.ContactId(httpContextAccessor.HttpContext?.User), row.PostcodeGroupId);
        await Context.SaveChangesAsync();
        Log.Information("BulkZonePolygon {Id} removed", membershipId);
        return true;
    }

    /// <summary>
    /// The polygon in the same zone group but a different zone that shares the
    /// most AREA with this one, or null when there is no clash. Touching shapes
    /// (shared edge or vertex) intersect with zero area, and snapped edges leave
    /// slivers of a few m2, so a clash needs the shared area to exceed BOTH
    /// <see cref="ZoneOverlapMinM2"/> and <see cref="ZoneOverlapMinPct"/> of the
    /// smaller shape (shared-border spec 3.1). STIntersects stays as the cheap
    /// pre-filter, so STIntersection only runs on real neighbours. Geometry
    /// lives in SQL; EF has no spatial translation for this provider.
    /// </summary>
    private async Task<ZoneOverlapRow?> FindZoneOverlapAsync(int polygonId, int postcodeGroupId, int zone)
    {
        const string sql = @"
            SELECT TOP 1 other.Name, bzp.Zone, ov.Area AS OverlapM2
            FROM dbo.BulkZonePolygon bzp
            JOIN dbo.tblBulkRunPolygon other ON other.PolygonId = bzp.PolygonId
            CROSS JOIN dbo.tblBulkRunPolygon me
            CROSS APPLY (SELECT CASE WHEN me.GeographyData.STIntersects(other.GeographyData) = 1
                                     THEN me.GeographyData.STIntersection(other.GeographyData).STArea()
                                     ELSE 0 END AS Area) ov
            WHERE me.PolygonId = @polygonId
              AND bzp.PostcodeGroupId = @groupId
              AND bzp.Active = 1
              AND bzp.Zone <> @zone
              AND bzp.PolygonId <> @polygonId
              AND ISNULL(other.Active, 0) = 1
              AND me.GeographyData IS NOT NULL
              AND other.GeographyData IS NOT NULL
              AND me.GeographyData.STIntersects(other.GeographyData) = 1
              AND ov.Area > @minM2
              AND ov.Area > @minPct / 100.0 *
                  CASE WHEN me.GeographyData.STArea() < other.GeographyData.STArea()
                       THEN me.GeographyData.STArea() ELSE other.GeographyData.STArea() END
            ORDER BY ov.Area DESC, bzp.Zone, other.PolygonId";
        var rows = await Context.Database.SqlQueryRaw<ZoneOverlapRow>(
                sql,
                new SqlParameter("@polygonId", polygonId),
                new SqlParameter("@groupId", postcodeGroupId),
                new SqlParameter("@zone", zone),
                new SqlParameter("@minM2", ZoneOverlapMinM2),
                new SqlParameter("@minPct", ZoneOverlapMinPct))
            .ToListAsync();
        return rows.FirstOrDefault();
    }

    /// <summary>The refusal shared by "Add to zone" and reshape.</summary>
    private static string ZoneClashMessage(string polygonName, ZoneOverlapRow clash, string groupName) =>
        $"\"{polygonName}\" overlaps \"{clash.Name}\" (Zone {clash.Zone} of {groupName}) "
        + $"by about {FormatOverlapArea(clash.OverlapM2)}. Shapes in different zones can "
        + "touch but not overlap. Reshape one of them, or put both in the same zone.";

    /// <summary>Overlap size for the zone-clash message: m² rounded to 10, or
    /// hectares to one decimal (with a thousands separator) once that rounded
    /// figure reaches 10,000 m², so nothing ever reads "10,000 m²".</summary>
    public static string FormatOverlapArea(double m2)
    {
        var rounded = Math.Round(m2 / 10, MidpointRounding.AwayFromZero) * 10;
        return rounded >= 10_000
            ? (m2 / 10_000).ToString("#,0.#", CultureInfo.InvariantCulture) + " ha"
            : rounded.ToString("#,0", CultureInfo.InvariantCulture) + " m²";
    }

    /// <summary>
    /// Zone memberships for one polygon (custom-polygons spec 3.1). The list
    /// endpoint batches this for every shape; this overload serves the
    /// single-shape read.
    /// </summary>
    private async Task<List<BulkPolygonZoneMembershipDto>> GetZoneMembershipsAsync(int polygonId)
    {
        return
        [
            .. (await (
                from zp in Context.BulkZonePolygons.AsNoTracking()
                join g in Context.BulkZonePostcodeGroups.AsNoTracking() on zp.PostcodeGroupId equals g.Id
                join d in Context.TblBulkRegions.AsNoTracking() on g.DepotId equals d.BulkRegionId into dd
                from d in dd.DefaultIfEmpty()
                where zp.Active && zp.PolygonId == polygonId
                select new
                {
                    zp.Id, zp.PostcodeGroupId, GroupName = g.Name,
                    g.DepotId, DepotName = d.Name, zp.Zone
                }).ToListAsync())
            .Select(x => new BulkPolygonZoneMembershipDto(
                x.Id, x.PostcodeGroupId, x.GroupName, x.DepotId ?? 0,
                x.DepotName ?? $"#{x.DepotId}", x.Zone))
            .OrderBy(x => x.DepotName).ThenBy(x => x.Zone)
        ];
    }

    /// <summary>Re-run the overlay for every polygon that has a shape.
    /// Backfill for BulkRunPolygonZip.IsFull / OverlapPct and sliver rows.
    /// Returns the number of polygons processed.</summary>
    public async Task<int> RefreshAllOverlaysAsync()
    {
        var ids = await Context.Database
            .SqlQueryRaw<int>(
                "SELECT PolygonId AS Value FROM dbo.tblBulkRunPolygon WHERE GeographyData IS NOT NULL")
            .ToListAsync();
        foreach (var id in ids)
            await RefreshPartiallyIncludedZipsAsync(id);
        return ids.Count;
    }

    /// <summary>Overlay the polygon's stored geography against dbo.ZipPolygon
    /// and persist the intersecting zip list into PartiallyIncludedZips.
    /// Storage format: leading + trailing commas so
    /// UTL_stpRouteAutoAssign_ResolveOneSide can match by
    /// `LIKE '%,<zip>,%'` without prefix-collision (1234 vs 12345).
    /// Called after Create + Reshape - runs one round-trip so the caller
    /// pays for the overlay only when the geometry actually changed.
    /// Silently no-ops when the shape overlaps zero ZipPolygon rows
    /// (column left NULL).</summary>
    protected virtual async Task RefreshPartiallyIncludedZipsAsync(int polygonId)
    {
        var overlaps = new List<ZipOverlapRow>();
        try
        {
            // Polygon zones in rating: the SAME overlay now also yields every
            // zip the shape intersects with area > 0 (no 10% floor) plus its
            // overlap %, which is persisted to BulkRunPolygonZip below.
            // PartiallyIncludedZips keeps the 10% rule (filtered in C#) so
            // the route resolver is unchanged.
            // Include a zip in the derived list only when it MEANINGFULLY
            // overlaps the polygon - i.e. the intersection area is at least
            // 10% of that zip's own area OR the polygon completely engulfs
            // the zip. Bare STIntersects was too permissive: neighbouring
            // zips share edges cleanly at their borders, so unioning two
            // adjacent zips (e.g. 94575 + 94556) produced a polygon whose
            // boundary touched EVERY neighbour, and every neighbour got
            // listed as "partially included" even though 0 area actually
            // fell inside. Under the resolver's zip-pre-filter this meant
            // false-positive candidate shapes and unnecessary STIntersects
            // work at booking time. The 10% threshold aligns
            // "partially included" with operator intuition ("this zip is
            // meaningfully covered by the polygon"). Fully-contained zips
            // are always included via the STWithin short-circuit.
            var stream = Context.Database
                .SqlQueryRaw<ZipOverlapRow>(
                    """
                    DECLARE @Poly geography =
                        (SELECT p.GeographyData FROM dbo.tblBulkRunPolygon p
                         WHERE p.PolygonId = @id);
                    SELECT zp.Zip AS Zip,
                           -- Percent of the zip's own area inside the shape.
                           -- STWithin short-circuits to 100 (avoids the
                           -- STIntersection cost when clearly inside).
                           -- Summed per Zip in case a zip has several parts.
                           CAST(100.0 * SUM(x.Area)
                                / NULLIF(SUM(zp.GeographyData.STArea()), 0)
                                AS float) AS OverlapPct
                    FROM dbo.ZipPolygon zp
                    CROSS APPLY (
                        SELECT CASE WHEN zp.GeographyData.STWithin(@Poly) = 1
                                    THEN zp.GeographyData.STArea()
                                    ELSE zp.GeographyData.STIntersection(@Poly).STArea()
                               END AS Area
                    ) x
                    WHERE zp.GeographyData IS NOT NULL
                      AND zp.Zip IS NOT NULL
                      AND zp.GeographyData.STIntersects(@Poly) = 1
                    GROUP BY zp.Zip
                    -- Excludes edge-only touches (intersection area = 0).
                    HAVING SUM(x.Area) > 0
                    """,
                    new SqlParameter("@id", polygonId))
                .AsAsyncEnumerable();
            await foreach (var z in stream)
            {
                if (!string.IsNullOrWhiteSpace(z.Zip))
                {
                    overlaps.Add(new ZipOverlapRow
                    {
                        Zip = z.Zip.Trim(),
                        OverlapPct = Math.Min(z.OverlapPct, 100d)
                    });
                }
            }
        }
        catch (SqlException ex)
        {
            // Overlay failed (rare - typically a malformed source shape).
            // Log and leave the column untouched. Resolver falls through
            // to spatial-only pass when the pre-filter column is NULL.
            // Error, not Warning: BulkRunPolygonZip is left stale too, and a
            // polygon with stale rows silently mis-rates once polygon zone
            // rating is on.
            Log.Error(ex,
                "PartiallyIncludedZips/BulkRunPolygonZip overlay failed for BulkRunPolygon {Id}; leaving both untouched",
                polygonId);
            return;
        }

        // Dedupe case-insensitively, keeping the largest overlap.
        var byZip = overlaps
            .GroupBy(o => o.Zip, StringComparer.OrdinalIgnoreCase)
            .Select(g => g.OrderByDescending(o => o.OverlapPct).First())
            .ToList();

        // PartiallyIncludedZips keeps the original 10% rule (STWithin counts
        // as 100%), so the route resolver sees exactly what it did before.
        var zips = byZip
            .Where(o => o.OverlapPct >= PartialZipMinOverlapPct)
            .Select(o => o.Zip)
            .ToList();

        var packed = zips.Count == 0
            ? null
            : "," + string.Join(",",
                zips.Distinct(StringComparer.OrdinalIgnoreCase)
                    .OrderBy(z => z, StringComparer.Ordinal))
              + ",";

        await Context.Database.ExecuteSqlRawAsync(
            "UPDATE dbo.tblBulkRunPolygon SET PartiallyIncludedZips = @z WHERE PolygonId = @id",
            new SqlParameter("@z", (object?)packed ?? DBNull.Value),
            new SqlParameter("@id", polygonId));

        // Keep the normalised twin in step (polygons spec 3.5). The packed
        // column above is what the route resolver still reads; this table is
        // what booking-time resolution rule 2 will seek, because
        // LIKE '%,pc,%' over every shape is a nationwide scan on the booking
        // path. Rewritten wholesale for this polygon so a shape that loses a
        // postcode loses the row too.
        await Context.Database.ExecuteSqlRawAsync(
            "DELETE FROM dbo.BulkRunPolygonZip WHERE PolygonId = @id",
            new SqlParameter("@id", polygonId));
        // Every intersecting zip (not just the 10% set). IsFull = >= 99%
        // inside, so rating needs no coordinates for it. One set-based insert
        // via JSON rather than a round-trip per zip.
        var rows = byZip
            .Where(o => o.Zip.Length <= 10)   // column is VARCHAR(10)
            .Select(o => new
            {
                zip = o.Zip,
                isFull = o.OverlapPct >= FullZipMinOverlapPct,
                overlapPct = Math.Round(o.OverlapPct, 2)
            })
            .ToList();
        if (rows.Count > 0)
        {
            await Context.Database.ExecuteSqlRawAsync(
                """
                INSERT INTO dbo.BulkRunPolygonZip (PolygonId, Zip, IsFull, OverlapPct)
                SELECT @id, j.Zip, j.IsFull, j.OverlapPct
                FROM OPENJSON(@json) WITH (
                    Zip        varchar(10)  '$.zip',
                    IsFull     bit          '$.isFull',
                    OverlapPct decimal(5,2) '$.overlapPct') j
                """,
                new SqlParameter("@id", polygonId),
                new SqlParameter("@json", System.Text.Json.JsonSerializer.Serialize(rows)));
        }

        Log.Information(
            "BulkRunPolygon {Id} overlay refreshed - {ZipCount} partially-included zip(s), {RowCount} BulkRunPolygonZip row(s)",
            polygonId, zips.Count, rows.Count);
    }

    /// <summary>Resolver prefilter threshold: PartiallyIncludedZips keeps zips
    /// overlapping by at least this % (route resolver relies on it).</summary>
    private const double PartialZipMinOverlapPct = 10d;

    /// <summary>A zip at least this % inside the shape is "full" for polygon
    /// zone rating (tolerates simplification noise vs strict STWithin). A
    /// postcode copy is rarely exactly 100%: 3000 came out 100, 2060 99.27.</summary>
    private const double FullZipMinOverlapPct = 99d;

    /// <summary>"Add to zone" and reshape refuse a shape only when the area it shares with
    /// a shape in a different zone of the same group exceeds this many m2 AND
    /// <see cref="ZoneOverlapMinPct"/> of the smaller shape (shared-border spec
    /// 3.1). A shared edge or vertex has area 0; snapped-edge slivers stay
    /// well under both.</summary>
    private const double ZoneOverlapMinM2 = 500d;

    /// <summary>Percent (0.5 = half of one percent) of the smaller shape's area;
    /// see <see cref="ZoneOverlapMinM2"/>.</summary>
    private const double ZoneOverlapMinPct = 0.5d;

    internal sealed class ZoneOverlapRow
    {
        public string Name { get; set; } = "";
        public int Zone { get; set; }
        public double OverlapM2 { get; set; }
    }

    internal sealed class ZipOverlapRow
    {
        public string Zip { get; set; } = "";
        public double OverlapPct { get; set; }
    }

    private static void ValidateName(string name)
    {
        if (string.IsNullOrWhiteSpace(name))
        {
            throw new InvalidOperationException("Bulk polygon name is required.");
        }

        if (name.Trim().Length > 200)
        {
            throw new InvalidOperationException("Bulk polygon name is limited to 200 characters.");
        }
    }

    private static void ValidatePoints(List<PolygonPointDto> points)
    {
        if (points is null || points.Count < 3)
        {
            throw new InvalidOperationException("A polygon needs at least 3 vertices.");
        }
    }

    /// <summary>Assemble a WKT string from a points list, auto-closing every
    /// ring. Handles the full range:
    ///   - Single ring       -> POLYGON((...))
    ///   - Outer + holes     -> POLYGON((outer), (hole1), (hole2))
    ///   - Multi-piece union -> MULTIPOLYGON(((piece1)), ((piece2 outer), (piece2 hole)))
    ///
    /// Piece boundaries are inferred from ring winding order: a CCW ring
    /// starts a new piece (outer); subsequent CW rings attach as holes to
    /// the current piece; the next CCW starts the next piece. This mirrors
    /// Google Maps' Polygon.setPaths() interpretation, so the frontend and
    /// backend agree without an explicit "is this a hole" flag on each
    /// point row.
    ///
    /// SQL Server's `.MakeValid()` + `.ReorientObject()` normalise the
    /// final geography so a slightly wrong ordering still produces a
    /// valid geography (albeit possibly with pieces merged or holes
    /// dropped). Winding is computed via signed area (shoelace formula).</summary>
    private static string BuildPolygonWkt(List<PolygonPointDto> points)
    {
        // Group points by ring, preserving ring order.
        var ringsInOrder = points
            .GroupBy(p => p.RingIndex)
            .OrderBy(g => g.Key)
            .Select(g => g.OrderBy(p => p.OrderIndex).ToList())
            .Where(r => r.Count >= 3)
            .ToList();

        if (ringsInOrder.Count == 0)
        {
            throw new InvalidOperationException("BuildPolygonWkt: no rings with >= 3 vertices.");
        }

        // Group rings into pieces. First ring starts piece 0 as its outer;
        // subsequent CCW rings start new pieces; CW rings attach as holes
        // to the current piece.
        var pieces = new List<List<List<PolygonPointDto>>>();
        foreach (var ring in ringsInOrder)
        {
            var isCcw = SignedRingArea(ring) > 0;
            if (pieces.Count == 0 || isCcw)
            {
                pieces.Add([ring]);
            }
            else
            {
                pieces[^1].Add(ring); // CW ring - hole of the current piece.
            }
        }

        var inv = CultureInfo.InvariantCulture;
        var sb = new StringBuilder();
        var isMulti = pieces.Count > 1;

        if (isMulti)
        {
            // MULTIPOLYGON(((outer), (hole)), ((outer2)))
            sb.Append("MULTIPOLYGON(");
            for (var p = 0; p < pieces.Count; p++)
            {
                if (p > 0)
                {
                    sb.Append(", ");
                }

                sb.Append('(');
                var piece = pieces[p];
                for (var r = 0; r < piece.Count; r++)
                {
                    if (r > 0)
                    {
                        sb.Append(", ");
                    }

                    AppendRing(piece[r]);
                }
                sb.Append(')');
            }
            sb.Append(')');
        }
        else
        {
            // POLYGON((outer), (hole1), (hole2))
            sb.Append("POLYGON(");
            var piece = pieces[0];
            for (var r = 0; r < piece.Count; r++)
            {
                if (r > 0)
                {
                    sb.Append(", ");
                }

                AppendRing(piece[r]);
            }
            sb.Append(')');
        }
        return sb.ToString();

        // Local helper: append one ring's coordinate sequence as `(x y, x y, ...)`,
        // auto-closing if the ring doesn't already close.
        void AppendRing(List<PolygonPointDto> ring)
        {
            sb.Append('(');
            for (var i = 0; i < ring.Count; i++)
            {
                if (i > 0)
                {
                    sb.Append(", ");
                }

                sb.Append(ring[i].Lng.ToString(inv)).Append(' ').Append(ring[i].Lat.ToString(inv));
            }
            var first = ring[0];
            var last = ring[^1];
            if (first.Lat != last.Lat || first.Lng != last.Lng)
            {
                sb.Append(", ").Append(first.Lng.ToString(inv)).Append(' ').Append(first.Lat.ToString(inv));
            }

            sb.Append(')');
        }
    }

    /// <summary>Shoelace signed area. Positive = CCW, negative = CW. Uses
    /// (lng, lat) as (x, y) - planar approximation is fine for winding
    /// detection at continental / city scale.</summary>
    private static double SignedRingArea(List<PolygonPointDto> ring)
    {
        double sum = 0;
        for (var i = 0; i < ring.Count; i++)
        {
            var a = ring[i];
            var b = ring[(i + 1) % ring.Count];
            sum += (b.Lng - a.Lng) * (b.Lat + a.Lat);
        }
        // Shoelace as written gives sign inverted for our y-up convention;
        // flip so positive = CCW.
        return -sum / 2.0;
    }

    private string CurrentUser()
    {
        var user = httpContextAccessor.HttpContext?.User;
        return user?.FindFirstValue(ClaimTypes.Email)
            ?? user?.FindFirstValue(ClaimTypes.Name)
            ?? "system";
    }
}
