// Route Viewer read-side run-list service. Wraps RVW_stpBulkRuns_2 +
// RVW_stpGetMissingJobRuns behind a single method that merges the two
// result sets into one BulkRunDto list, stamping IsMissing=true on rows
// from the missing branch. Threads @TenantTimeZone (post-2026-06-24 Track
// C Option B) + @NpAgentId (from INpScopeResolver) discipline captured
// in Runviewer-migration-tasktodo.md Sections 5 + T.
//
// Extends BaseService for the lazy DynamicDespatchDbContext. Serilog
// static logging per B.10 standard for parity with the rest of the
// codebase; only new Route Viewer services (P1+) adopt ILogger<T> DI.
// Actually per standards we use ILogger<T> going forward - swap on
// consolidation review; this service adopts it immediately.
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.RouteViewer;
using RoutedOperations.Core.Application.Services.Np;
using RoutedOperations.Core.Application.Services.Branches;
using RoutedOperations.Core.Domain;

namespace RoutedOperations.Core.Application.Services.RouteViewer;

public class RouteViewerRunService(
    IDbContextFactory<DynamicDespatchDbContext> contextFactory,
    INpScopeResolver scopeResolver,
    INpScopeGuard scopeGuard,
    IBranchScopeGuard branchGuard,
    SqlTimeZoneNormalizer tzNormalizer,
    IHttpContextAccessor httpContextAccessor,
    ILogger<RouteViewerRunService> logger,
    // Optional so callers built without it (tests) behave as the Branch filter switch being OFF.
    IBranchFilterNormaliser? branchFilter = null) : BaseService(contextFactory)
{
    /// <summary>The @Branches value for a list proc (card kevin-route-runs-region-filter-2026-12-19).
    /// NULL when the tenant switch is off or nothing is selected.</summary>
    private Task<BranchFilter> BranchesAsync(string? branchIds) =>
        branchFilter is null ? Task.FromResult(BranchFilter.None) : branchFilter.NormaliseAsync(branchIds);

    /// <summary>
    /// GET /api/runviewer/runs - primary read for the Route Viewer Home
    /// runList box. Returns the union of live bulk runs (RVW_stpBulkRuns_2)
    /// and missing-scan-only rows (RVW_stpGetMissingJobRuns), with
    /// IsMissing=true stamped on the latter branch. NP-scope is threaded
    /// via @NpAgentId; NP users receive rows filtered to their agent.
    /// Tenant TZ is normalised (Windows <-> IANA) so the SP's
    /// SYSUTCDATETIME() AT TIME ZONE conversion picks the right form for
    /// the SQL host platform.
    /// </summary>
    public async Task<List<BulkRunDto>> GetBulkRunListAsync(BulkRunListRequest request)
    {
        var scope = await scopeResolver.ResolveAsync();

        // Tenant TZ comes from the Hub-stamped TimeZone claim - same
        // source HomeController's AppUserBootstrap reads. Absent claim ->
        // null passed to SP, which reverts to server-local time (safe
        // fallback matching legacy).
        var tenantTz = httpContextAccessor.HttpContext?.User.Claims
            .FirstOrDefault(x => x.Type == "TimeZone")?.Value;
        var normalizedTz = await tzNormalizer.NormalizeAsync(tenantTz);

        logger.LogInformation(
            "GetBulkRunListAsync date={Date} clientId={ClientId} ClientIds={ClientIds} NpAgentId={NpAgentId} TZ={Tz}",
            request.RunDate, request.ClientId, request.ClientIds, scope.NpAgentId, normalizedTz);

        // NP-scoped session with no agent linkage returns empty (defence
        // in depth on top of the SP's own @NpAgentId=null branch).
        if (scope is { IsAdmin: false, NpAgentId: null })
        {
            logger.LogWarning("NP scope without agent id - returning empty run list");
            return [];
        }

        // NP-scoped sessions also null the client filter - the NP portal
        // client is not the customer client whose jobs they handle
        // (per master Section 1 NP scope rules).
        var effectiveClientId = scope.IsAdmin ? request.ClientId : null;
        var effectiveClientIds = scope.IsAdmin ? request.ClientIds : null;

        // Branch filter: a branch-limited caller asking only for branches outside their claim sees nothing.
        var branches = await BranchesAsync(request.BranchIds);
        if (branches.NoRows) return [];

        // Primary: RVW_stpBulkRuns_2. Tenant SP signature: 8 params as of
        // dbmigrationsv2 20260930170700 (Feature 5.4) - RunDate, ClientID,
        // Regions, ClientIDs, SpeedIDs, NpAgentId, TenantTimeZone, Group.
        //
        // @Group filters SYNTHETIC route runs by Routes.Direction. Real bulk
        // runs are left alone: they have no route behind them and therefore no
        // direction, and their jobs are already filtered per row on the client
        // by matchesViewMode. NULL and 'Combined' are both no-ops server-side.
        //
        // DEPLOY ORDER: the migration must reach a tenant before this does, or
        // the call fails with Msg 8145 on an unknown parameter.
        var rawPrimary = await Context.Database.SqlQueryRaw<RawBulkRunRow>(
            @"EXEC dbo.RVW_stpBulkRuns_2
                @RunDate = @RunDate,
                @ClientID = @ClientID,
                @Regions = @Regions,
                @ClientIDs = @ClientIDs,
                @SpeedIDs = @SpeedIDs,
                @NpAgentId = @NpAgentId,
                @TenantTimeZone = @TenantTimeZone,
                @Group = @Group,
                @Branches = @Branches",
            SpParam.Of("@RunDate", request.RunDate),
            SpParam.Of("@ClientID", effectiveClientId),
            SpParam.Of("@Regions", request.RegionIds),
            SpParam.Of("@ClientIDs", effectiveClientIds),
            SpParam.Of("@SpeedIDs", request.SpeedIds),
            SpParam.Of("@NpAgentId", scope.NpAgentId),
            SpParam.Of("@TenantTimeZone", normalizedTz),
            SpParam.Of("@Group", request.Group),
            // 20261221160100: client-branch filter, NULL = no narrowing. DEPLOY ORDER: migration first.
            SpParam.Of("@Branches", branches.Branches))
            .ToListAsync();

        // Missing branch: RVW_stpGetMissingJobRuns.
        //
        // S6 (Kevin 2026-09-30, dbmigrationsv2 20260930170800): this used to
        // take ONLY @RunDate, so its rows were concatenated onto the
        // already-filtered primary list without any of the operator's
        // narrowing applied. Filter to one client and the missing runs of
        // every other client stayed on the board. It now takes the same five
        // filters as the primary call and gets the same values, including the
        // NP-scope overrides computed above.
        //
        // DEPLOY ORDER: the migration must reach a tenant before this does, or
        // the call fails with Msg 8145 on an unknown parameter.
        //
        // Result-set shape is a SUBSET of BulkRuns_2 (no TotalPickup /
        // IncompletePickup / FromCities / ToLocationName / AgentID /
        // AgentName / IsNpAgent columns) so a dedicated row class is
        // needed to satisfy EF's column-presence check. That shape is
        // unchanged by S6.
        var rawMissing = await Context.Database.SqlQueryRaw<RawMissingRunRow>(
            @"EXEC dbo.RVW_stpGetMissingJobRuns
                @RunDate = @RunDate,
                @ClientID = @ClientID,
                @Regions = @Regions,
                @ClientIDs = @ClientIDs,
                @SpeedIDs = @SpeedIDs,
                @NpAgentId = @NpAgentId,
                @Branches = @Branches",
            SpParam.Of("@RunDate", request.RunDate),
            SpParam.Of("@ClientID", effectiveClientId),
            SpParam.Of("@Regions", request.RegionIds),
            SpParam.Of("@ClientIDs", effectiveClientIds),
            SpParam.Of("@SpeedIDs", request.SpeedIds),
            SpParam.Of("@NpAgentId", scope.NpAgentId),
            SpParam.Of("@Branches", branches.Branches))
            .ToListAsync();

        rawPrimary = await branchGuard.FilterRunRowsAsync(rawPrimary, r => RunKey(r.ID));
        rawMissing = await branchGuard.FilterRunRowsAsync(rawMissing, r => RunKey(r.ID));

        return
        [
            .. rawPrimary
                .Select(r => MapBulkRun(r, isMissing: false)),

            .. rawMissing.Select(MapMissingRun)
        ];

        // Branches B2: branch-limited staff are listed the runs whose courier is theirs or that hold at least one job of theirs.
        // The procedures take no branch parameter, so the rows are narrowed here.
        static int RunKey(string? id) => int.TryParse(id, out var i) ? i : 0;
    }

    private static BulkRunDto MapMissingRun(RawMissingRunRow r) => new()
    {
        Id = int.TryParse(r.ID, out var i) ? i : 0,
        Name = r.Name,
        area = r.Area,
        Suburbs = r.Suburbs,
        Velocity = r.Velocity,
        Status = r.Status,
        Jobs = r.Total,
        IncompleteJobs = r.Incomplete,
        HasReturns = r.HasReturns,
        ReturnsTotal = r.ReturnsTotal,
        IsMissing = true,
        PreAssigned = r.PreAssigned,
        CourierId = r.CourierID,
        CourierName = r.CourierName,
        CourierCode = r.CourierCode,
        CourierPercentageFormatted = r.CourierPercentageFormatted,
        CourierOnlineStatus = r.CourierOnlineStatus,
        CourierOfflineMins = r.CourierOfflineMins
    };

    private class RawMissingRunRow
    {
        public string? ID { get; set; }
        public string? Name { get; set; }
        public string? Area { get; set; }
        public string? Velocity { get; set; }
        public string? Status { get; set; }
        public int? CourierID { get; set; }
        public string? CourierName { get; set; }
        public string? CourierCode { get; set; }
        public string? CourierPercentageFormatted { get; set; }
        // tblBulkRun.Kms is float in the DB; projecting as int? throws
        // InvalidCastException in EF materialisation the moment any run
        // in the returned set has a non-null Kms (SqlDataReader.GetInt32
        // on a Double). Keep as double? so the whole endpoint does not
        // 500 on the first run with a real distance.
        public double? Kms { get; set; }
        public int? Mins { get; set; }
        public int PreAssigned { get; set; }
        public string? CourierOnlineStatus { get; set; }
        public string? CourierOfflineMins { get; set; }
        public string? Suburbs { get; set; }
        public int Total { get; set; }
        public int Incomplete { get; set; }
        public bool HasReturns { get; set; }
        public int ReturnsTotal { get; set; }
    }

    /// <summary>Maps one RVW_stpBulkRuns_2 row onto the DTO. Public static
    /// rather than internal because this repo avoids InternalsVisibleTo.</summary>
    public static BulkRunDto MapBulkRun(RawBulkRunRow r, bool isMissing) => new()
    {
        Id = int.TryParse(r.ID, out var i) ? i : 0,
        Name = r.Name,
        area = r.Area,
        Suburbs = r.Suburbs,
        FromCities = r.FromCities,
        ToLocationName = r.ToLocationName,
        Velocity = r.velocity,
        Status = r.Status,
        Jobs = r.Total,
        IncompleteJobs = r.Incomplete,
        TotalPickup = r.TotalPickup,
        IncompletePickup = r.IncompletePickup,
        HasReturns = r.HasReturns,
        ReturnsTotal = r.ReturnsTotal,
        IsMissing = isMissing,
        PreAssigned = r.PreAssigned,
        CourierId = r.CourierID,
        CourierName = r.CourierName,
        CourierCode = r.CourierCode,
        CourierOnlineStatus = r.CourierOnlineStatus,
        CourierOfflineMins = r.CourierOfflineMins,
        AgentName = r.AgentName,
        IsNpAgent = r.IsNpAgent,
        OriginLatitude = r.OriginLatitude,
        OriginLongitude = r.OriginLongitude
    };

    // Row shape matching what RVW_stpBulkRuns_2 + RVW_stpGetMissingJobRuns
    // actually return (verified via live EXEC 2026-08-07). Extras like
    // HashKey / IsActive / CourierPercentageFormatted from the master
    // list Section 16.6 are NOT emitted by the current SP; they land
    // when a future migration adds them SP-side.
    public class RawBulkRunRow
    {
        public string? velocity { get; set; }
        public string? Status { get; set; }
        public string? ID { get; set; }
        public string? Name { get; set; }
        public string? Area { get; set; }
        public int? Mins { get; set; }
        public int? CourierID { get; set; }
        public string? CourierName { get; set; }
        public string? CourierCode { get; set; }
        // See RawMissingRunRow.Kms - same float/int cast trap.
        public double? Kms { get; set; }
        public int PreAssigned { get; set; }
        public string? CourierOnlineStatus { get; set; }
        public string? CourierOfflineMins { get; set; }
        public int Total { get; set; }
        public int Incomplete { get; set; }
        public int TotalPickup { get; set; }
        public int IncompletePickup { get; set; }
        public string? Suburbs { get; set; }
        public string? FromCities { get; set; }
        public string? ToLocationName { get; set; }
        public int? AgentID { get; set; }
        public string? AgentName { get; set; }
        public bool IsNpAgent { get; set; }
        public bool HasReturns { get; set; }
        public int ReturnsTotal { get; set; }
        // M3 (Cheetah): Routes.OriginLatitude / OriginLongitude on synthetic
        // route rows (negative ID), NULL on real tblBulkRun rows. Needs the
        // dbmigrationsv2 20261127120300_RVW_BulkRunsRouteOrigin, which appends both columns to every branch
        // of RVW_stpBulkRuns_2; without it EF throws "required column was
        // not present". DEPLOY ORDER: migration first, then this build.
        public decimal? OriginLatitude { get; set; }
        public decimal? OriginLongitude { get; set; }
    }

    /// <summary>
    /// GET /api/runviewer/runs/{runId}/jobs - inner runBuilder grid rows
    /// for a single run. `runDate` is REQUIRED even for positive runIds -
    /// the SP raises RAISERROR on missing date when RunID is a synthetic
    /// negative Route Run id.
    /// </summary>
    public async Task<List<BulkJobDto>> GetBulkRunJobsAsync(int runId, BulkRunJobsRequest request)
    {
        if (request.RunDate == null)
        {
            throw new ArgumentException("RunDate is required for BulkRunJobs (SP raises on null date, synthetic-run safeguard).");
        }

        var scope = await scopeResolver.ResolveAsync();
        if (scope is { IsAdmin: false, NpAgentId: null })
        {
            return [];
        }

        var effectiveClientId = scope.IsAdmin ? request.ClientId : null;
        var effectiveClientIds = scope.IsAdmin ? request.ClientIds : null;

        logger.LogInformation(
            "GetBulkRunJobsAsync runId={RunId} date={Date} NpAgentId={NpAgentId}",
            runId, request.RunDate, scope.NpAgentId);

        var branches = await BranchesAsync(request.BranchIds);
        if (branches.NoRows) return [];

        // Tenant SP signature (10 params): RunID, ClientID, CourierID,
        // PreAssigned, SpeedIDs, ClientIDs, RunDate, Regions, NpAgentId,
        // UnassignedOnly.
        //
        // #311/#326: UnassignedOnly is the NULL-courier row of a split run
        // (@CourierID NULL alone means "any courier"). DEPLOY ORDER:
        // dbmigrationsv2 20261117141000 must reach a tenant before this
        // does, or the call fails with Msg 8145 on an unknown parameter.
        //
        // Column-shape note (P3 E2E fix): the SP does NOT emit the
        // tri-state scan-flag columns (SortScanned / RunScanned /
        // PickScanned / InvalidPickScanned / TransferScanned /
        // TransitScanned) or MultiBox. Those live on RVW_stpBulkJob (the
        // single-job SP) and RVW_stpPrintJobsV2 (Print Manager grid) but
        // are absent from the run-jobs SP because the runList grid does
        // not surface them. EF SqlQueryRaw is strict about column-shape
        // matching the target type, so we materialise into a per-SP raw
        // row and map to the public DTO with those fields defaulted.
        // Part 5 (20261221100200): the run-jobs SP also emits the dock /
        // confirmed columns, read through a subclass so RVW_stpJobSiblings
        // (same base row) is unaffected. DEPLOY ORDER: that migration first.
        var raw = await Context.Database.SqlQueryRaw<RawBulkRunJobRowWithDock>(
            @"EXEC dbo.RVW_stpBulkRunJobs
                @RunID = @RunID,
                @ClientID = @ClientID,
                @CourierID = @CourierID,
                @PreAssigned = @PreAssigned,
                @SpeedIDs = @SpeedIDs,
                @ClientIDs = @ClientIDs,
                @RunDate = @RunDate,
                @Regions = @Regions,
                @NpAgentId = @NpAgentId,
                @UnassignedOnly = @UnassignedOnly,
                @Branches = @Branches",
            SpParam.Of("@RunID", runId),
            SpParam.Of("@ClientID", effectiveClientId),
            SpParam.Of("@CourierID", request.CourierId),
            SpParam.Of("@PreAssigned", request.PreAssigned),
            SpParam.Of("@SpeedIDs", request.SpeedIds),
            SpParam.Of("@ClientIDs", effectiveClientIds),
            SpParam.Of("@RunDate", request.RunDate),
            SpParam.Of("@Regions", request.RegionIds),
            SpParam.Of("@NpAgentId", scope.NpAgentId),
            SpParam.Of("@UnassignedOnly", request.UnassignedOnly),
            SpParam.Of("@Branches", branches.Branches))
            .ToListAsync();

        // Branches B2: a run the caller can act on in full (its courier is theirs, or every job is) shows every job; any other
        // run they can see shows only the jobs that are theirs (a job counts through its whole family).
        if (branchGuard.IsRestricted && !await branchGuard.IsRunFullyVisibleAsync(runId))
        {
            raw = await branchGuard.FilterJobRowsAsync(raw, r => r.JobID, r => r.ClientID, r => r.CourierID);
        }

        var dtos = raw.Select(r =>
        {
            var dto = MapRawBulkJobRowToDto(r, r.BulkJobID ?? 0);
            dto.OnHold = r.OnHold;
            dto.StopKind = r.StopKind;
            dto.DockedManualAt = r.DockedManualAt;
            dto.CustomerConfirmedDate = r.CustomerConfirmedDate;
            dto.PiecesTotal = r.PiecesTotal ?? 0;
            dto.PiecesDocked = r.PiecesDocked ?? 0;
            dto.EstArrival = Run.RunService.NaiveLocal(r.EstArrival);
            dto.EstWindowStart = Run.RunService.NaiveLocal(r.EstWindowStart);
            dto.EstWindowEnd = Run.RunService.NaiveLocal(r.EstWindowEnd);
            return dto;
        }).ToList();
        await FlagRouteMastersAsync(dtos);
        return dtos;
    }

    /// <summary>
    /// Route masters (route pay jobs) stay visible in the run, flagged so the UI greys them and labels
    /// them "Route pay". Uses dbo.fnJob_IsRouteMaster, the same test as the phone send gate and the
    /// route-master trigger, so they cannot disagree.
    /// </summary>
    private async Task FlagRouteMastersAsync(List<BulkJobDto> jobs)
    {
        var ids = jobs.Select(j => j.JobId).Where(id => id > 0).Distinct().ToList();
        if (ids.Count == 0)
        {
            return;
        }

        var masterIds = (await Context.Database.SqlQueryRaw<int>(
                @"SELECT j.ucjbID AS [Value]
                  FROM dbo.tucJob j
                  CROSS APPLY dbo.fnJob_IsRouteMaster(j.BookingParentID, j.ucjbClientRefb) m
                  WHERE m.IsMaster = 1
                    AND j.ucjbID IN (SELECT CAST(value AS int) FROM STRING_SPLIT(@Ids, ','))",
                SpParam.Of("@Ids", string.Join(',', ids)))
            .ToListAsync()).ToHashSet();

        foreach (var job in jobs.Where(j => masterIds.Contains(j.JobId)))
            job.IsRouteMaster = true;
    }

    /// <summary>Row → BulkJobDto mapping shared by GetBulkRunJobsAsync +
    /// GetJobSiblingsAsync. Both SPs (RVW_stpBulkRunJobs + RVW_stpJobSiblings)
    /// return the same wide-row shape - legacy binds both to
    /// `ViewModels/BulkJob.cs` per sp-reference/runviewer-overview.md
    /// line 121 ("BulkJob.cs for inner-grid + detail rows consumed by
    /// JobSiblings + BulkRunJobs"). Single mapper keeps the two call
    /// sites bit-identical.</summary>
    private static BulkJobDto MapRawBulkJobRowToDto(RawBulkRunJobRow r, int bulkJobIdOverride)
    {
        return new BulkJobDto
        {
            JobId = r.JobID,
            BulkJobId = bulkJobIdOverride,
            ParentJobId = r.ParentJobID,
            JobNumber = r.JobNumber,
            ClientCode = r.ClientCode,
            ClientId = r.ClientID,
            DeliveryDate = null,          // SP emits as varchar(103), not DateOnly
            ReadyTime = r.ReadyTime,
            PickupReadyTime = r.PickupReadyTime,
            PickupWindow = r.PickupWindow,
            PickupWindowStart = r.PickupWindowStart,
            PickupWindowEnd = r.PickupWindowEnd,
            DeliveryWindowStart = r.DeliveryWindowStart,
            DeliveryWindowEnd = r.DeliveryWindowEnd,
            FromAddress = r.FromAddress,
            ToAddress = r.ToAddress,
            FromSuburb = r.FromSuburb,
            ToSuburb = r.ToSuburb,
            PickUpLatitude = (decimal?)r.fromLat,
            PickUpLongitude = (decimal?)r.fromLng,
            ToLat = (decimal?)r.toLat,
            ToLng = (decimal?)r.toLng,
            PickupFromContact = r.PickupFromContact,
            PickupFromPhone = r.PickupFromPhone,
            PickupCompany = r.PickupCompany,
            ClientNotes = r.ClientNotes,
            InternalNotes = r.InternalNotes,
            Notes = r.Notes,
            PickedUpBy = r.PickedUpBy,
            PickedUpTime = r.PickedUpTime,
            DispatchedTime = r.DispatchedTime,
            CreatedDate = r.CreatedDate,
            PODName = r.PODName,
            PODTime = r.PODTime,
            Speed = r.Speed,
            SpeedID = r.SpeedID,
            CourierId = r.CourierID,
            CourierCode = r.CourierCode,
            CourierName = r.CourierName,
            CourierPhone = r.CourierPhone,
            AgentId = r.AgentID,
            AgentName = r.AgentName,
            IsNpAgent = r.IsNpAgent,
            RunOrder = r.RunOrder,
            Amount = r.Amount,
            Size = r.Size?.ToString(),
            Qty = r.Items,
            RefA = r.ClientRefa,
            RefB = r.ClientRefb,
            OurRef = r.OurRef,
            FromCompany = r.PickupCompany,
            ToCompany = r.CompanyName,
            DeliverToContact = r.ContactName,
            DeliverToPhone = null,          // SP doesn't emit; fall back client-side
            TrackingEmail = r.Email,
            ProofOfDeliveryMobile = r.Mobile,
            BookDate = r.DeliveryDate,
            BookTime = r.ReadyTime,
            FromPostCode = r.FromPostCode,
            ToPostCode = r.ToPostCode,
            FromCity = r.FromCity,
            ToCity = r.ToCity,
            JobStatus = r.JobStatus,
            Return = r.Return,
            ClientIntel = r.ClientIntel,
            TrackingLink = r.TrackingLink,
            PickupLocation = r.PickupLocation.HasValue ? (int)r.PickupLocation.Value : null
        };
    }

    // Row shape emitted by dbo.RVW_stpBulkRunJobs (both synthetic-route
    // and real-bulk branches). Columns must line up 1:1 with the SP's
    // SELECT list or EF SqlQueryRaw throws "column X was not present"
    // at read time. When editing the SP, edit this class in the same
    // migration or the endpoint 500s until they match again.
    // RVW_stpBulkRunJobs from 20261221100200 appends these nine columns to
    // both branches. StopKind (Part 6 / M16: Route Viewer combined map
    // pins), the Part 5 and Part 3 (Est*) values are mapped onto the DTO.
    private sealed class RawBulkRunJobRowWithDock : RawBulkRunJobRow
    {
        public bool? OnHold { get; set; }
        public byte? StopKind { get; set; }
        public DateTime? EstArrival { get; set; }
        public DateTime? EstWindowStart { get; set; }
        public DateTime? EstWindowEnd { get; set; }
        public DateTime? DockedManualAt { get; set; }
        public DateTime? CustomerConfirmedDate { get; set; }
        public int? PiecesTotal { get; set; }
        public int? PiecesDocked { get; set; }
    }

    private class RawBulkRunJobRow
    {
        public int? ClientID { get; set; }
        public string? ClientCode { get; set; }
        public string? JobNumber { get; set; }
        public string? DeliveryDate { get; set; }
        public string? ReadyTime { get; set; }
        public string? CompanyName { get; set; }
        public string? ToAddress { get; set; }
        public string? ToSuburb { get; set; }
        public int? CourierID { get; set; }
        public string? FromAddress { get; set; }
        public string? FromSuburb { get; set; }
        public string? ContactName { get; set; }
        public decimal? Amount { get; set; }
        public string? Speed { get; set; }
        // Column-type note: tblBulkJob.Size / tucJob.ucjbSize are int in DB,
        // but the SP emits them as ints and BulkJobDto.Size is string. Read
        // as int? then map to string when handing back.
        public int? Size { get; set; }
        // tblBulkJob.Qty + tucJob.ucjbQty are BOTH smallint - EF's default
        // int marshaller throws InvalidCastException Int16 -> Int32. Use
        // short? to match the underlying SQL type.
        public short? Items { get; set; }
        public string? ClientRefa { get; set; }
        public string? ClientRefb { get; set; }
        public string? OurRef { get; set; }
        public bool? Ok_To_Leave { get; set; }
        public int? Location { get; set; }
        public string? Notes { get; set; }
        public string? Email { get; set; }
        public string? Mobile { get; set; }
        public double? fromLat { get; set; }
        public double? fromLng { get; set; }
        public double? toLat { get; set; }
        public double? toLng { get; set; }
        public string? JobStatus { get; set; }
        // tucJob.PickRunOrder is tinyint (byte); tblJob.PickRunOrder is also
        // byte. Same Int16/32 issue if left as int, one level down.
        public byte? RunOrder { get; set; }
        public int JobID { get; set; }
        public int? ParentJobID { get; set; }
        public string? PODName { get; set; }
        public DateTime? PODTime { get; set; }
        public int? AgentID { get; set; }
        public string? AgentName { get; set; }
        public bool IsNpAgent { get; set; }
        public string? CourierName { get; set; }
        public string? CourierPhone { get; set; }
        public string? CourierCode { get; set; }
        public int? BulkJobID { get; set; }
        public string? FromCity { get; set; }
        public string? ToCity { get; set; }
        public int? FromPostCode { get; set; }
        public int? ToPostCode { get; set; }
        public int? SpeedID { get; set; }
        public bool Return { get; set; }
        public bool ClientIntel { get; set; }
        public string? TrackingLink { get; set; }
        public string? PickupFromContact { get; set; }
        public string? PickupFromPhone { get; set; }
        public string? PickupCompany { get; set; }
        public string? ClientNotes { get; set; }
        public string? InternalNotes { get; set; }
        public string? PickupReadyTime { get; set; }
        public DateTime? DispatchedTime { get; set; }
        public DateTime? CreatedDate { get; set; }
        // tucJob.ucjbPickUpFrom is smallint - use short?.
        public short? PickupLocation { get; set; }
        public string? PickedUpBy { get; set; }
        public DateTime? PickedUpTime { get; set; }
        public DateTime? PickupWindowStart { get; set; }
        public DateTime? PickupWindowEnd { get; set; }
        public DateTime? DeliveryWindowStart { get; set; }
        public DateTime? DeliveryWindowEnd { get; set; }
        public string? PickupWindow { get; set; }
    }

    /// <summary>
    /// GET /api/runviewer/runs/linehaul - linehaul run list (cross-city
    /// trunk moves). Wraps RVW_stpLineHaulRuns; adds From/To region
    /// filters not present on the standard run list.
    /// </summary>
    public async Task<List<LinehaulRunDto>> GetLinehaulRunListAsync(LinehaulRunListRequest request)
    {
        var scope = await scopeResolver.ResolveAsync();
        if (scope is { IsAdmin: false, NpAgentId: null })
        {
            return [];
        }

        var effectiveClientId = scope.IsAdmin ? request.ClientId : null;
        var effectiveClientIds = scope.IsAdmin ? request.ClientIds : null;

        var branches = await BranchesAsync(request.BranchIds);
        if (branches.NoRows) return [];

        // Tenant SP (7 params): RunDate, ClientID, FromRegions, Regions,
        // ClientIDs, SpeedIDs, NpAgentId. Result-set shape kept loose
        // via dynamic; strict-shape DTO lands when a linehaul-consuming
        // frontend phase (P11) needs precise field annotations.
        var raw = await Context.Database.SqlQueryRaw<RawLinehaulRunRow>(
            @"EXEC dbo.RVW_stpLineHaulRuns
                @RunDate = @RunDate,
                @ClientID = @ClientID,
                @FromRegions = @FromRegions,
                @Regions = @Regions,
                @ClientIDs = @ClientIDs,
                @SpeedIDs = @SpeedIDs,
                @NpAgentId = @NpAgentId,
                @Branches = @Branches",
            SpParam.Of("@RunDate", request.RunDate),
            SpParam.Of("@ClientID", effectiveClientId),
            SpParam.Of("@FromRegions", request.FromRegionIds),
            SpParam.Of("@Regions", request.RegionIds),
            SpParam.Of("@ClientIDs", effectiveClientIds),
            SpParam.Of("@SpeedIDs", request.SpeedIds),
            SpParam.Of("@NpAgentId", scope.NpAgentId),
            SpParam.Of("@Branches", branches.Branches))
            .ToListAsync();

        return
        [
            .. raw.Select(r => new LinehaulRunDto
            {
                Id = r.LinehaulRunID,
                Name = r.Name,
                MasterJobNumber = r.MasterJobNumber,
                FromDepot = r.FromDepot,
                ToDepot = r.ToDepot,
                ToDepotId = r.ToDepotId,
                Jobs = r.TotalJobs,
                ScannedItems = r.ScannedItems,
                ExpectedItems = r.ExpectedItems,
                TransitScan = r.ScannedItems,
                Pallet = r.Pallet,
                CourierName = r.CourierName,
                CourierCode = r.CourierCode,
                AgentId = r.AgentID,
                AgentName = r.AgentName,
                IsNpAgent = r.IsNpAgent
            })
        ];
    }

    /// <summary>
    /// GET /api/runviewer/runs/linehaul/{linehaulRunId}/assignable-jobs -
    /// the tucJob ids the Linehaul page's "Assign Courier" sends to
    /// /runviewer/jobs/assign.
    ///
    /// The Linehaul run list is keyed by TblbulkLinehaulRun.Id, not by a
    /// bulk run id, so the Route Viewer bulk-run jobs endpoint
    /// (RVW_stpBulkRunJobs) can't resolve it and came back with nothing
    /// assignable ("No assignable jobs on this run."). The job that needs
    /// a driver is today's instance of the run's master booking:
    /// tucJob.BookingParentID = tucJobBooking.ucbkID where the booking is
    /// IsLinehaulMaster for this run (the same link MARS uses to surface
    /// the master, see 20261111170500_FinalMileDelDispatchOnLastLinehaul).
    /// The leg jobs stamped with tucJob.LinehaulRunId for the day ride
    /// along so the courier gets the whole run. Master ids come first.
    /// NP callers only get jobs on their own agent.
    /// </summary>
    public async Task<List<int>> GetLinehaulAssignableJobIdsAsync(int linehaulRunId, DateTime runDate)
    {
        var (masterIds, legIds, _, _) = await ResolveLinehaulRunJobIdsAsync(linehaulRunId, runDate);
        var ids = masterIds.Concat(legIds).Distinct().ToList();
        logger.LogInformation(
            "GetLinehaulAssignableJobIdsAsync run={RunId} date={Date} masters={Masters} legs={Legs}",
            linehaulRunId, runDate.Date, masterIds.Count, legIds.Count);
        return ids;
    }

    /// <summary>
    /// GET /api/runviewer/runs/linehaul/{linehaulRunId}/master-jobs -
    /// today's job(s) from the run's master booking, as full detail rows,
    /// for the top of the Linehaul page's expanded run panel.
    ///
    /// RVW_stpLinehaulJobs only lists the LH legs (ucjbNumber LIKE '%LH%'),
    /// so the master job (e.g. P7206CRT) never showed up there and could
    /// not be selected. The detail row comes from RVW_stpJobSiblings, the
    /// same wide row the Related tabs render; if the SP does not return
    /// the anchor, a narrow row is built from tucJob so the job still
    /// lists. BulkJobId is the tblBulkJob row when one exists, else 0.
    /// </summary>
    public async Task<List<BulkJobDto>> GetLinehaulMasterJobsAsync(int linehaulRunId, DateTime runDate)
    {
        var (masterIds, _, archiveBookingIds, npAgentId) = await ResolveLinehaulRunJobIdsAsync(linehaulRunId, runDate);
        var result = new List<BulkJobDto>();
        if (masterIds.Count == 0)
        {
            // After the nightly archive the master is only in tucJobArchive.
            // Detail row only: it is never handed to Assign. Branch guard
            // (B2): the family lookup reads tucJob, so an archived row is
            // judged by its own client / courier, as a bulk job with no
            // tucJob is.
            if (archiveBookingIds.Count == 0)
            {
                return result;
            }

            var archived = await LoadArchivedLinehaulMastersAsync(archiveBookingIds, runDate.Date, npAgentId);
            archived = await branchGuard.FilterJobRowsAsync(archived, _ => null, a => a.ClientId, a => a.CourierId);
            return archived.Select(a => new BulkJobDto
            {
                JobId = a.JobId,
                JobNumber = a.JobNumber,
                ClientId = a.ClientId,
                ClientCode = a.ClientCode,
                FromAddress = a.FromAddress,
                ToAddress = a.ToAddress,
                CourierId = a.CourierId,
                AgentId = a.AgentId,
                Qty = a.Qty
            }).ToList();
        }

        var fallback = await Context.TucJobs.AsNoTracking()
            .Where(j => masterIds.Contains(j.UcjbId))
            .Select(j => new BulkJobDto
            {
                JobId = j.UcjbId,
                JobNumber = j.UcjbNumber,
                ClientId = j.UcjbClientId,
                ClientCode = j.UcjbClientCode,
                FromAddress = j.UcjbFromAddr,
                ToAddress = j.UcjbToAddr,
                CourierId = j.UcjbCourierId,
                AgentId = j.AgentId,
                Qty = j.UcjbQty
            })
            .ToDictionaryAsync(d => d.JobId);
        var bulkIds = (await Context.TblBulkJobs.AsNoTracking()
                .Where(b => b.JobId != null && masterIds.Contains(b.JobId!.Value))
                .Select(b => new { JobId = b.JobId!.Value, b.BulkJobId })
                .ToListAsync())
            .GroupBy(x => x.JobId)
            .ToDictionary(g => g.Key, g => g.First().BulkJobId);

        foreach (var id in masterIds)
        {
            BulkJobDto? row = null;
            try
            {
                var family = await GetJobSiblingsAsync(id);
                row = family.FirstOrDefault(f => f.JobId == id)?.Job;
            }
            catch (Exception ex) when (ex is not NpLabelScopeException and not OperationCanceledException)
            {
                logger.LogWarning(ex, "Linehaul master job {JobId}: sibling lookup failed, using tucJob row", id);
            }
            row ??= fallback.GetValueOrDefault(id);
            if (row == null)
            {
                continue;
            }

            row.JobId = id;
            row.BulkJobId = bulkIds.GetValueOrDefault(id);
            result.Add(row);
        }
        return result;
    }

    /// <summary>Today's master-booking job ids and the leg ids stamped
    /// with this run (see GetLinehaulAssignableJobIdsAsync).
    /// Live tucJob only: Assign writes tucJob, so an archived master is not
    /// assignable (GetLinehaulMasterJobsAsync reads the archive for the
    /// detail row). Also returns the master booking ids to look up in the
    /// archive (only when no live master job exists for the day, before
    /// the branch filter) and the NP agent filter (null = admin).</summary>
    private async Task<(List<int> MasterIds, List<int> LegIds, List<int> ArchiveBookingIds, int? NpAgentId)> ResolveLinehaulRunJobIdsAsync(
        int linehaulRunId, DateTime runDate)
    {
        var scope = await scopeResolver.ResolveAsync();
        if (linehaulRunId <= 0)
        {
            return (new List<int>(), new List<int>(), new List<int>(), null);
        }

        if (scope is { IsAdmin: false, NpAgentId: null })
        {
            return (new List<int>(), new List<int>(), new List<int>(), null);
        }

        var day = runDate.Date;
        var next = day.AddDays(1);

        var masterBookingIds = await Context.TucJobBookings.AsNoTracking()
            .Where(b => b.LinehaulRunId == linehaulRunId && b.IsLinehaulMaster)
            .Select(b => b.UcbkId)
            .ToListAsync();

        var dayJobs = Context.TucJobs.AsNoTracking()
            .Where(j => !j.UcjbVoid && j.UcjbDate >= day && j.UcjbDate < next);
        if (!scope.IsAdmin)
        {
            dayJobs = dayJobs.Where(j => j.NpAgentId == scope.NpAgentId);
        }

        var masterIds = masterBookingIds.Count == 0
            ? new List<int>()
            : await dayJobs
                .Where(j => j.BookingParentId != null && masterBookingIds.Contains(j.BookingParentId.Value))
                .OrderBy(j => j.UcjbId)
                .Select(j => j.UcjbId)
                .ToListAsync();

        var legIds = await dayJobs
            .Where(j => j.LinehaulRunId == linehaulRunId)
            .OrderBy(j => j.UcjbId)
            .Select(j => j.UcjbId)
            .ToListAsync();

        var archiveBookingIds = masterIds.Count == 0 ? masterBookingIds : new List<int>();

        // Branches B2: branch-limited staff only get the jobs whose family is theirs.
        if (branchGuard.IsRestricted && masterIds.Count + legIds.Count > 0)
        {
            var visible = await branchGuard.VisibleJobIdsAsync(masterIds.Concat(legIds).Distinct().ToList());
            masterIds = masterIds.Where(visible.Contains).ToList();
            legIds = legIds.Where(visible.Contains).ToList();
        }

        return (masterIds, legIds, archiveBookingIds, scope.IsAdmin ? null : scope.NpAgentId);
    }

    /// <summary>The master-booking jobs for the day that the nightly
    /// sp_JobArchive has moved to tucJobArchive (and that are no longer in
    /// tucJob). Raw SQL because the TucJobArchive entity does not map
    /// BookingParentID / NpAgentId. npAgentId null = admin (no NP filter).</summary>
    protected virtual Task<List<ArchivedLinehaulMasterRow>> LoadArchivedLinehaulMastersAsync(
        IReadOnlyList<int> masterBookingIds, DateTime day, int? npAgentId)
    {
        var names = masterBookingIds.Select((_, i) => "@b" + i).ToList();
        var parameters = masterBookingIds.Select((id, i) => (object)SpParam.Of("@b" + i, id)).ToList();
        parameters.Add(SpParam.Of("@Day", day));
        parameters.Add(SpParam.Of("@Next", day.AddDays(1)));
        parameters.Add(SpParam.Of("@NpAgentId", npAgentId));
        var sql =
            @"SELECT a.ucjbID AS JobId, a.ucjbNumber AS JobNumber, a.ucjbClientID AS ClientId,
                     a.ucjbClientCode AS ClientCode, a.ucjbFromAddr AS FromAddress, a.ucjbToAddr AS ToAddress,
                     a.ucjbCourierID AS CourierId, a.AgentID AS AgentId, a.ucjbQty AS Qty
              FROM dbo.tucJobArchive a WITH (NOLOCK)
              WHERE a.ucjbVoid = 0 AND a.ucjbDate >= @Day AND a.ucjbDate < @Next
                AND a.BookingParentID IN (" + string.Join(", ", names) + @")
                AND (@NpAgentId IS NULL OR a.NpAgentId = @NpAgentId)
                AND NOT EXISTS (SELECT 1 FROM dbo.tucJob l WITH (NOLOCK) WHERE l.ucjbID = a.ucjbID)
              ORDER BY a.ucjbID";
        return Context.Database.SqlQueryRaw<ArchivedLinehaulMasterRow>(sql, parameters.ToArray()).ToListAsync();
    }

    public class ArchivedLinehaulMasterRow
    {
        public int JobId { get; set; }
        public string? JobNumber { get; set; }
        public int? ClientId { get; set; }
        public string? ClientCode { get; set; }
        public string? FromAddress { get; set; }
        public string? ToAddress { get; set; }
        public int? CourierId { get; set; }
        public int? AgentId { get; set; }
        public short? Qty { get; set; }
    }

    // Actual RVW_stpLineHaulRuns output columns (verified 2026-08-07
    // via OBJECT_DEFINITION inspection - the SP builds a #t1 temp
    // table from the CTE then SELECTs it). No Percent / class / CourierId
    // columns - those were speculative on the master DTO shape.
    private class RawLinehaulRunRow
    {
        public int ToDepotId { get; set; }
        public string? Name { get; set; }
        public string? FromDepot { get; set; }
        public string? ToDepot { get; set; }
        public int TotalJobs { get; set; }
        public int LinehaulRunID { get; set; }
        public int ScannedItems { get; set; }
        public int ExpectedItems { get; set; }
        public string? MasterJobNumber { get; set; }
        public string? Pallet { get; set; }
        public int? AgentID { get; set; }
        public string? AgentName { get; set; }
        public bool IsNpAgent { get; set; }
        public string? CourierCode { get; set; }
        public string? CourierName { get; set; }
    }

    /// <summary>
    /// GET /api/runviewer/runs/overview - region roll-up for Home
    /// overview box. NP-scoped via @NpAgentId. Client filter nulled for
    /// NP sessions (NP portal client isn't the customer client).
    /// </summary>
    public async Task<List<RegionOverviewDto>> GetRunRegionOverviewAsync(RegionOverviewRequest request)
    {
        var scope = await scopeResolver.ResolveAsync();
        if (scope is { IsAdmin: false, NpAgentId: null })
        {
            return [];
        }

        var effectiveClientIds = scope.IsAdmin ? request.ClientIds : null;

        // Tenant SP (4 params): RunDate, ClientIds, SpeedIds, NpAgentId.
        // Result: ID, Label, Active, SortScan, PickedUp, RunScan, ToDo,
        // Total, Percent, class (verified 2026-08-07). Home variant does
        // NOT emit Pallet; linehaul variant does (Section 9.3).
        // 20261221160300: @GroupByBranch splits each depot row per client branch. Only when the tenant's
        // Branch filter switch is on AND it has 2 or more active branches; otherwise the M1 shape, unchanged.
        // Never @Branches here (decision Q2): the Overview ignores the Branch selection.
        if (!await ShouldGroupOverviewByBranchAsync())
        {
            var rows = await Context.Database.SqlQueryRaw<RawOverviewRow>(
                @"EXEC dbo.RVW_stpRunOverview
                    @RunDate = @RunDate,
                    @ClientIds = @ClientIds,
                    @SpeedIds = @SpeedIds,
                    @NpAgentId = @NpAgentId",
                SpParam.Of("@RunDate", request.RunDate),
                SpParam.Of("@ClientIds", effectiveClientIds),
                SpParam.Of("@SpeedIds", request.SpeedIds),
                SpParam.Of("@NpAgentId", scope.NpAgentId))
                .ToListAsync();

            return [.. rows.Select(MapOverview)];
        }

        var grouped = await Context.Database.SqlQueryRaw<RawOverviewBranchRow>(
            @"EXEC dbo.RVW_stpRunOverview
                @RunDate = @RunDate,
                @ClientIds = @ClientIds,
                @SpeedIds = @SpeedIds,
                @NpAgentId = @NpAgentId,
                @GroupByBranch = @GroupByBranch",
            SpParam.Of("@RunDate", request.RunDate),
            SpParam.Of("@ClientIds", effectiveClientIds),
            SpParam.Of("@SpeedIds", request.SpeedIds),
            SpParam.Of("@NpAgentId", scope.NpAgentId),
            SpParam.Of("@GroupByBranch", true))
            .ToListAsync();

        // Scope guard on the grouped rows: a branch-limited caller keeps only their branches' rows, plus the
        // 'No branch' rows when the default branch is theirs. Ungrouped rows carry no branch and stay as they
        // were (pre-existing gap, FYI_FOR_STEVE).
        var visible = OverviewRowsInScope(grouped, r => r.BranchId,
            branchGuard.IsRestricted, branchGuard.BranchIds, branchGuard.DefaultBranchInScope);
        return [.. visible.Select(r =>
        {
            var dto = MapOverview(r);
            dto.BranchId = r.BranchId;
            dto.BranchName = r.BranchName;
            return dto;
        })];
    }

    /// <summary>Grouped Overview only when the switch is on and the tenant has 2 or more active branches.</summary>
    private async Task<bool> ShouldGroupOverviewByBranchAsync()
    {
        if (branchFilter is null || !await branchFilter.IsEnabledAsync()) return false;
        return await Context.TblBranches.CountAsync(b => b.Active) >= 2;
    }

    /// <summary>Overview rows a caller may see. Public static so the rule is unit-testable without the proc.</summary>
    public static IEnumerable<T> OverviewRowsInScope<T>(
        IEnumerable<T> rows, Func<T, int?> branchOf, bool restricted, IReadOnlyCollection<int> claim, bool defaultBranchInScope) =>
        restricted
            ? rows.Where(r => branchOf(r) is int b ? claim.Contains(b) : defaultBranchInScope)
            : rows;

    private static RegionOverviewDto MapOverview(RawOverviewRow r) => new()
    {
        RegionId = r.ID,
        Region = r.Label,
        Total = r.Total,
        SortScan = r.SortScan,
        RunScan = r.RunScan,
        PickedUp = r.PickedUp,
        ToDo = r.ToDo,
        Percent = r.Percent,
        Class = r.@class,
        Active = r.Active,
        Pallet = null // home variant does not carry Pallet
    };

    private class RawOverviewRow
    {
        public int ID { get; set; }
        public string? Label { get; set; }
        public bool Active { get; set; }
        public int SortScan { get; set; }
        public int PickedUp { get; set; }
        public int RunScan { get; set; }
        public int ToDo { get; set; }
        public int Total { get; set; }
        public decimal Percent { get; set; }
        // 'class' collides with the C# keyword; use verbatim identifier
        // via @class. EF binds by name; the @ prefix is a compile-time
        // escape only.
        public string? @class { get; set; }
    }

    // @GroupByBranch = 1 shape: the legacy columns followed by BranchId, BranchName.
    private class RawOverviewBranchRow : RawOverviewRow
    {
        public int? BranchId { get; set; }
        public string? BranchName { get; set; }
    }

    // Linehaul overview has its OWN shape (verified 2026-08-07): no
    // SortScan / RunScan columns unlike the home variant. Standalone
    // (does NOT inherit RawOverviewRow) so EF's column-presence check
    // does not demand those columns.
    private class RawLinehaulOverviewRow
    {
        public int ID { get; set; }
        public string? Label { get; set; }
        public bool Active { get; set; }
        public int Total { get; set; }
        public int ToDo { get; set; }
        public int PickedUp { get; set; }
        public string? Pallet { get; set; }
        public decimal Percent { get; set; }
        public string? @class { get; set; }
    }

    /// <summary>
    /// GET /api/runviewer/runs/linehaul/overview - linehaul region
    /// roll-up. Includes Pallet column per Section 9.3.
    /// </summary>
    public async Task<List<RegionOverviewDto>> GetLinehaulRegionOverviewAsync(RegionOverviewRequest request)
    {
        var scope = await scopeResolver.ResolveAsync();
        if (scope is { IsAdmin: false, NpAgentId: null })
        {
            return [];
        }

        var effectiveClientIds = scope.IsAdmin ? request.ClientIds : null;

        var branches = await BranchesAsync(request.BranchIds);
        if (branches.NoRows) return [];

        // Tenant SP (6 params, verified 2026-08-07): RunDate, ClientIds,
        // SpeedIds, FromRegions, Regions, NpAgentId. Plus @Branches (20261221160200).
        var rows = await Context.Database.SqlQueryRaw<RawLinehaulOverviewRow>(
            @"EXEC dbo.RVW_stpLinehaulOverview
                @RunDate = @RunDate,
                @ClientIds = @ClientIds,
                @SpeedIds = @SpeedIds,
                @FromRegions = @FromRegions,
                @Regions = @Regions,
                @NpAgentId = @NpAgentId,
                @Branches = @Branches",
            SpParam.Of("@RunDate", request.RunDate),
            SpParam.Of("@ClientIds", effectiveClientIds),
            SpParam.Of("@SpeedIds", request.SpeedIds),
            SpParam.Of("@FromRegions", request.FromRegionIds),
            SpParam.Of("@Regions", request.RegionIds),
            SpParam.Of("@NpAgentId", scope.NpAgentId),
            SpParam.Of("@Branches", branches.Branches))
            .ToListAsync();

        return
        [
            .. rows.Select(r => new RegionOverviewDto
            {
                RegionId = r.ID,
                Region = r.Label,
                Total = r.Total,
                SortScan = 0, // not returned by linehaul variant
                RunScan = 0, // not returned by linehaul variant
                PickedUp = r.PickedUp,
                ToDo = r.ToDo,
                Percent = r.Percent,
                Class = r.@class,
                Active = r.Active,
                Pallet = r.Pallet
            })
        ];
    }

    /// <summary>
    /// GET /api/runviewer/runs/job-siblings?jobId= - returns the family
    /// of related jobs for the Detail Related-tabs strip. NP-scoped -
    /// the anchor must be in the caller's NP scope, and NP callers get
    /// only the siblings whose tucJob.NpAgentId is theirs (K7).
    /// </summary>
    public async Task<List<SiblingJobDto>> GetJobSiblingsAsync(int jobId)
    {
        var scope = await scopeResolver.ResolveAsync();
        if (scope is { IsAdmin: false, NpAgentId: null })
        {
            return [];
        }

        // SP signature is (@JobID) only - does NOT accept @NpAgentId.
        // The family is derived from tucJob.ParentID/RootParentId, so an
        // NP-owned anchor walks only to NP-owned siblings.
        //
        // That reasoning protects the SIBLINGS of an in-scope anchor. It
        // never validated the ANCHOR, so a partner could pass any jobId
        // and receive the family, Amount included (mapped at
        // MapRawBulkJobRowToDto). Guard the anchor explicitly, the same
        // way GetBulkJobAsync does at RouteViewerJobService.cs:49.
        // Kevin's call 2026-10-01 (D7): app-side guard rather than adding
        // @NpAgentId to RVW_stpJobSiblings. D7 also kept the whole family
        // unfiltered; that part is superseded 2026-11-13 (K7, below).
        // See NP-PAY-PART4-TODO.md T13.
        //
        // CRITICAL: @JobID here is tucJob.ucjbID (the LIVE job id),
        // NOT tblBulkJob.BulkJobID. If the caller passes 0 / negative /
        // an unknown id, the SP short-circuits with `IF @FamilyRoot IS
        // NULL RETURN;` and produces NO result set. EF's SqlQueryRaw
        // surfaces the empty reader as "column missing", not "0 rows",
        // so guard here rather than letting the raw exception bubble.
        if (jobId <= 0)
        {
            return [];
        }

        // Throws NpLabelScopeException -> 403 at RunViewerRunController:142.
        // No-op for admin scope.
        await scopeGuard.EnsureTucJobInScopeAsync(jobId);

        // Both RVW_stpJobSiblings and RVW_stpBulkRunJobs return the SAME
        // wide-row shape (sp-reference/runviewer-overview.md line 121
        // "BulkJob.cs for inner-grid + detail rows consumed by
        // JobSiblings + BulkRunJobs"). Reuse RawBulkRunJobRow to
        // guarantee the mapping is bit-identical.
        List<RawBulkRunJobRow> raw;
        try
        {
            raw = await Context.Database.SqlQueryRaw<RawBulkRunJobRow>(
                @"EXEC dbo.RVW_stpJobSiblings @JobID = @JobID",
                SpParam.Of("@JobID", jobId))
                .ToListAsync();
        }
        catch (InvalidOperationException ex) when (ex.Message.Contains("was not present"))
        {
            // SP hit the early-return branch (job not in tucJob yet, or
            // family root missing). Empty family = no tabs to render.
            logger.LogDebug("JobSiblings early-return for jobId={JobId}: {Msg}", jobId, ex.Message);
            return [];
        }

        // NP leak K7 (2026-11-13, Kevin's call, supersedes D7 above): a family
        // can mix NpAgentIds (e.g. an NP-owned DEL leg under Urgent-owned
        // linehaul legs), and the anchor guard alone returned the foreign
        // legs with their full job payload. NP sessions keep only the legs
        // whose tucJob.NpAgentId is theirs; a partial family is accepted.
        // B2: branch scope filter joins here once B2 lands.
        if (!scope.IsAdmin)
        {
            var familyIds = raw.Select(r => r.JobID).Where(id => id > 0).Distinct().ToList();
            var ownIds = (await Context.TucJobs
                .Where(j => familyIds.Contains(j.UcjbId) && j.NpAgentId == scope.NpAgentId)
                .Select(j => j.UcjbId)
                .ToListAsync()).ToHashSet();
            raw = [.. raw.Where(r => ownIds.Contains(r.JobID))];
        }

        // RVW_stpJobSiblings emits `CAST(NULL as int) AS BulkJobID` for
        // every row (SP is tucJob-centric and doesn't know about
        // tblBulkJob). But the frontend Related-tabs strip needs a real
        // BulkJobID to fire a subsequent `/api/runviewer/jobs/{bulkJobId}`
        // click. Resolve via a bulk lookup against tblBulkJob keyed on
        // tucJob.ucjbID = tblBulkJob.JobID. Missing rows fall back to 0
        // and get filtered from the tab strip on the client.
        var siblingJobIds = raw.Select(r => r.JobID).Where(id => id > 0).Distinct().ToList();
        var bulkLookup = siblingJobIds.Count == 0
            ? new Dictionary<int, int>()
            : (await Context.TblBulkJobs
                .Where(b => b.JobId != null && siblingJobIds.Contains(b.JobId!.Value))
                .Select(b => new { JobId = b.JobId!.Value, b.BulkJobId })
                .ToListAsync())
                .GroupBy(x => x.JobId)          // defensive - a tucJob CAN have multiple bulk rows historically
                .ToDictionary(g => g.Key, g => g.First().BulkJobId);

        return
        [
            .. raw.Select(r =>
            {
                var bulkJobId = bulkLookup.TryGetValue(r.JobID, out var bid) ? bid : 0;
                return new SiblingJobDto
                {
                    JobId = r.JobID,
                    BulkJobId = bulkJobId,
                    JobNumber = r.JobNumber,
                    JobStatus = r.JobStatus,
                    TabLabel = DeriveTabLabel(r.JobNumber),
                    // Reuse the shared mapper so tab-click renders read
                    // the same wide-row shape as the run-jobs grid.
                    Job = MapRawBulkJobRowToDto(r, bulkJobId)
                };
            })
        ];
    }

    // Family-tab label heuristic:
    //   ...LHP -> "*LHP"
    //   ...LH1..LHn -> "*LH1" (last 3-4 chars starting with LH)
    //   ...DEL -> "*DEL"
    //   otherwise -> the full jobNumber (parent row / DD prefix)
    private static string DeriveTabLabel(string? jobNumber)
    {
        if (string.IsNullOrWhiteSpace(jobNumber))
        {
            return "#";
        }

        var trimmed = jobNumber.Trim().ToUpperInvariant();
        if (trimmed.EndsWith("LHP"))
        {
            return "*LHP";
        }

        if (trimmed.EndsWith("DEL"))
        {
            return "*DEL";
        }

        // LH1..LHn (n up to 2 digits)
        for (var digits = 2; digits >= 1; digits--)
        {
            if (trimmed.Length >= 2 + digits)
            {
                var tail = trimmed[^(2 + digits)..];
                if (tail.StartsWith("LH") && int.TryParse(tail[2..], out _))
                {
                    return "*" + tail;
                }
            }
        }
        return jobNumber;
    }

    // RawSiblingRow was removed 2026-08-10: siblings SP returns the
    // same shape as BulkRunJobs (see MapRawBulkJobRowToDto note), so
    // both call sites now reuse RawBulkRunJobRow.
}
