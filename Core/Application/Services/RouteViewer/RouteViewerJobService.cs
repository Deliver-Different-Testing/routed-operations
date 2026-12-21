// Route Viewer read-side single-job service. Wraps:
// - RVW_stpBulkJob (single-job read - CS drill-down + Detail refresh)
// - RVW_stpBulkJob_ByJobNumber (job-number search - Home top-bar + CS)
// - RVW_stpPrintJobsV2 (Print Manager grid)
// - RVW_stpPrintJobChildren (multibox chevron expand)
// - RVW_stpJobItems (per-item barcode list)
//
// LANDMINE T.8: RVW_stpBulkJob (single-job SP) does NOT project the
// ParentJobID column that RVW_stpBulkRunJobs + RVW_stpJobSiblings do.
// This means opening a job by direct BulkJobID (deep-link, CS event
// drill-down) leaves currentJob.ParentJobID undefined - the client-side
// Related-tabs strip must fall back to the jobNumber-suffix heuristic
// when null (documented in BulkJobDto and Section 16 field-level notes).
// Service preserves the SP contract verbatim; frontend deals with the
// fallback.
//
// KNOWN CAVEAT: JobSearch's NP guard is via SP @NpAgentId only; the
// service does not additionally short-circuit for degenerate NP scope
// because the SP already returns empty in that case. Belt-and-braces
// added on the run/filter services matches legacy defence-in-depth.
using System.Data;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.RouteViewer;
using RoutedOperations.Core.Application.Services.Np;
using RoutedOperations.Core.Application.Services.Branches;
using RoutedOperations.Core.Domain;

namespace RoutedOperations.Core.Application.Services.RouteViewer;

