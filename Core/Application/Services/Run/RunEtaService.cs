using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.Route;
using RoutedOperations.Core.Application.Services.Routing;
using RoutedOperations.Core.Domain;
using Serilog;

namespace RoutedOperations.Core.Application.Services.Run;

/// <summary>
/// Part 3: estimated arrival and window per stop, worked out on the SAVED run
/// order (tblBulkJobRun.PickRunOrder), so the result is the same whether the
/// order came from RouteSavvy, HERE sequence or a manual drag (DESIGN 2.3).
///
/// Steps: load jobs in order -> stop kinds (port of lib/stopKind.ts, hubs
/// from the run's own jobs) -> stop minutes per half (rate WaitTimeIncluded,
/// service pickup / delivery minutes, tenant default, 5) -> HERE Routing v8
/// leg seconds -> StopEtaCalculator -> write
/// tblBulkJob.Est* in one SaveChanges. On any HERE failure the old values stay.
///
/// Estimates are staff only (RB-D3): nothing here feeds tracking pages or
/// customer messages. The push live copies them into
/// dbo.tblJobRoutePlan (UTL_stpJob_InsertFromRunBuilder, 20261221100400).
/// A re-push refreshes that copy only for a live, unassigned, not-void
/// UT/EH-speed job on the same date; any other re-push fails, so for normal
/// jobs it is a push-time snapshot and a later recalc is not carried across. tucJob's booked
/// DeliveryWindowStart/End are never written from here.
/// </summary>
public class RunEtaService(
    IDbContextFactory<DynamicDespatchDbContext> contextFactory,
    HereMapService hereMapService,
    IHttpContextAccessor httpContextAccessor)
    : BaseService(contextFactory)
{
    /// <summary>Recalculate one run. Returns the number of jobs given an estimate, or -1 when skipped.</summary>
    public async Task<int> RecalculateAsync(int runId)
    {
        var run = await Context.TblBulkRuns.AsNoTracking()
            .Where(r => r.Id == runId)
            .Select(r => new { r.Id, r.PlannedStartTime, r.DespatchDateTime, r.IsVoidRun })
            .FirstOrDefaultAsync();
        if (run == null || run.IsVoidRun)
        {
            return -1;
        }

        // Review 2 should-fix 3: two quick edits start two recalcs. Fingerprint
        // the inputs now and again before the save, so an older recalc that
        // finishes last does not overwrite the newer one's estimates.
        var fingerprint = await InputFingerprintAsync(runId);

        var links = await Context.TblBulkJobRuns.AsNoTracking()
            .Where(l => l.RunId == runId && l.BulkJobId != null)
            .OrderBy(l => l.PickRunOrder ?? int.MaxValue)
            .ThenBy(l => l.Id)
            .Select(l => l.BulkJobId!.Value)
            .ToListAsync();
        var orderedIds = links.Distinct().ToList();
        var jobs = await Context.TblBulkJobs
            .Where(j => orderedIds.Contains(j.BulkJobId))
            .ToListAsync();
        if (jobs.Count == 0)
        {
            return 0;
        }

        var byId = jobs.ToDictionary(j => j.BulkJobId);
        var ordered = orderedIds.Where(byId.ContainsKey).Select(id => byId[id]).ToList();

        // Stop minutes per half: rate WaitTimeIncluded, else the service's
        // pickup / delivery minutes, else tenant default, else 5.
        var stopMinutes = await StopMinutesQuery.LoadAsync(Context, orderedIds);
        var settings = await Context.TblSettings.AsNoTracking()
            .Select(s => new { s.DefaultStopMinutes, s.TrackingEtaEarlyMinutesDefault, s.TrackingEtaLateMinutesDefault })
            .FirstOrDefaultAsync();

        // Window width per client + speed (D2).
        var clientIds = ordered.Select(j => j.ClientId).Distinct().ToList();
        var speedWindows = await Context.TblClientAvailableSpeeds.AsNoTracking()
            .Where(s => clientIds.Contains(s.ClientId) && s.Active)
            .Select(s => new { s.ClientId, s.SpeedId, s.TrackingEtaEarlyMinutes, s.TrackingEtaLateMinutes })
            .ToListAsync();

        var etaJobs = new List<EtaJob>(ordered.Count);
        var windows = new Dictionary<int, (int Early, int Late)>();
        foreach (var j in ordered)
        {
            var resolved = StopEtaCalculator.ResolveJobStopMinutes(
                stopMinutes.GetValueOrDefault(j.BulkJobId), settings?.DefaultStopMinutes);
            var sw = speedWindows.FirstOrDefault(s => s.ClientId == j.ClientId && s.SpeedId == j.Speed);
            windows[j.BulkJobId] = (
                StopEtaCalculator.ResolveWindowMinutes(sw?.TrackingEtaEarlyMinutes, settings?.TrackingEtaEarlyMinutesDefault),
                StopEtaCalculator.ResolveWindowMinutes(sw?.TrackingEtaLateMinutes, settings?.TrackingEtaLateMinutesDefault));
            // Same helper as the job detail (JobService), so the two agree.
            etaJobs.Add(new EtaJob(j.BulkJobId, j.StopKind, j.PickUpLatitude, j.PickUpLongitude,
                j.DeliveryLatitude, j.DeliveryLongitude, resolved.PickupMinutes, resolved.DeliveryMinutes));
        }

        var hubs = StopEtaCalculator.FindHubs(etaJobs);
        var stops = StopEtaCalculator.BuildStops(etaJobs, hubs);

        // The run leaves from the hub (depot) when the run has one (same
        // FindHubs as the stop kinds), else the first job's pickup point. When
        // the first stop IS that point the first leg is zero.
        var origin = StopEtaCalculator.ResolveOrigin(etaJobs, hubs, stops);

        var runDate = ordered.Min(j => j.BookDate).Date;
        // A date-only ready time (00:00) is not a time; fall back to the book
        // time for that job. ResolveRunStart also ignores any 00:00 left.
        var start = StopEtaCalculator.ResolveRunStart(runDate, run.PlannedStartTime,
            ordered.Select(j => (DateTime?)(j.PickupReadyDateTime is { } r && r.TimeOfDay != TimeSpan.Zero
                ? r
                : j.BookTime)));

        List<JobEta> etas = [];
        if (stops.Count > 0 && origin.HasValue)
        {
            var waypoints = new List<HereSequenceStop> { ToHere("origin", origin.Value) };
            waypoints.AddRange(stops.Select(s => ToHere($"{s.BulkJobId}{(s.IsPickupHalf ? "p" : "d")}", s.Point)));
            var tz = httpContextAccessor.HttpContext?.User?.Claims.FirstOrDefault(c => c.Type == "TimeZone")?.Value;

            List<int>? legs;
            try
            {
                legs = await hereMapService.RouteLegSecondsAsync(waypoints, StopEtaCalculator.TenantLocalToOffset(start, tz));
            }
            catch (Exception ex)
            {
                Log.Warning(ex, "RunEtaService: HERE leg times failed for run {RunId}; keeping previous estimates", runId);
                return -1;
            }

            if (legs == null || legs.Count != stops.Count)
            {
                Log.Warning("RunEtaService: no usable HERE leg times for run {RunId}; keeping previous estimates", runId);
                return -1;
            }

            etas = StopEtaCalculator.ToJobEtas(StopEtaCalculator.Compute(start, legs, stops), windows);
        }

        var etaById = etas.ToDictionary(e => e.BulkJobId);
        var nowUtc = DateTime.UtcNow;
        foreach (var j in ordered)
        {
            if (etaById.TryGetValue(j.BulkJobId, out var e))
            {
                j.EstArrival = e.EstArrival;
                j.EstDeparture = e.EstDeparture;
                j.EstWindowStart = e.EstWindowStart;
                j.EstWindowEnd = e.EstWindowEnd;
                j.EstCalculatedUtc = nowUtc;
            }
            else
            {
                // No usable coordinate: no estimate rather than a stale one.
                ClearEstimate(j);
            }
        }

        if (await InputFingerprintAsync(runId) != fingerprint)
        {
            Log.Information("RunEtaService: run {RunId} changed during the recalc; skipping the write; estimates may be stale until the next edit", runId);
            return -1;
        }

        await Context.SaveChangesAsync();
        Log.Information("RunEtaService: run {RunId} start {Start:yyyy-MM-dd HH:mm}, {Stops} stops, {Jobs} jobs estimated",
            runId, start, stops.Count, etas.Count);
        return etas.Count;
    }

    /// <summary>Recalculate several runs; a failure on one is logged and does not stop the others.</summary>
    public async Task RecalculateManyAsync(IEnumerable<int?> runIds)
    {
        foreach (var id in runIds.Where(i => i is > 0).Select(i => i!.Value).Distinct())
        {
            try
            {
                await RecalculateAsync(id);
            }
            catch (Exception ex)
            {
                Log.Warning(ex, "RunEtaService: recalc failed for run {RunId}", id);
            }
        }
    }

    /// <summary>
    /// As <see cref="RecalculateForJobsAsync"/>, for a job and its legs.
    /// WS_stpBulkJob_Update copies a new quantity to the legs (ParentID = the
    /// job), and they can sit on other runs. Never throws.
    /// </summary>
    public async Task RecalculateForJobAndLegsAsync(int bulkJobId)
    {
        List<int> ids = [bulkJobId];
        try
        {
            ids.AddRange(await Context.TblBulkJobs.AsNoTracking()
                .Where(j => j.ParentId == bulkJobId)
                .Select(j => j.BulkJobId)
                .ToListAsync());
        }
        catch (Exception ex)
        {
            Log.Warning(ex, "RunEtaService: could not find the legs of job {JobId}", bulkJobId);
        }

        await RecalculateForJobsAsync(ids);
    }

    /// <summary>
    /// Recalc every run the given jobs sit on: Move Date (DESIGN 2.5, the date
    /// is in the estimate), and after a stop-kind, GPS or detail edit (review
    /// item 5, the stop point or its minutes changed). Never throws: a failure
    /// is logged and the caller's save stands.
    ///
    /// Run membership comes from tblBulkJobRun.RunId, the same source
    /// RecalculateAsync reads the run's stops from, so a job is recalculated by
    /// exactly the run that will give it an estimate. (tblBulkJob.BulkRunId is
    /// the run list's grouping key and can lag the link row.)
    /// </summary>
    public async Task RecalculateForJobsAsync(IReadOnlyCollection<int> bulkJobIds)
    {
        if (bulkJobIds.Count == 0)
        {
            return;
        }

        List<int?> runIds;
        try
        {
            runIds = await Context.TblBulkJobRuns.AsNoTracking()
                .Where(l => l.BulkJobId != null && bulkJobIds.Contains(l.BulkJobId.Value) && l.RunId != null)
                .Select(l => l.RunId)
                .Distinct()
                .ToListAsync();
        }
        catch (Exception ex)
        {
            Log.Warning(ex, "RunEtaService: could not find the runs of jobs {JobIds}", bulkJobIds);
            return;
        }

        await RecalculateManyAsync(runIds);
    }

    /// <summary>Null the five Est* columns (job left its run, or has no stop coordinate).</summary>
    public static void ClearEstimate(Domain.Despatch.TblBulkJob j)
    {
        j.EstArrival = null;
        j.EstDeparture = null;
        j.EstWindowStart = null;
        j.EstWindowEnd = null;
        j.EstCalculatedUtc = null;
    }

    /// <summary>
    /// The run's ETA inputs read fresh from the DB (no tracking): ordered job
    /// ids with PickRunOrder, coordinates, StopKind, and the start time inputs
    /// (run PlannedStartTime, BookDate, BookTime, PickupReadyDateTime), plus
    /// Speed and ClientId (stop minutes and window width, review 3 should-fix 3)
    /// and Qty (stop minutes of a per-piece service).
    /// </summary>
    private async Task<string> InputFingerprintAsync(int runId)
    {
        var startTime = await Context.TblBulkRuns.AsNoTracking()
            .Where(r => r.Id == runId)
            .Select(r => r.PlannedStartTime)
            .FirstOrDefaultAsync();
        var links = await Context.TblBulkJobRuns.AsNoTracking()
            .Where(l => l.RunId == runId && l.BulkJobId != null)
            .OrderBy(l => l.PickRunOrder ?? int.MaxValue)
            .ThenBy(l => l.Id)
            .Select(l => new { Id = l.BulkJobId!.Value, l.PickRunOrder })
            .ToListAsync();
        var ids = links.Select(l => l.Id).Distinct().ToList();
        var jobs = await Context.TblBulkJobs.AsNoTracking()
            .Where(j => ids.Contains(j.BulkJobId))
            .OrderBy(j => j.BulkJobId)
            .Select(j => new
            {
                j.BulkJobId, j.PickUpLatitude, j.PickUpLongitude, j.DeliveryLatitude, j.DeliveryLongitude,
                j.StopKind, j.BookDate, j.BookTime, j.PickupReadyDateTime, j.Speed, j.ClientId, j.Qty,
            })
            .ToListAsync();

        var sb = new System.Text.StringBuilder();
        sb.Append(startTime).Append('|');
        foreach (var l in links)
        {
            sb.Append(l.Id).Append(':').Append(l.PickRunOrder).Append(',');
        }

        foreach (var j in jobs)
        {
            sb.Append('|').Append(j.BulkJobId).Append(';').Append(j.PickUpLatitude).Append(';').Append(j.PickUpLongitude)
                .Append(';').Append(j.DeliveryLatitude).Append(';').Append(j.DeliveryLongitude).Append(';').Append(j.StopKind)
                .Append(';').Append(j.BookDate.Ticks).Append(';').Append(j.BookTime.Ticks)
                .Append(';').Append(j.PickupReadyDateTime?.Ticks).Append(';').Append(j.Speed).Append(';').Append(j.ClientId)
                .Append(';').Append(j.Qty);
        }

        return sb.ToString();
    }

    private static HereSequenceStop ToHere(string name, EtaPoint p) => new() { Name = name, Lat = p.Lat, Lng = p.Lng };
}
