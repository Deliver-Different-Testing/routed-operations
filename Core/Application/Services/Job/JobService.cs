using System.Data;
using System.Globalization;
using Dapper;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.Job;
using RoutedOperations.Core.Application.Services.Branches;
using RoutedOperations.Core.Application.Services.Run;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;
using Serilog;

namespace RoutedOperations.Core.Application.Services.Job;

/// <summary>
/// Read-side lift of `UTL_stpJob_tblBulkJobWithFilter` plus per-job edit
/// operations that previously lived on JobRepository. The dispatch flow lives
/// on RunCommitService (still SP-backed) and HD sync on HdJobSyncService.
///
/// Read filters accept comma-delimited strings (matching the legacy contract);
/// null/empty means "no filter". Excludes Done rows and Void rows to mirror the
/// legacy SP's default behaviour.
/// </summary>
// branchFilter is optional so callers built without it (tests, older wiring) behave as the gate being OFF.
public class JobService(
    IDbContextFactory<DynamicDespatchDbContext> contextFactory,
    IBranchScopeGuard branchGuard,
    IBranchFilterNormaliser? branchFilter = null)
    : BaseService(contextFactory)
{
    public async Task<List<BulkJobDto>> GetBulkJobsAsync(
        DateTime? dateTime, string? clientIds, string? regionIds, string? ourRefs, string? speeds,
        string? branchIds = null)
    {
        // Branch filter (card kevin-route-runs-region-filter-2026-12-19): gate OFF or no selection = no narrowing;
        // a branch-limited caller asking only for branches outside their claim gets an empty list.
        var branches = branchFilter is null ? BranchFilter.None : await branchFilter.NormaliseAsync(branchIds);
        if (branches.NoRows) return [];

        // Parents are the pickup leg of a paired pickup/delivery booking;
        // only the delivery children need to appear in the run-build cockpit.
        // Matches the legacy RunBuilder behaviour where parents are auto-
        // assigned to the "9999 ParentJobs" courier and hidden from the
        // operator's selection set.
        //
        // #1018: a correlated NOT EXISTS, answered per candidate row by an
        // index seek on IX_tblBulkJob_ParentID, so the check only touches the
        // day's jobs. This used to pre-fetch every ParentID in the table
        // (123,235 on Urgent prod, Nov 2026) and send the whole set back to
        // SQL Server as a NOT IN list, twice per cockpit save. Same result:
        // a job is hidden when any row in the table, on any day and in any
        // state, names it as its parent.

        // AsNoTracking on the main query - the whole pipeline projects to
        // BulkJobDto, no entity mutation happens downstream in this method.
        var query = Context.TblBulkJobs
            .AsNoTracking()
            .Where(j => !j.Done && !j.Void)
            .Where(j => !Context.TblBulkJobs.Any(child => child.ParentId == j.BulkJobId))
            // Legacy filter: ISNULL(JobRelationshipTypeID, 0) <> 19 - drops
            // linehaul-sibling rows the operator should never see in the cockpit.
            .Where(j => (j.JobRelationshipTypeId ?? 0) != 19)
            // Legacy filter: NOT EXISTS (linehaul job like '%LH%' whose booked
            // schedule has an active tblBulkScheduleLinehaul row with InsertToBulk=0).
            // If the schedule is configured to *not* auto-insert linehaul jobs into
            // the bulk pool, the LH job should stay hidden from the cockpit.
            .Where(j => !(j.JobNumber != null && j.JobNumber.Contains("LH")
                          && Context.TblBulkScheduleLinehauls.Any(lh =>
                                lh.BulkRunScheduleId == j.ScheduleId
                                && (lh.InsertToBulk ?? false) == false)))
            .AsQueryable();

        if (dateTime.HasValue)
        {
            var d = dateTime.Value.Date;
            query = query.Where(j => j.BookDate.Date == d);
        }

        var clientIdSet = ParseIntList(clientIds);
        if (clientIdSet.Count > 0)
        {
            query = query.Where(j => clientIdSet.Contains(j.ClientId));
        }

        if (branches.Branches is not null)
        {
            // Same rule as the RVW procs' @Branches: the job's client is in a selected branch.
            // A client with no branch (NULL) is not in any selection. TODO(RVR-D4)
            var branchSet = BranchFilterNormaliser.Parse(branches.Branches);
            query = query.Where(j => Context.TucClients.Any(c =>
                c.UcclId == j.ClientId && c.BranchId != null && branchSet.Contains(c.BranchId.Value)));
        }

        var regionIdSet = ParseIntList(regionIds);
        if (regionIdSet.Count > 0)
        {
            // Legacy SP's region filter joins tblBulkRegion via lat/lng match
            // OR a fuzzy-normalised FromAddress equality (see UTL_stpJob_
            // tblBulkJobWithFilter). It does NOT trust tblBulkJob.RegionID.
            // We replicate via raw SQL - the string normaliser (space<>tokenise
            // + st->street rewrite + retrim) is nasty in EF LINQ, and the
            // filter runs once per page so a single roundtrip is fine.
            //
            // Push the same date + Done + Void narrowing filters here that
            // the main EF query applies, so we don't scan the whole tblBulkJob
            // (millions of rows on Urgent-Prod) just to feed the outer .Where.
            // Reported 2026-08-27: unfiltered scan timed out at 30s SQL
            // command timeout on Tenant 5, blocking the Route Builder load.
            //
            // regionIdSet ids come from int.TryParse in ParseIntList - safe
            // to interpolate. Date is parameterised.
            var inList = string.Join(",", regionIdSet);
            var parameters = new List<SqlParameter>();
            var dateClause = string.Empty;
            if (dateTime.HasValue)
            {
                var d = dateTime.Value.Date;
                dateClause = " AND j.BookDate >= @dateStart AND j.BookDate < @dateEnd";
                parameters.Add(new SqlParameter("@dateStart", d));
                parameters.Add(new SqlParameter("@dateEnd", d.AddDays(1)));
            }
            var sql = $@"SELECT DISTINCT j.BulkJobID AS Value
                   FROM tblBulkJob j
                   LEFT JOIN tblBulkRegion breg
                     ON ((breg.PickupLatitude = j.PickUpLatitude
                       AND breg.PickupLongitude = j.PickUpLongitude)
                     OR LOWER(RTRIM(breg.FromAddress)) COLLATE DATABASE_DEFAULT
                        = LOWER(LTRIM(RTRIM(REPLACE(
                            REPLACE(
                              REPLACE(N' ' + j.FromAddress + N' ', ' ', '<>'),
                              '>st<', '>street<'),
                            '<>', ' '
                          )))) COLLATE DATABASE_DEFAULT)
                   WHERE ( breg.BulkRegionId IN ({inList})
                           -- Client-origin jobs (schedule-origin spec 4.1).
                           -- Their pickup is a client address, so they match
                           -- no tblBulkRegion row by coordinates or by name
                           -- and the join above drops them from every
                           -- region-filtered view. Admit them on the
                           -- schedule's origin region instead. Delivery jobs
                           -- are already found by Region.
                           --
                           -- Same shape Route Viewer already ships in
                           -- RVW_stpBulkRuns_2:193-206, including its
                           -- not-a-collection-job guard: a client-origin
                           -- schedule has no collection leg, so an LHP row
                           -- under one would be stale data, not something to
                           -- surface here.
                           OR ( UPPER(RTRIM(j.JobNumber)) NOT LIKE '%LHP'
                                AND EXISTS (
                                    SELECT 1
                                    FROM dbo.tblBulkRunSchedule s
                                    JOIN dbo.tblBulkRunScheduleHeader h
                                      ON h.ScheduleId = s.ScheduleId
                                    WHERE s.BulkRunScheduleId = j.ScheduleID
                                      AND h.OriginType = 'client'
                                      AND h.OriginRegionId IN ({inList})))
                           -- Direct-origin jobs (2026-10-08). Sibling of the
                           -- client-origin branch above and dropped by the
                           -- same join: a Direct job's pickup is whatever
                           -- address the booking declared, so it matches no
                           -- tblBulkRegion row. A Direct schedule has no
                           -- OriginRegionId (it is forced NULL), so admission
                           -- is on the job's OWN dispatch region instead.
                           --
                           -- COALESCE, not a bare tblBulkJob.RegionID, on
                           -- purpose: the Route Viewer region-filtering work
                           -- moves admission onto tucJob.DepotId with
                           -- RegionID as the fallback, and writing it that way
                           -- now means this clause does not have to be
                           -- revisited then. DO NOT reduce it to RegionID
                           -- alone. It changes nothing today - the branch only
                           -- evaluates for OriginType = 'direct' and no
                           -- schedule can be Direct until this ships, so it
                           -- matches zero existing rows.
                           --
                           -- Correlated subquery rather than a LEFT JOIN to
                           -- tucJob so the FROM clause the other branches rely
                           -- on is untouched.
                           OR ( EXISTS (
                                    SELECT 1
                                    FROM dbo.tblBulkRunSchedule s
                                    JOIN dbo.tblBulkRunScheduleHeader h
                                      ON h.ScheduleId = s.ScheduleId
                                    WHERE s.BulkRunScheduleId = j.ScheduleID
                                      AND h.OriginType = 'direct')
                                AND COALESCE(
                                      (SELECT tj.DepotId
                                         FROM dbo.tucJob tj
                                        WHERE tj.ucjbID = j.JobID),
                                      j.RegionID) IN ({inList}) ) )
                     AND ISNULL(j.Done, 0) = 0
                     AND ISNULL(j.[Void], 0) = 0
                     {dateClause}";
            var jobIds = await Context.Database.SqlQueryRaw<int>(sql, [.. parameters]).ToListAsync();
            query = query.Where(j => jobIds.Contains(j.BulkJobId));
        }

        var ourRefSet = ParseStringList(ourRefs);
        if (ourRefSet.Count > 0)
        {
            query = query.Where(j => j.OurRef != null && ourRefSet.Contains(j.OurRef));
        }

        var speedSet = ParseIntList(speeds);
        if (speedSet.Count > 0)
        {
            query = query.Where(j => speedSet.Contains(j.Speed));
        }

        // ISO day-of-week (Mon=1..Sun=7) for the target run date - matches the
        // legacy SP's SET DATEFIRST 1 + DATEPART(weekday) behaviour, so the
        // window sibling lookup lands on the same row regardless of session.
        int? targetDow = dateTime.HasValue
            ? DayOfWeekIso(dateTime.Value.DayOfWeek)
            : null;

        var joined =
            from j in query
            join t in Context.TucJobTypes on j.Speed equals t.UcjtId into speedJoin
            from t in speedJoin.DefaultIfEmpty()
            join c in Context.TucCouriers on j.CourierId equals c.UccrId into courierJoin
            from c in courierJoin.DefaultIfEmpty()
            // tucClient join. Legacy SP uses INNER JOIN - jobs with orphan
            // ClientId (deleted client, tenant reseed) are silently dropped
            // from the cockpit's Jobs list. We match that behaviour here.
            join cli in Context.TucClients on j.ClientId equals cli.UcclId
            // Postcode -> RunName / MergeTo / Sequence lookup. Legacy SP:
            // LEFT JOIN TblBulkPostCodeRunName rn ON rn.PostCode = ToPostCode.
            // Nullable + defensive: `rn.PostCode` in DB is nvarchar so we compare
            // against `ToPostCode.ToString()` to stay type-safe in LINQ.
            join rn in Context.TblBulkPostCodeRunNames
                on (j.ToPostCode != null ? j.ToPostCode.Value.ToString() : null) equals rn.PostCode
                into postcodeRunJoin
            from rn in postcodeRunJoin.DefaultIfEmpty()
            // BulkJobRun link (holds PickRunOrder + gives BulkJobRunId). Legacy
            // SP: LEFT JOIN tblBulkJobRun r ON r.BulkJobID = tblBulkJob.BulkJobID.
            // Unique per BulkJobID (filtered index), so no fan-out.
            join r in Context.TblBulkJobRuns on j.BulkJobId equals r.BulkJobId
                into bjrJoin
            from r in bjrJoin.DefaultIfEmpty()
            // Booked-against schedule (may be for a different weekday than the target).
            join s in Context.TblBulkRunSchedules on j.ScheduleId equals s.BulkRunScheduleId into schedJoin
            from s in schedJoin.DefaultIfEmpty()
            // Target-day sibling: same Name + Client + Speed + Region, matching
            // the build date's weekday. Legacy SP uses OUTER APPLY TOP(1) with
            // a two-key ORDER BY: prefer sibling windows that contain BookTime,
            // else fall back to smallest BulkRunScheduleId. That deterministic
            // tiebreak matters when multiple sibling rows exist for the same
            // composite key - EF's join could otherwise return a non-window
            // row and jitter the Delivery Window on the UI.
            //
            // We approximate the SP contract with two LEFT JOINs + a client-side
            // pick: candidate sibling rows are the same composite key + weekday
            // + AutoBook=0. If any candidate window contains the job's BookTime
            // we pick that; otherwise the smallest BulkRunScheduleId wins. See
            // materialisation loop below.
            // Coalesce nullable keys to sentinel values so EF's join matches
            // NULL-to-NULL (legacy SQL SP uses ISNULL(..., -1) / ISNULL(..., '')
            // on both sides). Without this, any schedule with NULL Client/Speed/
            // Region silently fails to find its sibling window on the target day.
            join sw in Context.TblBulkRunSchedules
                .Where(x => (x.AutoBook ?? false) == false)
                on new
                {
                    Name = s != null ? s.Name ?? string.Empty : string.Empty,
                    ClientId = s != null && s.ClientId.HasValue ? s.ClientId.Value : -1,
                    SpeedId = s != null && s.SpeedId.HasValue ? s.SpeedId.Value : -1,
                    Region = s != null && s.Region.HasValue ? s.Region.Value : -1,
                    DayOfWeek = targetDow ?? -1
                }
                equals new
                {
                    Name = sw.Name ?? string.Empty,
                    ClientId = sw.ClientId ?? -1,
                    SpeedId = sw.SpeedId ?? -1,
                    Region = sw.Region ?? -1,
                    // Not `?? -1`: with a short? column that would type the key short, not the int on the other side.
                    DayOfWeek = sw.DayOfWeek.HasValue ? sw.DayOfWeek.Value : -1
                } into siblingJoin
            from sw in siblingJoin.DefaultIfEmpty()
            where s == null || s.AutoBook != true
            select new
            {
                // TimeSpan? survives EF projection since the entity is TimeSpan?.
                // We convert to DateTime? in-memory below to sidestep the
                // cross-tenant TIME vs DATETIME cast problem the SP handles server-side.
                WindowStart = sw != null ? sw.StartTime : null,
                WindowEnd = sw != null ? sw.EndTime : null,
                // Part 3 estimate, formatted to naive strings after materialisation.
                j.EstArrival,
                j.EstWindowStart,
                j.EstWindowEnd,
                j.EstCalculatedUtc,
                Dto = new BulkJobDto
                {
                BulkJobId = j.BulkJobId,
                JobNumber = j.JobNumber,
                BookDate = j.BookDate,
                BookTime = j.BookTime,
                JobStatus = j.JobStatus,
                ClientId = j.ClientId,
                ClientCode = j.ClientCode,
                Amount = j.Amount,
                Speed = j.Speed,
                SpeedName = t.UcjtName,
                FromCompany = j.FromCompany,
                FromAddress = j.FromAddress,
                FromSuburb = j.FromSuburb,
                FromPostCode = j.FromPostCode,
                ToCompany = j.ToCompany,
                ToAddress = j.ToAddress,
                ToSuburb = j.ToSuburb,
                ToPostCode = j.ToPostCode,
                Size = j.Size,
                Qty = j.Qty,
                Weight = j.Weight,
                CourierId = j.CourierId,
                CourierName = c != null ? c.Code + " " + c.UccrName : null,
                ClientRefa = j.ClientRefa,
                ClientRefb = j.ClientRefb,
                OurRef = j.OurRef,
                // Phase 3 perf: Notes dropped from the list projection - can
                // be several hundred chars per row on tenants with heavy note
                // usage. Fetched on-demand via GET /api/jobs/{id}/detail.
                Notes = null,
                PickUpLatitude = j.PickUpLatitude,
                PickUpLongitude = j.PickUpLongitude,
                DeliveryLatitude = j.DeliveryLatitude,
                DeliveryLongitude = j.DeliveryLongitude,
                PrebookJob = j.PrebookJob,
                OnHold = j.OnHold,
                Void = j.Void,
                Done = j.Done,
                BulkRunId = j.BulkRunId,
                RunName = j.RunName,
                // Legacy SP: r.PickRunOrder AS BuilderIndex. We prefer the join-
                // table row (more authoritative under concurrent writes) and
                // fall back to the tblBulkJob.RunOrder denorm when the row is
                // missing (defensive - happens after a delete that didn't cascade).
                RunOrder = r != null ? r.PickRunOrder : j.RunOrder,
                MultiboxParentId = j.MultiboxParentId,
                ParentId = j.ParentId,
                RegionId = j.RegionId,
                Barcode = j.Barcode,
                // Legacy SP alias: DeliverToPrivateBusiness AS 'Ok_To_Leave'.
                OkToLeave = j.DeliverToPrivateBusiness,
                Contact = j.Contact,
                DeliverToContact = j.DeliverToContact,
                DeliverToPhone = j.DeliverToPhone,
                // Phase 3 perf: heavy display-only fields (TrackingEmail,
                // TrackingMobile, ProofOfDeliveryEmail, ProofOfDeliveryMobile)
                // dropped from the list projection - fetched on-demand via
                // GET /api/jobs/{id}/detail when the operator opens the
                // JobDetail modal. Explicitly null-projected here so consumers
                // that spread the DTO still get the keys, just empty values.
                TrackingEmail = null,
                TrackingMobile = null,
                ProofOfDeliveryEmail = null,
                ProofOfDeliveryMobile = null,
                ScheduleId = s != null ? s.BulkRunScheduleId : null,
                ScheduleName = s != null ? s.Name : null,
                // ScheduleWindowStart/End are filled in-memory below from the
                // TimeSpan? carried in the outer anonymous type.
                // Cubic total: sum over tblBulkJobItems using per-item Cubic when
                // present, otherwise fall back to Length x Height x Depth / 1e6.
                JobCubicM3 = Context.TblBulkJobItems
                    .Where(bji => bji.JobId == j.BulkJobId)
                    .Select(bji =>
                        ((bji.Cubic ?? 0m) != 0m
                            ? bji.Cubic!.Value
                            // Length/Height/Depth are FLOAT (double) - convert
                            // once at the leaf so the outer arithmetic stays in
                            // decimal and the reader stays happy.
                            : ((bji.Length ?? 0d) > 0d && (bji.Height ?? 0d) > 0d && (bji.Depth ?? 0d) > 0d
                                ? (decimal)((bji.Length!.Value * bji.Height!.Value * bji.Depth!.Value) / 1000000d)
                                : 0m))
                        * (bji.Items ?? 0))
                    .Sum(),
                // Legacy SP: ISNULL(client.MaxJobsPerRun, 20). Client join is
                // INNER now, so cli is always non-null; only MaxJobsPerRun can be.
                MaxJobsPerRun = cli.MaxJobsPerRun.HasValue ? cli.MaxJobsPerRun.Value : (int?)20,
                // Pickup-cutoff hint from the target-day schedule sibling (sw).
                // Falls back to null when no schedule row applies - the
                // client-side build config only enforces the cap when both a
                // value is present AND the operator ticks the option.
                ApplyPickupCutoff = sw != null ? sw.ApplyPickupCutoff : null,
                PickupCutoffHours = sw != null ? sw.PickupCutoff : null,
                // Postcode-run-name projections. Legacy SP:
                //   ISNULL(rn.RunName, ToPostCode) AS PrefixRunName
                //   rn.PostCodeMergeTo
                //   ISNULL(rn.RunSequence, 0) AS RunSequence
                PrefixRunName = rn != null && rn.RunName != null
                    ? rn.RunName
                    : (j.ToPostCode != null ? j.ToPostCode.Value.ToString() : null),
                PostCodeMergeTo = rn != null ? rn.PostCodeMergeTo : null,
                RunSequence = rn != null && rn.RunSequence.HasValue ? rn.RunSequence.Value : 0,
                BulkJobRunId = r != null ? r.Id : 0,
                StopKind = j.StopKind,
                DockedManualAt = j.DockedManualAt,
                CustomerConfirmedDate = j.CustomerConfirmedDate
                }
            };

        var materialised = await joined.ToListAsync();

        // Branches B2: branch-limited staff build runs from the jobs whose family is theirs only.
        materialised = await branchGuard.FilterBulkJobRowsAsync(materialised, m => m.Dto.BulkJobId);

        // Stamp the origin region on client-origin jobs (schedule-origin spec
        // 4.2). Done AFTER materialisation on purpose: tblBulkJob is millions
        // of rows on urgent-prod and this query is the cockpit's hot path, so
        // a header join for a column that is null on every row today would be
        // paid by every request forever. The client-origin set is tiny by
        // design (ops flags a handful of warehouse schedules), so one small
        // lookup plus an in-memory pass is the cheaper shape.
        //
        // 'direct' is deliberately absent from this filter (2026-10-08). A
        // Direct schedule's OriginRegionId is forced NULL on write, so there
        // is nothing to stamp: its dispatch region is the job's own
        // tucJob.DepotId / tblBulkJob.RegionID, which is what the region
        // admission clause above reads.
        var clientOriginRegions = await (
            from row in Context.TblBulkRunSchedules.AsNoTracking()
            join h in Context.BulkRunScheduleHeaders.AsNoTracking()
                on row.ScheduleId equals h.ScheduleId
            where h.OriginType == "client" && h.OriginRegionId != null && h.RetiredUtc == null
            select new { row.BulkRunScheduleId, OriginRegionId = h.OriginRegionId!.Value })
            .ToDictionaryAsync(x => x.BulkRunScheduleId, x => x.OriginRegionId);
        if (clientOriginRegions.Count > 0)
        {
            foreach (var m in materialised)
            {
                if (m.Dto.ScheduleId is { } sid
                    && clientOriginRegions.TryGetValue(sid, out var originRegionId))
                {
                    m.Dto.OriginRegionId = originRegionId;
                }
            }
        }
        await ApplyDockCountsAsync(materialised.Select(m => m.Dto).ToList(), dateTime);
        foreach (var m in materialised)
        {
            m.Dto.EstArrival = RunService.NaiveLocal(m.EstArrival);
            m.Dto.EstWindowStart = RunService.NaiveLocal(m.EstWindowStart);
            m.Dto.EstWindowEnd = RunService.NaiveLocal(m.EstWindowEnd);
            m.Dto.EstCalculatedUtc = m.EstCalculatedUtc?.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture);
        }

        var baseDate = new DateTime(1900, 1, 1);
        return
        [
            .. materialised
                // Legacy SP: ORDER BY BookTime, PrefixRunName, BuilderIndex.
                // Sort in-memory after projection so the client renders in the
                // same order operators are used to. NULL RunOrder placed FIRST
                // (int.MinValue) to match SQL Server's default ASC NULLS FIRST -
                // legacy operators expect unassigned rows above ordered ones.
                .OrderBy(x => x.Dto.BookTime)
                .ThenBy(x => x.Dto.PrefixRunName)
                .ThenBy(x => x.Dto.RunOrder ?? int.MinValue)
                .Select(x =>
                {
                    if (x.WindowStart.HasValue)
                    {
                        x.Dto.ScheduleWindowStart = baseDate.Add(x.WindowStart.Value);
                    }

                    if (x.WindowEnd.HasValue)
                    {
                        x.Dto.ScheduleWindowEnd = baseDate.Add(x.WindowEnd.Value);
                    }

                    return x.Dto;
                })
        ];
    }

    private sealed class DockCountRow
    {
        public int BulkJobID { get; set; }
        public int PiecesTotal { get; set; }
        public int PiecesDocked { get; set; }
    }

    /// <summary>
    /// Part 5: fill PiecesTotal / PiecesDocked from RO_stpBulkJobDockState
    /// (in-depot scans of item barcodes, DBMigrationV2 20261221100100).
    /// Skipped on every provider other than SQL Server (EF InMemory and
    /// SQLite in tests). Jobs with no item rows keep 0 / 0; the manual mark
    /// is then the only source.
    /// </summary>
    private async Task ApplyDockCountsAsync(List<BulkJobDto> dtos, DateTime? viewDate)
    {
        // ProviderName rather than IsRelational(): SQLite is relational too
        // but cannot run a stored procedure (same pattern as RunService).
        if (dtos.Count == 0 || !IsSqlServer())
        {
            return;
        }

        var ids = string.Join(",", dtos.Select(d => d.BulkJobId).Distinct());
        var rows = await Context.Database.GetDbConnection().QueryAsync<DockCountRow>(
            "dbo.RO_stpBulkJobDockState",
            new { BulkJobIDs = ids, ViewDate = (viewDate ?? DateTime.Today).Date },
            commandType: CommandType.StoredProcedure);
        var byId = rows.ToDictionary(r => r.BulkJobID);
        foreach (var dto in dtos)
        {
            if (byId.TryGetValue(dto.BulkJobId, out var r))
            {
                dto.PiecesTotal = r.PiecesTotal;
                dto.PiecesDocked = r.PiecesDocked;
            }
        }
    }

    private bool IsSqlServer() =>
        Context.Database.ProviderName?.Contains("SqlServer", StringComparison.OrdinalIgnoreCase) == true;

    /// <summary>
    /// Part 5: set or clear the manual "on dock" mark (tblBulkJob.DockedManualAt/By).
    /// Returns false when the job is missing or outside the caller's branches.
    /// </summary>
    public async Task<bool> SetDockedAsync(int jobId, bool docked, string by, DateTime tenantNow)
    {
        var job = await FindVisibleBulkJobAsync(jobId);
        if (job == null)
        {
            return false;
        }

        job.DockedManualAt = docked ? tenantNow : null;
        job.DockedManualBy = docked ? by : null;
        await Context.SaveChangesAsync();
        return true;
    }

    /// <summary>
    /// Part 5: set or clear the date agreed with the customer
    /// (tblBulkJob.CustomerConfirmedDate/At/By).
    /// Copied to dbo.tblJobRoutePlan (keyed by the live JobID) by
    /// UTL_stpJob_InsertFromRunBuilder when the run is pushed live
    /// (20261221100400), at push. A re-push refreshes it only for a live,
    /// unassigned, not-void UT/EH-speed job on the same date; any other
    /// re-push fails in the legacy insert, so for normal jobs it is a
    /// push-time snapshot and a later change never reaches the live copy.
    /// </summary>
    public async Task<bool> SetCustomerConfirmedAsync(int jobId, DateTime? date, string by, DateTime tenantNow)
    {
        var job = await FindVisibleBulkJobAsync(jobId);
        if (job == null)
        {
            return false;
        }

        job.CustomerConfirmedDate = date?.Date;
        job.CustomerConfirmedAt = date.HasValue ? tenantNow : null;
        job.CustomerConfirmedBy = date.HasValue ? by : null;
        await Context.SaveChangesAsync();
        return true;
    }

    private async Task<TblBulkJob?> FindVisibleBulkJobAsync(int jobId)
    {
        if (branchGuard.IsRestricted && !(await branchGuard.VisibleBulkJobIdsAsync([jobId])).Contains(jobId))
        {
            return null;   // Branches B2
        }

        return await Context.TblBulkJobs.FindAsync(jobId);
    }

    /// <summary>
    /// Converts .NET DayOfWeek (Sunday=0..Saturday=6) to ISO 8601 weekday
    /// (Monday=1..Sunday=7) to match the legacy SET DATEFIRST 1 pattern.
    /// </summary>
    private static int DayOfWeekIso(DayOfWeek d) =>
        d == DayOfWeek.Sunday ? 7 : (int)d;

    /// <summary>
    /// Phase 3 perf: lazy-loads the 5 "heavy" display-only fields that were
    /// pulled out of the /api/jobs list projection. Called only when the
    /// operator opens the JobDetail modal - not on every cockpit filter
    /// toggle. Returns null if the job is not visible to this tenant.
    /// </summary>
    public async Task<JobDetailExtrasDto?> GetJobDetailExtrasAsync(int jobId)
    {
        if (branchGuard.IsRestricted && !(await branchGuard.VisibleBulkJobIdsAsync([jobId])).Contains(jobId))
        {
            return null;   // Branches B2
        }

        var extras = await Context.TblBulkJobs
            .AsNoTracking()
            .Where(j => j.BulkJobId == jobId)
            .Select(j => new JobDetailExtrasDto
            {
                BulkJobId = j.BulkJobId,
                Notes = j.Notes,
                TrackingEmail = j.TrackingEmail,
                TrackingMobile = j.TrackingMobile,
                ProofOfDeliveryEmail = j.ProofOfDeliveryEmail,
                ProofOfDeliveryMobile = j.ProofOfDeliveryMobile
            })
            .FirstOrDefaultAsync();
        if (extras == null)
        {
            return null;
        }

        // Part 3 / spec R1 and R3: stop minutes for this one job (single-job
        // RO_stpBulkJobStopMinutes call), per half: the rate's WaitTimeIncluded,
        // else the service's pickup / delivery minutes, else
        // tblSetting.DefaultStopMinutes, else 5. RunEtaService resolves the
        // estimate through the same helper; the /api/jobs list no longer does (M19).
        var stopMinutes = await StopMinutesQuery.LoadAsync(Context, [jobId]);
        var resolved = StopEtaCalculator.ResolveJobStopMinutes(
            stopMinutes.GetValueOrDefault(jobId),
            await StopMinutesQuery.TenantDefaultAsync(Context));
        extras.PickupStopMinutes = resolved.PickupMinutes;
        extras.PickupStopMinutesSource = resolved.PickupSource;
        extras.DeliveryStopMinutes = resolved.DeliveryMinutes;
        extras.DeliveryStopMinutesSource = resolved.DeliverySource;
        extras.DeliveryStopPieces = resolved.DeliveryPieces;
        return extras;
    }

    public async Task<List<object>> GetClientFiltersAsync()
    {
        var settings = await Context.TblBulkJobs
            .Where(j => !j.Done)
            .Select(j => new { j.ClientId, j.ClientCode })
            .Distinct()
            .ToListAsync();

        // Branches B2: only clients the caller may see.
        settings = await branchGuard.FilterClientRowsAsync(settings, s => s.ClientId);

        return
        [
            .. settings
                .Select(s => (object)new { id = s.ClientId, label = s.ClientCode })
        ];
    }

    public async Task<List<string>> GetOurRefsAsync(DateTime date)
    {
        var d = date.Date;
        var refs = Context.TblBulkJobs
            .Where(j => !j.Done && !j.Void && j.BookDate.Date == d && j.OurRef != null);

        // Branches B2: branch-limited staff see only the refs of jobs that are theirs.
        if (branchGuard.IsRestricted)
        {
            var rows = await refs.Select(j => new { j.BulkJobId, j.OurRef }).ToListAsync();
            var visible = await branchGuard.VisibleBulkJobIdsAsync([.. rows.Select(r => r.BulkJobId)]);
            return [.. rows.Where(r => visible.Contains(r.BulkJobId)).Select(r => r.OurRef!).Distinct().Order()];
        }

        return await refs
            .OrderBy(j => j.OurRef)
            .Select(j => j.OurRef!)
            .Distinct()
            .ToListAsync();
    }

    public async Task<List<int>> GetMultiboxChildrenAsync(int parentBulkJobId)
    {
        if (branchGuard.IsRestricted && !(await branchGuard.VisibleBulkJobIdsAsync([parentBulkJobId])).Contains(parentBulkJobId))
        {
            return [];   // Branches B2
        }

        return await Context.TblBulkJobs
            .Where(j => j.MultiboxParentId == parentBulkJobId || j.ParentId == parentBulkJobId)
            .Select(j => j.BulkJobId)
            .ToListAsync();
    }

    public async Task<bool> UpdateJobDetailAsync(int jobId, string field, string value)
    {
        // Branches B2: a job outside the caller's branches reads as not found.
        if (branchGuard.IsRestricted && !(await branchGuard.VisibleBulkJobIdsAsync([jobId])).Contains(jobId))
        {
            return false;
        }

        var job = await Context.TblBulkJobs.FindAsync(jobId);
        if (job == null)
        {
            return false;
        }

        try
        {
            switch (field)
            {
                case "Amount":
                case "Weight":
                    Context.Entry(job).Property(field).CurrentValue = Convert.ToDecimal(value, CultureInfo.InvariantCulture);
                    break;
                case "Qty":
                    Context.Entry(job).Property(field).CurrentValue = Convert.ToInt16(value, CultureInfo.InvariantCulture);
                    break;
                case "Speed":
                    Context.Entry(job).Property(field).CurrentValue = Convert.ToInt32(value, CultureInfo.InvariantCulture);
                    break;
                case "OkToLeave":
                    // Frontend sends "true"/"false" (string) for the "Sig not req"
                    // checkbox. Persist onto DeliverToPrivateBusiness (the actual
                    // column alias per legacy SP). Null cleared when value is empty.
                    Context.Entry(job).Property(nameof(TblBulkJob.DeliverToPrivateBusiness)).CurrentValue =
                        string.IsNullOrWhiteSpace(value) ? (bool?)null
                        : bool.TryParse(value, out var b) ? b
                        : value.Trim() == "1";
                    break;
                case "BookDate":
                    if (DateTime.TryParseExact(value, "dd/MM/yyyy", CultureInfo.InvariantCulture,
                            DateTimeStyles.None, out var bookDate))
                    {
                        Context.Entry(job).Property(field).CurrentValue = bookDate;
                    }
                    else
                    {
                        Context.Entry(job).Property(field).CurrentValue =
                            DateTime.Parse(value, CultureInfo.InvariantCulture);
                    }

                    break;
                case "BookTime":
                    var timeFormats = new[] { "HH:mm:ss", "HH:mm", "h:mm tt", "h:mm:ss tt" };
                    if (DateTime.TryParseExact(value, timeFormats, CultureInfo.InvariantCulture,
                            DateTimeStyles.None, out var bookTime))
                    {
                        Context.Entry(job).Property(field).CurrentValue = bookTime;
                    }
                    else
                    {
                        Context.Entry(job).Property(field).CurrentValue =
                            DateTime.Parse(value, CultureInfo.InvariantCulture);
                    }

                    break;
                default:
                    Context.Entry(job).Property(field).CurrentValue = value;
                    break;
            }

            Context.Entry(job).State = EntityState.Modified;
            await Context.SaveChangesAsync();
            return true;
        }
        catch (Exception ex)
        {
            Log.Error(ex, "UpdateJobDetailAsync failed for JobId {JobId} Field {Field}", jobId, field);
            throw;
        }
    }

    public async Task<bool> UpdateGpsAsync(UpdateGpsRequest request)
    {
        if (branchGuard.IsRestricted && !(await branchGuard.VisibleBulkJobIdsAsync([request.JobId])).Contains(request.JobId))
        {
            return false;   // Branches B2
        }

        var job = await Context.TblBulkJobs.FindAsync(request.JobId);
        if (job == null)
        {
            return false;
        }

        var postCode = ParsePostCode(request.PostCode);

        if (request.Address == "ToAddress")
        {
            job.DeliveryLatitude = request.Lat;
            job.DeliveryLongitude = request.Lng;
            job.ToPostCode = postCode;
        }
        else
        {
            job.PickUpLatitude = request.Lat;
            job.PickUpLongitude = request.Lng;
            job.FromPostCode = postCode;
        }

        Context.Entry(job).State = EntityState.Modified;
        await Context.SaveChangesAsync();
        return true;
    }

    /// <summary>
    /// Part 4: set or clear tblBulkJob.StopKind (Route Builder right-click
    /// "Treat as pickup / delivery / both / auto"). Null clears it so the
    /// client falls back to the coordinate rule. Returns false when the job is
    /// missing or outside the caller's branches. Callers validate the range.
    /// </summary>
    public async Task<bool> UpdateStopKindAsync(int jobId, byte? stopKind)
    {
        if (branchGuard.IsRestricted && !(await branchGuard.VisibleBulkJobIdsAsync([jobId])).Contains(jobId))
        {
            return false;   // Branches B2
        }

        var job = await Context.TblBulkJobs.FindAsync(jobId);
        if (job == null)
        {
            return false;
        }

        job.StopKind = stopKind;
        await Context.SaveChangesAsync();
        return true;
    }

    /// <summary>
    /// TblBulkJob.To/FromPostCode is `int?` in the schema, but US tenants send
    /// postcodes as ZIP+4 strings ("02138-4137") from the geocoder. Strip
    /// anything after the first hyphen, keep only digits, then int.Parse.
    /// Leading zeros drop (int 2138 for "02138") - operators reading it back
    /// display it as-is; the ZIP+4 suffix isn't stored anywhere in the schema.
    /// Falls back to 0 when the input has no digits, matching legacy behaviour.
    /// </summary>
    private static int ParsePostCode(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
        {
            return 0;
        }

        var head = raw.Split('-', 2)[0];
        var digitsOnly = new string(head.Where(char.IsDigit).ToArray());
        return int.TryParse(digitsOnly, NumberStyles.Integer, CultureInfo.InvariantCulture, out var n) ? n : 0;
    }

    public async Task<BulkUpdateRouteDateResult> BulkUpdateRouteDateAsync(BulkUpdateRouteDateRequest request)
    {
        var results = new List<object>();
        var successCount = 0;
        var failureCount = 0;

        await using var transaction = await Context.Database.BeginTransactionAsync();
        try
        {
            var jobsToUpdate = await Context.TblBulkJobs
                .Where(job => request.JobIds.Contains(job.BulkJobId))
                .ToListAsync();

            // Branches B2: jobs outside the caller's branches read as not found.
            if (branchGuard.IsRestricted)
            {
                var visible = await branchGuard.VisibleBulkJobIdsAsync([.. request.JobIds]);
                jobsToUpdate = [.. jobsToUpdate.Where(j => visible.Contains(j.BulkJobId))];
            }

            var foundIds = jobsToUpdate.Select(j => j.BulkJobId).ToHashSet();
            foreach (var notFoundId in request.JobIds.Where(id => !foundIds.Contains(id)))
            {
                results.Add(new { Result = "Failed", Message = $"Job with ID {notFoundId} not found" });
                failureCount++;
            }

            foreach (var job in jobsToUpdate)
            {
                job.BookDate = request.NewDate;
                Context.Entry(job).State = EntityState.Modified;
                results.Add(new { Result = "Success", Message = $"Job {job.BulkJobId} updated" });
                successCount++;
            }

            if (successCount > 0)
            {
                await Context.SaveChangesAsync();
                await transaction.CommitAsync();
            }
            else
            {
                await transaction.RollbackAsync();
            }

            Log.Information("Bulk route date update for run '{RunName}': {Success} ok, {Failed} failed",
                request.RunName, successCount, failureCount);

            return new BulkUpdateRouteDateResult(
                successCount,
                failureCount,
                results,
                $"Updated {successCount} jobs successfully, {failureCount} failed",
                request.RunName,
                request.NewDate.ToString("dd/MM/yyyy", CultureInfo.InvariantCulture));
        }
        catch (Exception e)
        {
            await transaction.RollbackAsync();
            Log.Error(e, "Bulk route date update failed for run '{RunName}'", request.RunName);
            return new BulkUpdateRouteDateResult(
                0,
                request.JobIds.Count,
                [],
                "Bulk update failed: " + (e.InnerException?.Message ?? e.Message),
                request.RunName,
                request.NewDate.ToString("dd/MM/yyyy", CultureInfo.InvariantCulture));
        }
    }

    private static List<int> ParseIntList(string? csv)
    {
        if (string.IsNullOrWhiteSpace(csv))
        {
            return [];
        }

        return
        [
            .. csv.Split(',', StringSplitOptions.RemoveEmptyEntries)
                .Select(s => s.Trim())
                .Where(s => int.TryParse(s, out _))
                .Select(int.Parse)
        ];
    }

    private static List<string> ParseStringList(string? csv)
    {
        if (string.IsNullOrWhiteSpace(csv))
        {
            return [];
        }

        return
        [
            .. csv.Split(',', StringSplitOptions.RemoveEmptyEntries)
                .Select(s => s.Trim())
                .Where(s => !string.IsNullOrEmpty(s))
        ];
    }
}
