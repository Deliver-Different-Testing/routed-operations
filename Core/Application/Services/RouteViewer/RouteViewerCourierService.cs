// Courier read-side + GPS lookup service for Route Viewer. Wraps
// RVW_stpActiveCouriers / RVW_stpCourierActive / RVW_stpCourierPositions_Envelope /
// RVW_stpCourierLastPosition + MAP_stpCourierGPS_CourierTimeTrace_New. All six endpoints
// short-circuit to empty for NP users -
// per master Section 3.4, NP sessions do not see courier data at all
// (the NP portal client is not the courier's home tenant).
//
// KNOWN LANDMINE (T.7): RVW_stpCourierActive uses
// `ORDER BY CONVERT(int, Code)` which throws on any non-numeric
// courier code. Route Viewer preserves the SP contract verbatim; the
// Section Z decision on whether to patch the SP to TRY_CONVERT is a
// stakeholder call, not a service-layer one.
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.RouteViewer;
using RoutedOperations.Core.Application.Services.Np;
using RoutedOperations.Core.Application.Services.Branches;
using RoutedOperations.Core.Application.Services.Courier;
using RoutedOperations.Core.Domain;

namespace RoutedOperations.Core.Application.Services.RouteViewer;

public class RouteViewerCourierService(
    IDbContextFactory<DynamicDespatchDbContext> contextFactory,
    INpScopeResolver scopeResolver,
    IBranchScopeGuard branchGuard,
    ILogger<RouteViewerCourierService> logger,
    IHttpContextAccessor? httpContextAccessor = null) : BaseService(contextFactory)
{
    /// <summary>GET /api/runviewer/couriers?runDate= - all active
    /// couriers for the picker. SP result: courierID, courierCode,
    /// courierName, courier (combined), Fleet, ActiveJobs, Available.
    /// VehicleType is NOT returned by this SP - stays default on the
    /// public DTO.</summary>
    public async Task<List<CourierListDto>> GetActiveCouriersAsync(DateTime? runDate)
    {
        var scope = await scopeResolver.ResolveAsync();
        if (!scope.IsAdmin)
        {
            return [];
        }

        var raw = await RunActiveCouriersSpAsync(runDate);

        // M4d: the proc does not know AgentKind, so drop Client Driver couriers here.
        var clientDrivers = await Context.ClientDriverCourierIdsAsync(raw.Select(r => r.courierID));

        // Branches B2: branch-limited staff see only couriers in their branches.
        return await branchGuard.FilterCourierRowsAsync(
            [.. raw.Where(r => !clientDrivers.Contains(r.courierID)).Select(MapCourier)], c => c.CourierId);
    }

    /// <summary>Runs RVW_stpActiveCouriers. Virtual so tests can supply rows.</summary>
    protected virtual Task<List<RawCourierRow>> RunActiveCouriersSpAsync(DateTime? runDate) =>
        Context.Database.SqlQueryRaw<RawCourierRow>(
            @"EXEC dbo.RVW_stpActiveCouriers @RunDate = @RunDate",
            SpParam.Of("@RunDate", runDate))
            .ToListAsync();

    /// <summary>GET /api/runviewer/couriers/search?q= - typeahead
    /// search for the Top Up dialog + Assign Route dialog.
    /// KNOWN LANDMINE T.7: SP uses CONVERT(int, Code) in ORDER BY.</summary>
    public async Task<List<CourierListDto>> SearchActiveCouriersAsync(string? searchTerm)
    {
        var scope = await scopeResolver.ResolveAsync();
        if (!scope.IsAdmin)
        {
            return [];
        }

        // Search SP has a DIFFERENT shape (returns just ID + Text - one
        // combined display string, no per-field breakdown). Different
        // row class avoids trying to bind ActiveJobs / Fleet / Available
        // which aren't returned here.
        var raw = await RunCourierSearchSpAsync(searchTerm);

        // M4d: the proc does not know AgentKind, so drop Client Driver couriers here.
        var clientDrivers = await Context.ClientDriverCourierIdsAsync(raw.Select(r => r.ID));
        raw = [.. raw.Where(r => !clientDrivers.Contains(r.ID))];

        // #816: the SP returns only ID + Text, but the run menu's
        // Re-assign / Pre-assign picker needs each courier's code (the
        // run-level SPs take @CourierCode). Look the codes up by ID.
        var ids = raw.Select(r => r.ID).Distinct().ToList();
        var codes = ids.Count == 0
            ? new Dictionary<int, string?>()
            : await Context.TucCouriers
                .AsNoTracking()
                .Where(c => ids.Contains(c.UccrId))
                .Select(c => new { c.UccrId, c.Code })
                .ToDictionaryAsync(c => c.UccrId, c => c.Code);

        return await branchGuard.FilterCourierRowsAsync([
            .. raw.Select(r => new CourierListDto
            {
                CourierId = r.ID,
                Name = r.Text,
                Code = codes.TryGetValue(r.ID, out var code) && !string.IsNullOrWhiteSpace(code)
                    ? code.Trim()
                    : null
            })
        ], c => c.CourierId);
    }

    /// <summary>Runs RVW_stpCourierActive. Virtual so tests can supply
    /// rows (the SP cannot run under EF InMemory).</summary>
    protected virtual Task<List<RawCourierSearchRow>> RunCourierSearchSpAsync(string? searchTerm) =>
        Context.Database.SqlQueryRaw<RawCourierSearchRow>(
            @"EXEC dbo.RVW_stpCourierActive @SearchTerm = @SearchTerm",
            SpParam.Of("@SearchTerm", searchTerm))
            .ToListAsync();

    protected class RawCourierSearchRow
    {
        public int ID { get; set; }
        public string? Text { get; set; }
    }

    private static CourierListDto MapCourier(RawCourierRow r) => new()
    {
        CourierId = r.courierID,
        Code = r.courierCode,
        Name = r.courierName,
        Fleet = r.Fleet,
        ActiveJobs = r.ActiveJobs,
        IsAvailable = r.Available
    };

    protected class RawCourierRow
    {
        public int courierID { get; set; }
        public string? courierCode { get; set; }
        public string? courierName { get; set; }
        public string? courier { get; set; }
        public string? Fleet { get; set; }
        public int ActiveJobs { get; set; }
        public bool Available { get; set; }
    }

    /// <summary>GET /api/runviewer/couriers/position?jobId= - the
    /// current-job courier's last GPS ping today. Refreshed on the
    /// 15s poll.</summary>
    public async Task<CourierPositionDto?> GetCourierPositionAsync(int jobId)
    {
        var scope = await scopeResolver.ResolveAsync();
        if (!scope.IsAdmin)
        {
            return null;
        }

        // Branches B2: the job must be in the caller's branches; otherwise no position is returned.
        try { await branchGuard.EnsureTucJobInScopeAsync(jobId); }
        catch (BranchScopeException) { return null; }

        // The job's courier at their latest fix today, via RVW_stpCourierLastPosition. This used to
        // run MAP_stpCourierGPS_LastPositionToday_ByJobID with FirstOrDefaultAsync over the EXEC,
        // which EF refuses (non-composable SQL), so "Track" 500'd on every call (urgent prod,
        // 1 Dec 2026). That legacy proc's columns (Longitude, Latitude, Time, Status, ...) do not
        // match this DTO either.
        var courierId = await LookupJobCourierIdAsync(jobId);
        if (courierId is null or <= 0)
        {
            return null;
        }

        var rows = await QueryLastPositionAsync(courierId.Value);
        rows = await branchGuard.FilterCourierRowsAsync(rows, c => c.CourierId);
        var fix = rows.FirstOrDefault(r => r.Latitude is not null && r.Longitude is not null);
        return fix is null ? null : new CourierPositionDto
        {
            CourierId = fix.CourierId,
            CourierCode = fix.CourierCode,
            Latitude = fix.Latitude,
            Longitude = fix.Longitude,
            Timestamp = await ToTenantClockAsync(fix.Timestamp)
        };
    }

    /// <summary>
    /// The courier doing the job (tucJob.ucjbCourierID), resolved the way the legacy
    /// MAP_stpCourierGPS_LastPositionToday_ByJobID did: a parent job (dbo.UTL_fncJob_HasChildren,
    /// UT jobs take the "...2" leg) or a baggage parent (dbo.UTL_IsBaggageJob, child via
    /// ucjbRefJobID) carries no courier itself, so Track reads the courier of its non-void child.
    /// The legacy proc picked an arbitrary child when there were several; this prefers a child
    /// with a courier, then the highest ucjbID, so the answer is stable. Uses the same DB
    /// functions as legacy rather than re-implementing the multibox / baggage-airline rules.
    /// Not composable (DECLARE / IF), so it is materialised with ToListAsync.
    /// Virtual so tests can supply it.
    /// </summary>
    protected virtual async Task<int?> LookupJobCourierIdAsync(int jobId)
    {
        var rows = await Context.Database.SqlQueryRaw<int?>(JobCourierSql, SpParam.Of("@JobID", jobId))
            .ToListAsync();
        return rows.FirstOrDefault();
    }

    private const string JobCourierSql = @"SET NOCOUNT ON;
DECLARE @Id int = @JobID, @ChildJobID int = 0;
IF dbo.UTL_fncJob_HasChildren(@Id) = 1
    SELECT TOP (1) @ChildJobID = ucjbID FROM dbo.tucJob
    WHERE ParentID = @Id AND ucjbID <> @Id AND ucjbVoid = 0
      AND ucjbNumber LIKE CASE WHEN ucjbSpeed = 35 THEN '%2' ELSE '%' END
    ORDER BY CASE WHEN ucjbCourierID > 0 THEN 0 ELSE 1 END, ucjbID DESC;
ELSE IF dbo.UTL_IsBaggageJob(@Id) = 1
    SELECT TOP (1) @ChildJobID = ucjbID FROM dbo.tucJob
    WHERE ucjbRefJobID = @Id AND ucjbID <> @Id AND ucjbVoid = 0
    ORDER BY CASE WHEN ucjbCourierID > 0 THEN 0 ELSE 1 END, ucjbID DESC;
IF ISNULL(@ChildJobID, 0) > 0 SET @Id = @ChildJobID;
SELECT ucjbCourierID AS [Value] FROM dbo.tucJob WHERE ucjbID = @Id;";

    /// <summary>GET /api/runviewer/couriers/available?minLng&minLat&maxLng&maxLat
    /// All active courier positions inside the map viewport bounding
    /// box. Feeds the "All Couriers" map toggle. Refreshed on the 25s
    /// poll when the toggle is on.</summary>
    public async Task<List<AvailableCourierPositionDto>> GetAvailableCourierPositionsAsync(
        decimal minLng, decimal minLat, decimal maxLng, decimal maxLat)
    {
        var scope = await scopeResolver.ResolveAsync();
        if (!scope.IsAdmin)
        {
            return [];
        }

        // Cheetah R3 (2026-11-28): MAP_stpEnvelope returns columns this DTO does not have and drops
        // US couriers (PolygonID NULL), so the endpoint 500'd on Cheetah. RVW_stpCourierPositions_Envelope
        // returns exactly the six DTO columns (migration 20261128100000).
        var positions = await QueryEnvelopeAsync(minLng, minLat, maxLng, maxLat);

        var visible = await branchGuard.FilterCourierRowsAsync(positions, c => c.CourierId);
        await ToTenantClockAsync(visible);
        return visible;
    }

    protected virtual Task<List<AvailableCourierPositionDto>> QueryEnvelopeAsync(
        decimal minLng, decimal minLat, decimal maxLng, decimal maxLat) =>
        Context.Database.SqlQueryRaw<AvailableCourierPositionDto>(
            @"EXEC dbo.RVW_stpCourierPositions_Envelope @MinLng, @MinLat, @MaxLng, @MaxLat",
            SpParam.Of("@MinLng", minLng),
            SpParam.Of("@MinLat", minLat),
            SpParam.Of("@MaxLng", maxLng),
            SpParam.Of("@MaxLat", maxLat))
            .ToListAsync();

    /// <summary>GET /api/runviewer/couriers/last-position?courierId= - one
    /// courier's latest GPS fix today (server date), so the selected run's driver shows on the
    /// map even when the viewport envelope does not include them (Cheetah R3).
    /// Null for NP sessions, couriers outside the caller's branches, or no fix.</summary>
    public async Task<AvailableCourierPositionDto?> GetCourierLastPositionAsync(int courierId)
    {
        if (courierId <= 0)
        {
            return null;
        }

        var scope = await scopeResolver.ResolveAsync();
        if (!scope.IsAdmin)
        {
            return null;
        }

        var rows = await QueryLastPositionAsync(courierId);
        rows = await branchGuard.FilterCourierRowsAsync(rows, c => c.CourierId);
        var fix = rows.FirstOrDefault(r => r.Latitude is not null && r.Longitude is not null);
        if (fix is not null)
        {
            await ToTenantClockAsync([fix]);
        }
        return fix;
    }

    protected virtual Task<List<AvailableCourierPositionDto>> QueryLastPositionAsync(int courierId) =>
        Context.Database.SqlQueryRaw<AvailableCourierPositionDto>(
            @"EXEC dbo.RVW_stpCourierLastPosition @CourierID",
            SpParam.Of("@CourierID", courierId))
            .ToListAsync();

    // UC #1169 (Kenneth, 8 Dec 2026): tblCourierGPS.Created defaults to GETDATE(), the SQL host's
    // clock, and the tenant DB hosts run on NZ time (host offset +13:00 on Medical prod, Cheetah prod
    // and Urgent staging, checked 16 Dec 2026). The map car label printed that as written, so on
    // Medical (US Pacific) a fix at 11:15 AM PST read "08:15". The fix times now leave the API as
    // the tenant's wall clock (still no offset on the wire, so the client keeps reading HH:mm as
    // written). The host offset is read now, not at the fix time: the procs only return today's
    // fixes, so only a fix taken before a DST change earlier the same day would be an hour out.
    // No TimeZone claim (or no HttpContext, e.g. tests) = unchanged host clock, as before.
    private async Task<DateTime?> ToTenantClockAsync(DateTime? hostLocal)
    {
        var tenantTz = TenantTimeZoneId();
        if (hostLocal is null || tenantTz is null)
        {
            return hostLocal;
        }
        var offset = await TryHostUtcOffsetMinutesAsync();
        return offset is null ? hostLocal : HostClockToTenantClock(hostLocal, offset.Value, tenantTz);
    }

    private async Task ToTenantClockAsync(IReadOnlyCollection<AvailableCourierPositionDto> rows)
    {
        var tenantTz = TenantTimeZoneId();
        if (tenantTz is null || !rows.Any(r => r.Timestamp is not null))
        {
            return;
        }
        var offset = await TryHostUtcOffsetMinutesAsync();
        if (offset is null)
        {
            return;
        }
        foreach (var r in rows)
        {
            r.Timestamp = HostClockToTenantClock(r.Timestamp, offset.Value, tenantTz);
        }
    }

    private string? TenantTimeZoneId()
    {
        var tz = httpContextAccessor?.HttpContext?.User.Claims
            .FirstOrDefault(x => x.Type == "TimeZone")?.Value;
        return string.IsNullOrWhiteSpace(tz) ? null : tz;
    }

    // The positions are map decoration polled every few seconds: if the offset read fails, keep the
    // host clock (the old label) rather than turning the whole map call into a 500.
    private async Task<int?> TryHostUtcOffsetMinutesAsync()
    {
        try
        {
            return await QueryHostUtcOffsetMinutesAsync();
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "Route Viewer courier positions: SQL host UTC offset read failed, fix times left on the host clock");
            return null;
        }
    }

    /// <summary>Minutes the SQL host's clock (GETDATE) is ahead of UTC right now. Virtual so tests can supply it.</summary>
    protected virtual async Task<int> QueryHostUtcOffsetMinutesAsync()
    {
        var rows = await Context.Database.SqlQueryRaw<int>(
            "SELECT DATEPART(TZOFFSET, SYSDATETIMEOFFSET()) AS [Value]").ToListAsync();
        return rows.FirstOrDefault();
    }

    /// <summary>
    /// A SQL-host wall-clock time (no offset) as the tenant's wall clock. The tenant zone is the
    /// TimeZone claim (Windows or IANA id). An unknown zone leaves the value unchanged. The result
    /// is DateTimeKind.Unspecified so JSON still carries no offset.
    /// </summary>
    public static DateTime? HostClockToTenantClock(DateTime? hostLocal, int hostUtcOffsetMinutes, string? tenantTimeZoneId)
    {
        if (hostLocal is null || string.IsNullOrWhiteSpace(tenantTimeZoneId))
        {
            return hostLocal;
        }
        TimeZoneInfo zone;
        try
        {
            zone = TimeZoneInfo.FindSystemTimeZoneById(tenantTimeZoneId);
        }
        catch (Exception ex) when (ex is TimeZoneNotFoundException or InvalidTimeZoneException)
        {
            return hostLocal;
        }
        var utc = DateTime.SpecifyKind(hostLocal.Value.AddMinutes(-hostUtcOffsetMinutes), DateTimeKind.Utc);
        return DateTime.SpecifyKind(TimeZoneInfo.ConvertTimeFromUtc(utc, zone), DateTimeKind.Unspecified);
    }

    /// <summary>GET /api/runviewer/couriers/route?code&start&end - GPS
    /// trail for the Courier Route red polyline overlay. Typically
    /// called with start/end = podTime +/- 5 min. Note the SP is
    /// SET QUOTED_IDENTIFIER OFF (T.5) - do NOT add filtered indexes
    /// to tucCourierGPS without ALTERing the SP to QI ON first.</summary>
    public async Task<List<CourierRoutePointDto>> GetCourierRouteAsync(
        string courierCode, DateTime start, DateTime end)
    {
        var scope = await scopeResolver.ResolveAsync();
        if (!scope.IsAdmin)
        {
            return [];
        }

        // Branches B2: the GPS trail of a courier outside the caller's branches is not available.
        if (branchGuard.IsRestricted)
        {
            var courierId = await Context.TucCouriers.Where(c => c.Code == courierCode).Select(c => (int?)c.UccrId).FirstOrDefaultAsync();
            if (courierId is null || !(await branchGuard.VisibleCourierIdsAsync([courierId.Value])).Contains(courierId.Value))
            {
                return [];
            }
        }

        return await Context.Database.SqlQueryRaw<CourierRoutePointDto>(
            @"EXEC dbo.MAP_stpCourierGPS_CourierTimeTrace_New @Code, @Start, @End",
            SpParam.Of("@Code", courierCode),
            SpParam.Of("@Start", start),
            SpParam.Of("@End", end))
            .ToListAsync();
    }
}