public class RouteViewerJobService(
    IDbContextFactory<DynamicDespatchDbContext> contextFactory,
    INpScopeResolver scopeResolver,
    INpScopeGuard scopeGuard,
    IBranchScopeGuard branchGuard,
    S3PhotoReader s3PhotoReader,
    ILogger<RouteViewerJobService> logger,
    // Optional so callers built without it (tests) behave as the Branch filter switch being OFF.
    IBranchFilterNormaliser? branchFilter = null) : BaseService(contextFactory)
{
    /// <summary>
    /// GET /api/runviewer/jobs/{bulkJobId} - single job read. Feeds the
    /// Detail panel refresh + CS event drill-down. Note the T.8 gap:
    /// ParentJobID is NOT projected on this SP; client-side must fall
    /// back to jobNumber-suffix heuristic when null.
    /// </summary>
    public async Task<BulkJobDto?> GetBulkJobAsync(int bulkJobId)
    {
        // Row-level guard: NP scope must not see cross-scope jobs.
        // Currently throws for NP sessions pending TucJob.RouteViewer
        // NpAgentId projection (P0 TODO in NpScopeGuard). Admin scope
        // short-circuits to no-op.
        await scopeGuard.EnsureBulkJobInScopeAsync(bulkJobId);

        logger.LogInformation("GetBulkJobAsync bulkJobId={BulkJobId}", bulkJobId);

        // EF cannot compose over EXEC (`.FirstOrDefaultAsync()` tries to
        // add TOP 1 and blows up with "non-composable SQL"). Materialise
        // the row set, then take the first record. RVW_stpBulkJob returns
        // 0-or-1 rows so the cost of ToListAsync is trivial.
        //
        // Column-shape note: RVW_stpBulkJob is the *narrow* single-job
        // SP and does not project agent / scan-flag / window / notes
        // metadata that RVW_stpBulkRunJobs + RVW_stpPrintJobsV2 emit.
        // Materialise into a per-SP raw row and map to BulkJobDto with
        // sensible defaults for the absent fields; the Detail pane
        // frontend hides them when null.
        var raw = await Context.Database.SqlQueryRaw<RawSingleJobRow>(
            @"EXEC dbo.RVW_stpBulkJob @BulkJobID = @BulkJobID",
            SpParam.Of("@BulkJobID", bulkJobId))
            .ToListAsync();
        var r = raw.FirstOrDefault();
        if (r == null)
        {
            return null;
        }

        return new BulkJobDto
        {
            // NULL JobID = a bulk job never booked into tucJob; 0 is the
            // "no tucJob" value the other RVW row mappers and the frontend use.
            JobId = r.JobID ?? 0,
            BulkJobId = r.BulkJobID ?? bulkJobId,
            JobNumber = r.JobNumber,
            ClientCode = r.ClientCode,
            ClientId = r.ClientID,
            ReadyTime = r.ReadyTime,
            FromAddress = r.FromAddress,
            ToAddress = r.ToAddress,
            FromSuburb = r.FromSuburb,
            ToSuburb = r.ToSuburb,
            PickUpLatitude = (decimal?)r.fromLat,
            PickUpLongitude = (decimal?)r.fromLng,
            ToLat = (decimal?)r.toLat,
            ToLng = (decimal?)r.toLng,
            Notes = r.Notes,
            PODName = r.PODName,
            PODTime = r.PODTime,
            Speed = r.Speed,
            CourierId = r.CourierID,
            CourierCode = r.CourierCode,
            CourierName = r.CourierName,
            CourierPhone = r.CourierPhone,
            RunOrder = r.RunOrder,
            JobStatus = r.JobStatus,
            TrackingLink = r.TrackingLink,
            // Detail-pane extras (2026-08-08): forward the fields the
            // Route Viewer JobDetail renders. Agent + scan / window
            // fields aren't projected by this narrow SP, so they stay
            // null (frontend hides on null).
            Amount = r.Amount,
            Size = r.Size?.ToString(),
            Qty = r.Items,
            RefA = r.ClientRefa,
            RefB = r.ClientRefb,
            OurRef = r.OurRef,
            ToCompany = r.CompanyName,
            DeliverToContact = r.ContactName,
            TrackingEmail = r.Email,
            ProofOfDeliveryMobile = r.Mobile,
            BookDate = r.DeliveryDate,
            BookTime = r.ReadyTime,
            FromPostCode = r.FromPostCode,
            ToPostCode = r.ToPostCode
        };
    }

    // Row shape emitted by dbo.RVW_stpBulkJob (single-job read). Kept
    // separate from BulkJobDto because the SP omits the agent / scan /
    // window / notes columns that Bulk-run-jobs + Print-jobs SPs return.
    private class RawSingleJobRow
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
        public int? Size { get; set; }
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
        public byte? RunOrder { get; set; }
        // tblBulkJob.JobID is NULL until the bulk job is booked into tucJob.
        public int? JobID { get; set; }
        public string? PODName { get; set; }
        public DateTime? PODTime { get; set; }
        public string? CourierName { get; set; }
        public string? CourierPhone { get; set; }
        public string? CourierCode { get; set; }
        public int? BulkJobID { get; set; }
        public string? FromCity { get; set; }
        public string? ToCity { get; set; }
        public int? FromPostCode { get; set; }
        public int? ToPostCode { get; set; }
        public string? PODPhoto { get; set; }
        public string? DeliverySignature { get; set; }
        public string? TrackingLink { get; set; }
    }

    /// <summary>
    /// GET /api/runviewer/jobs/search?jobNumber= - job-number search
    /// for the Home top-bar + CS job-typeahead. Returns the matching
    /// BulkJobDto or null. NP-scoped via @NpAgentId inside the SP.
    /// </summary>
    public async Task<BulkJobDto?> SearchByJobNumberAsync(string jobNumber)
    {
        if (string.IsNullOrWhiteSpace(jobNumber))
        {
            return null;
        }

        // Row-level guard by job number (throws for NP scope pending
        // TucJob NpAgentId projection).
        await scopeGuard.EnsureTucJobByNumberInScopeAsync(jobNumber);

        // RVW_stpBulkJob_ByJobNumber is a *lookup* SP that returns only
        // 4 columns: BulkJobID, BookDate, BulkRegionId, RunID. It does
        // NOT return a full BulkJobDto shape. Chain to GetBulkJobAsync
        // once we resolve the BulkJobID so the caller gets a fully
        // populated detail row for its deep-link jump. The lookup SP
        // takes only @JobNumber - no NP filter param.
        var hits = await Context.Database.SqlQueryRaw<BulkJobLookupRow>(
            @"EXEC dbo.RVW_stpBulkJob_ByJobNumber @JobNumber = @JobNumber",
            SpParam.Of("@JobNumber", jobNumber))
            .ToListAsync();
        var hit = hits.FirstOrDefault();
        if (hit == null || hit.BulkJobID == 0)
        {
            return null;
        }

        return await GetBulkJobAsync(hit.BulkJobID);
    }

    private class BulkJobLookupRow
    {
        public int BulkJobID { get; set; }
        public DateTime? BookDate { get; set; }
        public int? BulkRegionId { get; set; }
        public int? RunID { get; set; }
    }

    /// <summary>
    /// GET /api/runviewer/jobs/print-list - the Print Manager grid.
    /// Wraps RVW_stpPrintJobsV2. SP signature (verified 2026-08-14 via
    /// sys.parameters on both NZ + DFRNT tenants) is 4 params only:
    /// @ClientID, @RunDate, @Regions, @ClientIDs. NP short-circuit
    /// mirrors the other grid services.
    /// SP output columns (verified via OBJECT_DEFINITION):
    /// ClientID, ClientCode, JobNumber, DeliveryDate (varchar), ReadyTime,
    /// CompanyName, ContactName, ToAddress, ToSuburb, JobID, BulkJobID,
    /// Items, BookTime, ClientRefa, ClientRefb, Multibox, Email, Mobile,
    /// Notes, Speed, SpeedID, OurRef, PickUpLatitude, PickUpLongitude,
    /// DeliveryLatitude, DeliveryLongitude. Map into BulkJobDto via a
    /// raw-row buffer so the DTO can carry richer downstream fields
    /// without breaking EF's strict column-match.
    /// </summary>
    public async Task<List<BulkJobDto>> GetPrintJobListAsync(BulkRunListRequest request)
    {
        var scope = await scopeResolver.ResolveAsync();
        if (scope is { IsAdmin: false, NpAgentId: null })
        {
            return [];
        }

        var effectiveClientId = scope.IsAdmin ? request.ClientId : null;
        var effectiveClientIds = scope.IsAdmin ? request.ClientIds : null;

        var sql = @"EXEC dbo.RVW_stpPrintJobsV2
                @ClientID = @ClientID,
                @RunDate = @RunDate,
                @Regions = @Regions,
                @ClientIDs = @ClientIDs,
                @NpAgentId = @NpAgentId";
        var parameters = new List<SqlParameter>
        {
            SpParam.Of("@ClientID", effectiveClientId),
            SpParam.Of("@RunDate", request.RunDate),
            SpParam.Of("@Regions", request.RegionIds),
            SpParam.Of("@ClientIDs", effectiveClientIds),
            // NP leak K1 (2026-11-13, migration 20261113140200): NP sessions
            // pass their agent so the SP keeps only their jobs; admin NULL = all.
            // B2: branch scope (BranchIds) joins here once B2 lands.
            SpParam.Of("@NpAgentId", scope.IsAdmin ? null : scope.NpAgentId)
        };
        // #880: the "Include on-demand" toggle adds the tucJob-only jobs
        // (BulkJobId 0). Sent only when on, as the SP's last parameter
        // (bit = 0), so the default call is today's call unchanged.
        if (request.IncludeOnDemand == true)
        {
            sql += @",
                @IncludeOnDemand = @IncludeOnDemand";
            parameters.Add(new SqlParameter("@IncludeOnDemand", SqlDbType.Bit) { Value = true });
        }

        var rows = await Context.Database.SqlQueryRaw<RawPrintJobRow>(sql, [.. parameters])
            .ToListAsync();

        // Branches B2: branch-limited staff see only the jobs whose family is theirs (the procedure takes no branch parameter).
        rows = await branchGuard.FilterJobRowsAsync(rows, r => r.JobID, r => r.ClientID, _ => null);

        return
        [
            .. rows.Select(r => new BulkJobDto
            {
                JobId = r.JobID ?? 0,
                BulkJobId = r.BulkJobID,
                ClientId = r.ClientID,
                ClientCode = r.ClientCode,
                JobNumber = r.JobNumber,
                BookDate = r.DeliveryDate,
                BookTime = r.ReadyTime,
                ReadyTime = r.ReadyTime,
                ToCompany = r.CompanyName,
                DeliverToContact = r.ContactName,
                ToAddress = r.ToAddress,
                ToSuburb = r.ToSuburb,
                Qty = ToShortQty(r.Items),
                RefA = r.ClientRefa,
                RefB = r.ClientRefb,
                MultiBox = r.Multibox ?? false,
                TrackingEmail = r.Email,
                ProofOfDeliveryEmail = r.Email,
                ProofOfDeliveryMobile = r.Mobile,
                DeliverToPhone = r.Mobile,
                Notes = r.Notes,
                Speed = r.Speed,
                SpeedID = r.SpeedID,
                OurRef = r.OurRef,
                PickUpLatitude = ParseCoord(r.PickUpLatitude),
                PickUpLongitude = ParseCoord(r.PickUpLongitude),
                ToLat = ParseCoord(r.DeliveryLatitude),
                ToLng = ParseCoord(r.DeliveryLongitude)
            })
        ];
    }

    // tblBulkJob lat/lng columns are nvarchar(50); blank or junk -> null.
    private static decimal? ParseCoord(string? raw) =>
        decimal.TryParse(raw, System.Globalization.NumberStyles.Float,
            System.Globalization.CultureInfo.InvariantCulture, out var v) ? v : null;

    /// <summary>Print procs return Items as int; BulkJobDto.Qty is short (the
    /// smallint ucjbQty / Qty columns). Clamp instead of an unchecked cast,
    /// which wrapped 40000 to -25536.</summary>
    public static short? ToShortQty(int? items) =>
        items == null ? null : (short)Math.Clamp(items.Value, short.MinValue, short.MaxValue);

    /// <summary>Exact column shape of RVW_stpPrintJobsV2 output. Kept
    /// separate from BulkJobDto so EF's strict FromSql column-match
    /// stays happy and the DTO can grow additional aliased fields.</summary>
    private class RawPrintJobRow
    {
        public int? ClientID { get; set; }
        public string? ClientCode { get; set; }
        public string? JobNumber { get; set; }
        public string? DeliveryDate { get; set; }
        public string? ReadyTime { get; set; }
        public string? CompanyName { get; set; }
        public string? ContactName { get; set; }
        public string? ToAddress { get; set; }
        public string? ToSuburb { get; set; }
        public int? JobID { get; set; }
        public int BulkJobID { get; set; }
        public int? Items { get; set; }
        public DateTime? BookTime { get; set; }
        public string? ClientRefa { get; set; }
        public string? ClientRefb { get; set; }
        public bool? Multibox { get; set; }
        public string? Email { get; set; }
        public string? Mobile { get; set; }
        public string? Notes { get; set; }
        public string? Speed { get; set; }
        public int? SpeedID { get; set; }
        public string? OurRef { get; set; }
        // nvarchar(50) in the SP output (tblBulkJob columns). Typed as
        // double these threw InvalidCast for every caller once a row had a
        // coordinate. Parsed in ParseCoord.
        public string? PickUpLatitude { get; set; }
        public string? PickUpLongitude { get; set; }
        public string? DeliveryLatitude { get; set; }
        public string? DeliveryLongitude { get; set; }
    }

    /// <summary>
    /// GET /api/runviewer/jobs/print-children?runDate=&bulkJobId= -
    /// multibox chevron expand for Print Manager rows.
    /// </summary>
    public async Task<List<BulkJobDto>> GetPrintJobChildrenAsync(DateTime? runDate, int bulkJobId)
    {
        await scopeGuard.EnsureBulkJobInScopeAsync(bulkJobId);

        // Own 23-column row type: straight into BulkJobDto EF threw "The
        // required column 'AgentId' was not present" on every chevron expand.
        var children = await Context.Database.SqlQueryRaw<RawPrintJobChildRow>(
            // Named, not positional: the SP declares (@BulkJobID, @RunDate)
            // in that order, and this call passed them the other way round.
            // datetime -> int is not an implicit assignment conversion, so
            // every call raised "Implicit conversion from data type datetime
            // to int is not allowed" and the multibox chevron expand never
            // opened. Verified against the live SP 2026-09-29.
            @"EXEC dbo.RVW_stpPrintJobChildren @BulkJobID = @BulkJobID, @RunDate = @RunDate",
            SpParam.Of("@RunDate", runDate),
            SpParam.Of("@BulkJobID", bulkJobId))
            .ToListAsync();

        // Same field mapping as GetPrintJobListAsync, so a child row reads
        // like its parent row in Print Manager.
        return
        [
            .. children.Select(r => new BulkJobDto
            {
                JobId = r.JobID ?? 0,
                BulkJobId = r.BulkJobID ?? 0,
                ClientId = r.ClientID,
                ClientCode = r.ClientCode,
                JobNumber = r.JobNumber,
                BookDate = r.DeliveryDate,
                BookTime = r.ReadyTime,
                ReadyTime = r.ReadyTime,
                ToCompany = r.CompanyName,
                DeliverToContact = r.ContactName,
                ToAddress = r.ToAddress,
                ToSuburb = r.ToSuburb,
                Qty = ToShortQty(r.Items),
                RefA = r.ClientRefa,
                RefB = r.ClientRefb,
                MultiBox = r.Multibox ?? false,
                TrackingEmail = r.Email,
                ProofOfDeliveryEmail = r.Email,
                ProofOfDeliveryMobile = r.Mobile,
                DeliverToPhone = r.Mobile,
                Notes = r.Notes,
                Speed = r.Speed,
                SpeedID = r.SpeedID,
                OurRef = r.OurRef
            })
        ];
    }

    /// <summary>Exact column shape of RVW_stpPrintJobChildren (23 columns).
    /// Edit together with the proc.</summary>
    private class RawPrintJobChildRow
    {
        public int? ClientID { get; set; }
        public string? ClientCode { get; set; }
        public string? JobNumber { get; set; }
        public string? DeliveryDate { get; set; }
        public string? ReadyTime { get; set; }
        public string? CompanyName { get; set; }
        public string? ContactName { get; set; }
        public string? ToAddress { get; set; }
        public string? ToSuburb { get; set; }
        public int? JobID { get; set; }
        public int? BulkJobID { get; set; }
        public int? Items { get; set; }
        public DateTime? BookTime { get; set; }
        public string? ClientRefa { get; set; }
        public string? ClientRefb { get; set; }
        public bool? Multibox { get; set; }
        public string? Email { get; set; }
        public string? Mobile { get; set; }
        public string? Notes { get; set; }
        public string? Speed { get; set; }
        public int? SpeedID { get; set; }
        public string? OurRef { get; set; }
        public int? ItemID { get; set; }
    }

    /// <summary>GET /api/runviewer/jobs/items?bulkJobId=&runDate= -
    /// per-item barcode rows. Live/bulk source branch: BulkParentID
    /// resolves the parent, then chooses tucJobItems (live) vs
    /// tblBulkJobItems (not-yet-pushed) via Done=1 probe (per SP body).</summary>
    public async Task<List<JobItemDto>> GetJobItemsAsync(int bulkJobId, DateTime? runDate)
    {
        await scopeGuard.EnsureBulkJobInScopeAsync(bulkJobId);

        return await Context.Database.SqlQueryRaw<JobItemDto>(
            @"EXEC dbo.RVW_stpJobItems @BulkJobID, @RunDate",
            SpParam.Of("@BulkJobID", bulkJobId),
            SpParam.Of("@RunDate", runDate))
            .ToListAsync();
    }

    /// <summary>GET /api/runviewer/jobs/client-intel?mobile= - client
    /// intel record (dangerous-dog + notes) keyed by phone.</summary>
    public async Task<ClientIntelDto?> GetClientIntelAsync(string mobile)
    {
        if (string.IsNullOrWhiteSpace(mobile))
        {
            return null;
        }

        // NP leak K6 (2026-11-13): an NP may read intel only for a mobile
        // that belongs to one of its own jobs (Kevin's call: scope by
        // mobile, not a blanket NP block, so the NP's own Detail pane keeps
        // its intel box). Throws NpLabelScopeException -> 403; admin no-op.
        // B2: branch scope check joins here once B2 lands.
        await scopeGuard.EnsureMobileInScopeAsync(mobile);

        // EXEC is not composable (FirstOrDefaultAsync threw for every
        // caller) and the SP emits Dog / DeliveryPhoto / Notes only.
        var rows = await Context.Database.SqlQueryRaw<RawClientIntelRow>(
            @"EXEC dbo.RVW_stpClientIntel @Mobile",
            SpParam.Of("@Mobile", mobile))
            .ToListAsync();
        var r = rows.FirstOrDefault();
        if (r == null)
        {
            return null;
        }

        return new ClientIntelDto
        {
            Mobile = mobile,
            Dog = r.Dog ?? false,
            Notes = r.Notes,
            HasPhoto = r.DeliveryPhoto is { Length: > 0 }
        };
    }

    /// <summary>Exact column shape of RVW_stpClientIntel.</summary>
    private class RawClientIntelRow
    {
        public bool? Dog { get; set; }
        public byte[]? DeliveryPhoto { get; set; }
        public string? Notes { get; set; }
    }

    /// <summary>GET /api/runviewer/jobs/client-intel-images?mobile= -
    /// intel photo carousel. Fetches from S3 prefix
    /// `{mobile}-ClientIntel*`.</summary>
    public async Task<List<ClientIntelImageDto>> GetClientIntelImagesAsync(string mobile)
    {
        if (string.IsNullOrWhiteSpace(mobile))
        {
            return [];
        }

        // NP leak K6: same mobile scope as GetClientIntelAsync. B2: see above.
        await scopeGuard.EnsureMobileInScopeAsync(mobile);
        try
        {
            return await s3PhotoReader.GetClientIntelPhotosAsync(mobile);
        }
        catch (InvalidOperationException)
        {
            // S3Bucket env var not configured - return empty rather
            // than 500. Client Intel box renders "no photos" state.
            return [];
        }
    }

    /// <summary>GET /api/runviewer/jobs/pod-photos?bulkJobId= - POD
    /// photos + delivery signatures for the Detail carousel + Email
    /// POD attachment. Reads S3 month-scoped path derived from the
    /// job's POD date; caller supplies bulkJobId only.</summary>
    public async Task<List<byte[]>> GetBulkJobPhotosAsync(int bulkJobId)
    {
        await scopeGuard.EnsureBulkJobInScopeAsync(bulkJobId);

        // Look up the JobID + POD year/month to build the S3 pattern.
        // POD time lives on tblJob.CompletedTime (NOT on tblBulkJob -
        // an earlier fabricated `TblBulkJob.PodTime` mapping broke
        // /api/runs with SqlException "Invalid column name 'PODTime'";
        // see TblBulkJob.RouteViewer.cs). tblJob has no EF entity here,
        // so join via raw SQL. Returns 0 rows when the job is not yet
        // completed - photo carousel renders empty in that case.
        var podRows = await Context.Database.SqlQueryRaw<PodLookupRow>(
            @"SELECT TOP 1 b.JobID AS JobId, j.CompletedTime AS PodTime
              FROM dbo.tblBulkJob b WITH (NOLOCK)
              LEFT JOIN dbo.tblJob j WITH (NOLOCK) ON j.JobID = b.JobID
              WHERE b.BulkJobID = @BulkJobID",
            SpParam.Of("@BulkJobID", bulkJobId))
            .ToListAsync();
        var podInfo = podRows.FirstOrDefault();
        if (podInfo == null || podInfo.JobId == null || podInfo.PodTime == null)
        {
            return [];
        }

        try
        {
            return await s3PhotoReader.GetJobDeliveryPhotosAsync(
                podInfo.JobId.Value,
                podInfo.PodTime.Value.Year,
                podInfo.PodTime.Value.Month);
        }
        catch (InvalidOperationException)
        {
            // S3Bucket env var not set on this tenant / this dev box -
            // fail soft with an empty carousel rather than a 500 that
            // pollutes the console every time the JobDetail renders.
            return [];
        }
    }

    private class PodLookupRow
    {
        public int? JobId { get; set; }
        public DateTime? PodTime { get; set; }
    }

    /// <summary>GET /api/runviewer/jobs/pod-media?jobId= - Cheetah R4
    /// (2026-11-28). POD photos, delivery signatures and pickup photos by
    /// tucJob id, for jobs with no tblBulkJob row (CAPS route jobs), so the
    /// bulkJobId carousel above cannot find them. Family rule as DespatchWeb
    /// JobRepository.GetPodMediaLegsAsync: a parent brings its non-void
    /// child legs (live and archived), a child brings only itself. Media is
    /// deduped by S3 key and labelled with the leg's job number.</summary>
    public async Task<List<PodMediaDto>> GetJobPodMediaAsync(int jobId)
    {
        if (jobId <= 0)
        {
            return [];
        }

        await scopeGuard.EnsureTucJobInScopeAsync(jobId);
        await branchGuard.EnsureTucJobInScopeAsync(jobId);

        var rows = await LoadPodLegsAsync(jobId);
        var self = rows.FirstOrDefault(r => r.JobId == jobId);
        if (self == null)
        {
            return [];
        }

        var isChild = self.ParentId != null && self.ParentId != self.JobId;
        var legs = new List<PodLegRow> { self };
        if (!isChild)
        {
            legs.AddRange(rows
                .Where(r => r.JobId != jobId && r.ParentId == jobId && !r.IsVoid)
                .DistinctBy(r => r.JobId)
                .OrderBy(r => r.JobNumber, StringComparer.Ordinal));
        }

        var media = new List<PodMediaDto>();
        var seenKeys = new HashSet<string>(StringComparer.Ordinal);
        try
        {
            foreach (var leg in legs)
            {
                // A leg with no time of its own is looked up in the current
                // month (photos are filed by upload month).
                var today = DateTime.Today;
                var delivery = leg.CompletedTime ?? today;
                var pickup = leg.PickUpTime ?? leg.CompletedTime ?? leg.DispatchedDate ?? today;
                foreach (var obj in await s3PhotoReader.GetLegPodMediaAsync(leg.JobId, delivery, pickup))
                {
                    if (!seenKeys.Add(obj.Key))
                    {
                        continue;
                    }

                    media.Add(new PodMediaDto { JobId = leg.JobId, JobNumber = leg.JobNumber, Kind = obj.Kind, Data = obj.Data });
                }
            }
        }
        catch (InvalidOperationException ex)
        {
            // Env S3Bucket not set on this tenant: empty carousel, as the
            // bulkJobId path does, but say so in the log.
            logger.LogWarning(ex, "POD media for job {JobId} skipped: {Message}", jobId, ex.Message);
            return [];
        }

        return media;
    }

    /// <summary>The requested job and every row whose ParentID is it, from
    /// tucJob and tucJobArchive. Raw SQL because the archive entity here does
    /// not map ParentID / PickUpTime.</summary>
    protected virtual Task<List<PodLegRow>> LoadPodLegsAsync(int jobId) =>
        Context.Database.SqlQueryRaw<PodLegRow>(
            @"SELECT j.ucjbID AS JobId, j.ucjbNumber AS JobNumber, j.ParentID AS ParentId,
                     j.ucjbComplTime AS CompletedTime, j.PickUpTime AS PickUpTime,
                     CASE WHEN YEAR(j.ucjbDispDate) > 1900 THEN j.ucjbDispDate END AS DispatchedDate,
                     j.ucjbVoid AS IsVoid
              FROM dbo.tucJob j WITH (NOLOCK)
              WHERE j.ucjbID = @JobID OR j.ParentID = @JobID
              UNION ALL
              SELECT a.ucjbID, a.ucjbNumber, a.ParentID, a.ucjbComplTime, a.PickUpTime,
                     CASE WHEN YEAR(a.ucjbDispDate) > 1900 THEN a.ucjbDispDate END,
                     a.ucjbVoid
              FROM dbo.tucJobArchive a WITH (NOLOCK)
              WHERE (a.ucjbID = @JobID OR a.ParentID = @JobID)
                AND NOT EXISTS (SELECT 1 FROM dbo.tucJob l WITH (NOLOCK) WHERE l.ucjbID = a.ucjbID)",
            SpParam.Of("@JobID", jobId))
            .ToListAsync();

    public class PodLegRow
    {
        public int JobId { get; set; }
        public string? JobNumber { get; set; }
        public int? ParentId { get; set; }
        public DateTime? CompletedTime { get; set; }
        public DateTime? PickUpTime { get; set; }
        public DateTime? DispatchedDate { get; set; }
        public bool IsVoid { get; set; }
    }

    /// <summary>GET /api/runviewer/jobs/linehaul?depotId&name&runDate&...
    /// - linehaul jobs for a given depot + run name. NP-scoped via
    /// @NpAgentId inside the SP.</summary>
    public async Task<List<BulkJobDto>> GetLinehaulJobsAsync(
        int? depotId, string? name, BulkRunListRequest request)
    {
        var scope = await scopeResolver.ResolveAsync();
        if (scope is { IsAdmin: false, NpAgentId: null })
        {
            return [];
        }

        var effectiveClientId = scope.IsAdmin ? request.ClientId : null;
        var effectiveClientIds = scope.IsAdmin ? request.ClientIds : null;

        // Branch filter (20261221160200): NULL when the switch is off or nothing is selected.
        var branches = branchFilter is null ? BranchFilter.None : await branchFilter.NormaliseAsync(request.BranchIds);
        if (branches.NoRows) return [];

        // Read into the proc's own 54-column shape: straight into BulkJobDto
        // EF threw "The required column 'AgentType' was not present" on every
        // call (the 500 on /jobs/linehaul), because the DTO has 83 properties.
        var linehaul = await Context.Database.SqlQueryRaw<RawLinehaulJobRow>(
            @"EXEC dbo.RVW_stpLinehaulJobs
                @DepotID, @Name, @RunDate, @ClientID,
                @SpeedIds, @ClientIds, @NpAgentId, @Branches",
            SpParam.Of("@DepotID", depotId),
            SpParam.Of("@Name", name),
            SpParam.Of("@RunDate", request.RunDate),
            SpParam.Of("@ClientID", effectiveClientId),
            SpParam.Of("@SpeedIds", request.SpeedIds),
            SpParam.Of("@ClientIds", effectiveClientIds),
            SpParam.Of("@NpAgentId", scope.NpAgentId),
            SpParam.Of("@Branches", branches.Branches))
            .ToListAsync();

        // Branches B2: branch-limited staff see only the jobs whose family is theirs.
        var visible = await branchGuard.FilterJobRowsAsync(linehaul, r => r.JobID ?? 0, r => r.ClientID, _ => null);

        // No IsRouteMaster flag here: the proc lists LH legs only (never LHP)
        // and no LH leg is a route master (0 rows on Medical and Urgent prod,
        // 90 days, 2026-12-01). The linehaul master job comes from
        // /runs/linehaul/{id}/master-jobs instead.
        return [.. visible.Select(MapLinehaulRow)];
    }

    private static BulkJobDto MapLinehaulRow(RawLinehaulJobRow r) => new()
    {
        JobId = r.JobID ?? 0,
        BulkJobId = r.BulkJobID ?? 0,
        JobNumber = r.JobNumber,
        ClientCode = r.ClientCode,
        ClientId = r.ClientID,
        ReadyTime = r.ReadyTime,
        BookDate = r.DeliveryDate,
        BookTime = r.ReadyTime,
        FromAddress = r.FromAddress,
        ToAddress = r.ToAddress,
        FromSuburb = r.FromSuburb,
        ToSuburb = r.ToSuburb,
        FromCity = r.FromCity,
        ToCity = r.ToCity,
        FromPostCode = r.FromPostCode,
        ToPostCode = r.ToPostCode,
        PickUpLatitude = (decimal?)r.fromLat,
        PickUpLongitude = (decimal?)r.fromLng,
        ToLat = (decimal?)r.toLat,
        ToLng = (decimal?)r.toLng,
        ToCompany = r.CompanyName,
        DeliverToContact = r.ContactName,
        Amount = r.Amount,
        Speed = r.Speed,
        SpeedID = r.SpeedID,
        Size = r.Size?.ToString(),
        Qty = r.Items,
        RefA = r.ClientRefa,
        RefB = r.ClientRefb,
        OurRef = r.OurRef,
        Notes = r.Notes,
        TrackingEmail = r.Email,
        ProofOfDeliveryMobile = r.Mobile,
        JobStatus = r.JobStatus,
        RunOrder = r.RunOrder,
        PODName = r.PODName,
        PODTime = r.PODTime,
        CourierId = r.CourierID,
        CourierName = r.CourierName,
        CourierPhone = r.CourierPhone,
        CourierCode = r.CourierCode,
        AgentId = r.AgentID,
        AgentName = r.AgentName,
        IsNpAgent = r.IsNpAgent ?? false,
        Return = r.Return ?? false,
        ClientIntel = r.ClientIntel ?? false,
        TrackingLink = r.TrackingLink,
        TransitScanned = (byte)(r.TransitScanned == true ? 1 : 0),
        ScanHistory = r.ScanHistory
    };

    /// <summary>Exact column shape of RVW_stpLinehaulJobs (54 columns, both
    /// branches). Every value column is nullable so a NULL from either UNION
    /// branch maps instead of throwing. Edit together with the proc.</summary>
    private class RawLinehaulJobRow
    {
        public int? ClientID { get; set; }
        public string? ClientCode { get; set; }
        public string? ClientName { get; set; }
        public string? JobNumber { get; set; }
        public string? Barcode { get; set; }
        public string? DeliveryDate { get; set; }
        public string? ReadyTime { get; set; }
        public string? CompanyName { get; set; }
        public string? ToAddress { get; set; }
        public string? ToSuburb { get; set; }
        public string? Destination { get; set; }
        public int? CourierID { get; set; }
        public string? FromAddress { get; set; }
        public string? FromSuburb { get; set; }
        public string? ContactName { get; set; }
        public decimal? Amount { get; set; }
        public string? Speed { get; set; }
        public int? Size { get; set; }
        public short? Items { get; set; }
        public string? ClientRefa { get; set; }
        public string? ClientRefb { get; set; }
        public string? OurRef { get; set; }
        public int? Ok_To_Leave { get; set; }
        public int? Location { get; set; }
        public string? Notes { get; set; }
        public string? Email { get; set; }
        public string? Mobile { get; set; }
        public double? fromLat { get; set; }
        public double? fromLng { get; set; }
        public double? toLat { get; set; }
        public double? toLng { get; set; }
        public string? JobStatus { get; set; }
        public byte? RunOrder { get; set; }
        public int? JobID { get; set; }
        public string? PODName { get; set; }
        public DateTime? PODTime { get; set; }
        public string? CourierName { get; set; }
        public string? CourierPhone { get; set; }
        public string? CourierCode { get; set; }
        public int? BulkJobID { get; set; }
        public string? FromCity { get; set; }
        public string? ToCity { get; set; }
        public int? FromPostCode { get; set; }
        public int? ToPostCode { get; set; }
        public int? SpeedID { get; set; }
        public bool? Return { get; set; }
        public bool? ClientIntel { get; set; }
        public string? TrackingLink { get; set; }
        public bool? TransitScanned { get; set; }
        public int? AgentID { get; set; }
        public string? AgentName { get; set; }
        public bool? IsNpAgent { get; set; }
        public string? OriginAddress { get; set; }
        public string? ScanHistory { get; set; }
    }

    /// <summary>GET /api/runviewer/jobs/search-data - topbar search
    /// dataset. 90-second SP timeout (blocked for NP per Section 3.1).
    /// Returns flat search rows across the whole date's job pool.</summary>
    public async Task<List<BulkJobDto>> GetJobSearchDataAsync(BulkRunListRequest request)
    {
        var scope = await scopeResolver.ResolveAsync();
        if (!scope.IsAdmin)
        {
            return [];
        }

        // Override the command timeout for this one SP - 90s per legacy.
        var priorTimeout = Context.Database.GetCommandTimeout();
        Context.Database.SetCommandTimeout(90);
        try
        {
            // Own 5-column row type: straight into BulkJobDto EF threw "The
            // required column 'AgentId' was not present" on every call.
            var raw = await Context.Database.SqlQueryRaw<RawJobSearchRow>(
                // Named, not positional. The SP declares exactly
                // (@RunDate, @ClientID, @Regions, @ClientIDs, @SpeedIDs) and has
                // no @Group at all, so the previous 6-argument positional call
                // failed with "too many arguments specified" and also had
                // @ClientID landing in @Regions. Verified against the live SP on
                // both staging tenants 2026-09-29.
                @"EXEC dbo.RVW_stpBulkJobSearchData
                    @RunDate   = @RunDate,
                    @ClientID  = @ClientID,
                    @Regions   = @Regions,
                    @ClientIDs = @ClientIDs,
                    @SpeedIDs  = @SpeedIDs",
                SpParam.Of("@RunDate", request.RunDate),
                SpParam.Of("@ClientID", request.ClientId),
                SpParam.Of("@Regions", request.RegionIds),
                SpParam.Of("@ClientIDs", request.ClientIds),
                SpParam.Of("@SpeedIDs", request.SpeedIds))
                .ToListAsync();

            var searchRows = raw.Select(r => new BulkJobDto
            {
                JobNumber = r.JobNumber,
                RunName = r.RunName,
                BulkRunId = r.RunID,
                CourierId = r.CourierID,
                ToAddress = r.ToAddress
            }).ToList();

            // Branches B2: branch-limited staff search only the jobs whose family is theirs.
            // The proc returns no job or client id, so these lambdas see 0 / null as before.
            return await branchGuard.FilterJobRowsAsync(searchRows, r => r.JobId, r => r.ClientId, _ => null);
        }
        finally
        {
            Context.Database.SetCommandTimeout(priorTimeout);
        }
    }

    /// <summary>Exact column shape of RVW_stpBulkJobSearchData (5 columns).
    /// Edit together with the proc.</summary>
    private class RawJobSearchRow
    {
        public string? JobNumber { get; set; }
        public string? RunName { get; set; }
        public int? RunID { get; set; }
        public int? CourierID { get; set; }
        public string? ToAddress { get; set; }
    }
}
