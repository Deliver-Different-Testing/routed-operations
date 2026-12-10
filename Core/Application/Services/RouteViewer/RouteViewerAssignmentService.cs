// Unified Courier / Agent / NetworkPartner job-assignment service.
// Ports the legacy JobAgentAssignmentService verbatim so the frontend
// dialog contract (assignRouteDialogService) works end-to-end.
//
// Assign paths:
//   Courier -> uspRestoreJob when the job is on another courier (Cheetah R1),
//              then DES_stpJob_AutoDespatchSelectedJobs + DES_stpJob_AutoDespatchChildJobs.
//   Agent   -> dbo.UTL_stpJob_AssignAgent per job (AgentId, courier cleared,
//              status=105, tenant-time dispatch stamps), then the 'Hand' marker (M8).
//   NP      -> same with @IsNetworkPartner = 1 (AgentId + NpAgentId).
//
// Unassign paths:
//   Courier -> uspRestoreJob per-job.
//   Agent   -> EF SetProperty (clear AgentId + status=0 + null dispatch dates).
//   NP      -> same as Agent + clear NpAgentId.
//
// Take(200) per bucket on the initial /assignable-targets read.
// LIKE-based typeahead search on /assignable-targets/couriers +
// /assignable-targets/agents. NP-scoped sessions get couriers only on
// the initial bucket read; agent searches short-circuit to empty.
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.RouteViewer;
using RoutedOperations.Core.Application.Services.Np;
using RoutedOperations.Core.Application.Services.Branches;
using RoutedOperations.Core.Application.Services.Courier;
using RoutedOperations.Core.Domain;

namespace RoutedOperations.Core.Application.Services.RouteViewer;

public class RouteViewerAssignmentService(
    IDbContextFactory<DynamicDespatchDbContext> contextFactory,
    INpScopeResolver scopeResolver,
    INpScopeGuard scopeGuard,
    IBranchScopeGuard branchGuard,
    ILogger<RouteViewerAssignmentService> logger) : BaseService(contextFactory)
{
    private const int StatusUnassigned = 0;

    /// <summary>GET /api/runviewer/jobs/{jobId}/assignable-targets -
    /// initial 3-bucket picker load (Take 200 per bucket).</summary>
    public async Task<AssignableTargetsResponse> GetAssignableTargetsAsync(int jobId)
    {
        await scopeGuard.EnsureTucJobInScopeAsync(jobId);
        var scope = await scopeResolver.ResolveAsync();

        // NP-scoped: couriers-only bucket, agents + NPs empty.
        // Branches B2: branch-limited staff pick only couriers in their branches, applied in SQL before Take so the 200-row page is right.
        var couriers = await (await branchGuard.WhereCourierVisibleAsync(Context.TucCouriers
            .Where(c => c.Active)
            .Where(c => scope.IsAdmin || c.NpAgentId == scope.NpAgentId)
            .ExcludeClientDrivers(Context)))
            .OrderBy(c => c.UccrName)
            .Take(200)
            .Select(c => new AssignableTargetDto
            {
                Id = c.UccrId,
                Name = $"{c.UccrName} {c.UccrSurname}".Trim(),
                Hint = c.Code
            })
            .ToListAsync();

        var response = new AssignableTargetsResponse { Couriers = couriers };
        if (!scope.IsAdmin)
        {
            return response;
        }

        // Inactive agents are hidden like inactive couriers (c.Active above):
        // UTL_stpJob_AssignAgent refuses them for every job. NULL counts as
        // active, as in the proc's ISNULL(IsActive, 1).
        response.Agents = await Context.TucAgents
            .Where(a => !a.IsNetworkPartner && a.IsActive != false)
            .OrderBy(a => a.UcagName)
            .Take(200)
            .Select(a => new AssignableTargetDto
            {
                Id = a.UcagId,
                Name = a.UcagName,
                Hint = null
            })
            .ToListAsync();

        response.Nps = await Context.TucAgents
            .Where(a => a.IsNetworkPartner && a.IsActive != false)
            .OrderBy(a => a.UcagName)
            .Take(200)
            .Select(a => new AssignableTargetDto
            {
                Id = a.UcagId,
                Name = a.UcagName,
                Hint = null
            })
            .ToListAsync();

        return response;
    }

    /// <summary>GET /api/runviewer/jobs/{jobId}/assignable-targets/couriers?q=&limit=
    /// - LIKE typeahead over name/surname/code.</summary>
    public async Task<List<AssignableTargetDto>> SearchCouriersAsync(int jobId, string? q, int limit)
    {
        await scopeGuard.EnsureTucJobInScopeAsync(jobId);
        var scope = await scopeResolver.ResolveAsync();

        var query = Context.TucCouriers.Where(c => c.Active).ExcludeClientDrivers(Context);
        if (!scope.IsAdmin)
        {
            query = query.Where(c => c.NpAgentId == scope.NpAgentId);
        }

        query = await branchGuard.WhereCourierVisibleAsync(query);   // Branches B2

        if (!string.IsNullOrWhiteSpace(q))
        {
            var like = $"%{q}%";
            query = query.Where(c =>
                EF.Functions.Like(c.UccrName, like) ||
                EF.Functions.Like(c.UccrSurname, like) ||
                EF.Functions.Like(c.Code, like));
        }

        return await query
            .OrderBy(c => c.UccrName)
            .Take(Math.Clamp(limit, 1, 200))
            .Select(c => new AssignableTargetDto
            {
                Id = c.UccrId,
                Name = $"{c.UccrName} {c.UccrSurname}".Trim(),
                Hint = c.Code
            })
            .ToListAsync();
    }

    /// <summary>GET /api/runviewer/jobs/{jobId}/assignable-targets/agents?q=&isNetworkPartner=&limit=
    /// - LIKE typeahead. NP-scoped -> empty (Section 1).</summary>
    public async Task<List<AssignableTargetDto>> SearchAgentsAsync(int jobId, string? q, bool isNetworkPartner, int limit)
    {
        await scopeGuard.EnsureTucJobInScopeAsync(jobId);
        var scope = await scopeResolver.ResolveAsync();
        if (!scope.IsAdmin)
        {
            return [];
        }

        // Active only, same rule as GetAssignableTargetsAsync.
        var query = Context.TucAgents.Where(a => a.IsNetworkPartner == isNetworkPartner && a.IsActive != false);
        if (!string.IsNullOrWhiteSpace(q))
        {
            var like = $"%{q}%";
            query = query.Where(a => EF.Functions.Like(a.UcagName, like));
        }

        return await query
            .OrderBy(a => a.UcagName)
            .Take(Math.Clamp(limit, 1, 200))
            .Select(a => new AssignableTargetDto
            {
                Id = a.UcagId,
                Name = a.UcagName,
                Hint = null
            })
            .ToListAsync();
    }

    /// <summary>POST /api/runviewer/jobs/assign - bulk assign; per-job
    /// guard then route to the per-target-type write path.</summary>
    public async Task<BulkAssignmentResult> AssignAsync(BulkAssignRequest request)
    {
        var result = new BulkAssignmentResult { TargetType = request.TargetType, TargetId = request.TargetId };

        foreach (var jobId in request.JobIds)
            await scopeGuard.EnsureTucJobInScopeAsync(jobId);

        switch (request.TargetType)
        {
            case "Courier":
                // M4d: a Client Driver courier never takes tenant work. Refused before any restore / EXEC.
                if (await Context.IsClientDriverCourierAsync(request.TargetId))
                {
                    result.Errors.Add(CourierCandidateFilter.RefusalMessage + ".");
                    result.Failed = request.JobIds.Count;
                    break;
                }
                await MoveJobsToCourierAsync(request.JobIds, request.TargetId, result);
                break;

            case "Agent":
                await AssignJobsToAgentAsync(request.JobIds, request.TargetId, isNetworkPartner: false, result);
                break;

            case "NetworkPartner":
                var agent = await Context.TucAgents
                    .FirstOrDefaultAsync(a => a.UcagId == request.TargetId && a.IsNetworkPartner);
                if (agent == null)
                {
                    result.Errors.Add($"Agent {request.TargetId} is not a Network Partner.");
                    result.Failed = request.JobIds.Count;
                    break;
                }
                await AssignJobsToAgentAsync(request.JobIds, request.TargetId, isNetworkPartner: true, result);
                break;

            default:
                result.Errors.Add($"Unknown TargetType '{request.TargetType}'.");
                result.Failed = request.JobIds.Count;
                break;
        }

        logger.LogInformation(
            "Assign {Target}={TargetId} to {N} job(s): {Ok} ok, {Moved} moved from another courier, {Rejected} rejected, {Fail} failed",
            request.TargetType, request.TargetId, request.JobIds.Count, result.Succeeded, result.Moved, result.Rejected.Count, result.Failed);
        return result;
    }

    /// <summary>Cheetah R1 (2026-11-28): the one courier (re)assign path.
    /// Per job, in request order:
    ///   completed (ucjbJobDone = 1 AND ucjbVoid = 0) -> rejected, untouched;
    ///   on a courier (another one OR the target, the same-courier resend) ->
    ///     uspRestoreJob FIRST (UTL_stpJob_RestoreDevice queues the void for the
    ///     phone and resets ucjbMobileSend), then despatch;
    ///   no courier -> despatch only.
    /// Despatch = DES_stpJob_AutoDespatchSelectedJobs + DES_stpJob_AutoDespatchChildJobs,
    /// the same pair RVW_stpTransferJob and DespatchWeb /job/ReAllocate run.
    /// Only the requested jobs are restored, as DespatchWeb RestoreJobsCoreAsync
    /// does: DES_stpJob_AutoDespatchChildJobs only sends sibling legs whose
    /// courier is NULL, so it never takes a leg off another courier.</summary>
    private async Task MoveJobsToCourierAsync(IReadOnlyList<int> jobIds, int targetCourierId, BulkAssignmentResult result)
    {
        var ids = jobIds.Distinct().ToList();
        var jobs = await Context.TucJobs
            .Where(j => ids.Contains(j.UcjbId))
            .Select(j => new { j.UcjbId, j.UcjbNumber, j.UcjbCourierId, j.UcjbJobDone, j.UcjbVoid })
            .ToDictionaryAsync(j => j.UcjbId);

        var courierIds = jobs.Values.Where(j => j.UcjbCourierId != null).Select(j => j.UcjbCourierId!.Value)
            .Append(targetCourierId).Distinct().ToList();
        var codes = await Context.TucCouriers
            .Where(c => courierIds.Contains(c.UccrId))
            .Select(c => new { c.UccrId, c.Code })
            .ToDictionaryAsync(c => c.UccrId, c => c.Code);
        result.TargetCode = CodeOf(targetCourierId);

        foreach (var jobId in ids)
        {
            if (!jobs.TryGetValue(jobId, out var job))
            {
                result.Rejected.Add(new RejectedJobDto { JobId = jobId, Reason = "Job not found (it may have been archived)." });
                continue;
            }
            if (job.UcjbJobDone && !job.UcjbVoid)
            {
                result.Rejected.Add(new RejectedJobDto { JobId = jobId, JobNumber = job.UcjbNumber, Reason = "Job is already completed." });
                continue;
            }

            var restored = false;
            try
            {
                var fromOther = job.UcjbCourierId is { } from && from != targetCourierId;
                // Restore whenever the job has a courier, the target included:
                // re-assign to the same courier is the ops resend when the phone
                // missed the job. Despatch alone leaves ucjbMobileSend = 1, and the
                // Mars send gate (MARS_stpJobMessages_UpdateSent) only picks up
                // ucjbMobileSend = 0; uspRestoreJob is what resets it.
                if (job.UcjbCourierId != null)
                {
                    await RestoreJobAsync(jobId);
                    restored = true;
                }

                // A POD can land between the read above and here; uspRestoreJob
                // self-guards but the despatch does not (20260511134131).
                if (await Context.TucJobs.AnyAsync(j => j.UcjbId == jobId && j.UcjbJobDone && !j.UcjbVoid))
                {
                    result.Rejected.Add(new RejectedJobDto { JobId = jobId, JobNumber = job.UcjbNumber, Reason = "Job was completed while it was being moved." });
                    continue;
                }

                await DespatchJobToCourierAsync(jobId, targetCourierId);
                await TryMarkHandAssignedAsync(jobId, targetCourierId);
                result.Succeeded++;
                if (fromOther)
                {
                    result.Moved++;
                    var fromCode = CodeOf(job.UcjbCourierId!.Value);
                    if (!result.FromCourierCodes.Contains(fromCode))
                    {
                        result.FromCourierCodes.Add(fromCode);
                    }
                }
            }
            catch (Exception ex)
            {
                logger.LogWarning(ex, "Courier assign failed for job {JobId}", jobId);
                result.Failed++;
                result.Errors.Add($"Job {job.UcjbNumber ?? jobId.ToString()}: {ex.Message}");
                // No transaction spans restore + despatch (review F3/S2): a job
                // restored and then not despatched is on nobody's phone, so the
                // toast must name it and say it needs assigning again.
                result.FailedJobs.Add(new FailedJobDto
                {
                    JobId = jobId,
                    JobNumber = job.UcjbNumber,
                    NowUnassigned = restored || job.UcjbCourierId == null
                });
            }
        }

        return;

        string CodeOf(int id) => codes.TryGetValue(id, out var c) && !string.IsNullOrWhiteSpace(c) ? c.Trim() : $"#{id}";
    }

    /// <summary>uspRestoreJob: voids the job on the current courier's phone
    /// (UTL_stpJob_RestoreDevice) and clears the courier. Self-guards completed
    /// jobs. Virtual so tests can record the call order.</summary>
    protected virtual Task RestoreJobAsync(int jobId) =>
        Context.Database.ExecuteSqlRawAsync("EXEC dbo.uspRestoreJob @intJobID", SpParam.Of("@intJobID", jobId));

    /// <summary>Despatch one job (and its courier-less auto-despatch sibling
    /// legs) to a courier. Virtual so tests can record the call order.</summary>
    protected virtual async Task DespatchJobToCourierAsync(int jobId, int courierId)
    {
        await Context.Database.ExecuteSqlRawAsync(
            "EXEC dbo.DES_stpJob_AutoDespatchSelectedJobs @JobID, @CourierID",
            SpParam.Of("@JobID", jobId),
            SpParam.Of("@CourierID", courierId));
        await Context.Database.ExecuteSqlRawAsync(
            "EXEC dbo.DES_stpJob_AutoDespatchChildJobs @JobID, @InternalStatus",
            SpParam.Of("@JobID", jobId),
            SpParam.Of("@InternalStatus", 3));
    }

    /// <summary>Route roster reaches jobs (spec D1, review N1): records the
    /// move as a hand assignment (a 'Hand' RouteAutoAssignLog row) so the
    /// roster apply (UTL_stpRouteRoster_ApplyToJobs) never moves the job back
    /// to the roster driver. The proc only writes for route jobs on that
    /// courier, so a non-route job is a no-op. Virtual so tests can record
    /// the call order.</summary>
    protected virtual Task MarkHandAssignedAsync(int jobId, int courierId) =>
        Context.Database.ExecuteSqlRawAsync(
            "EXEC dbo.UTL_stpRouteRoster_MarkHandAssigned @JobID, @CourierID",
            SpParam.Of("@JobID", jobId),
            SpParam.Of("@CourierID", courierId));

    /// <summary>The job is already despatched when this runs, so a marker
    /// failure is logged and the move still counts: the job is on the right
    /// phone, and a despatched job is never re-pointed by the apply's
    /// release-backlog rule (status 0 only).</summary>
    private async Task TryMarkHandAssignedAsync(int jobId, int courierId)
    {
        try
        {
            await MarkHandAssignedAsync(jobId, courierId);
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "Hand-assign marker not written for job {JobId} (courier {CourierId})", jobId, courierId);
        }
    }

    /// <summary>M8 (2026-12-09): why UTL_stpJob_AssignAgent left a job alone,
    /// worded for the toast. {0} = the agent's name. Any outcome not listed
    /// here (and not 'Assigned') is reported as a failure.</summary>
    private static readonly Dictionary<string, string> AgentRefusalReasons = new()
    {
        ["NotFound"] = "Job not found (it may have been archived).",
        ["SkippedVoid"] = "Job is void.",
        // SkippedDone is worded per job from its real status, see SkippedDoneReason.
        ["SkippedPickedUp"] = "Job is already picked up.",
        ["RefusedInactiveAgent"] = "{0} is inactive.",
        ["RefusedNotNetworkPartner"] = "{0} is not a Network Partner.",
    };

    /// <summary>The proc's SkippedDone: ucjbJobDone = 1, status 18, or any
    /// status >= 5 except 105. Names the job's real status when the status is
    /// one the proc refuses and tucJobStatus has a name for it; otherwise
    /// (done flag on an allowed status, or no name) a neutral text.
    /// TODO(hand-assign-status-gate): behaviour change vs 499ec4d for Steve. Every
    /// status >= 5 except 105, plus 18, is refused (e.g. 7 Warning, 15 Ready to
    /// Pickup, 16 Awaiting Processing, 75 After Hours, 100 On Hold, 103 / 104,
    /// 1002 Enroute to Pickup); 499ec4d had no status guard at all.</summary>
    private static string SkippedDoneReason(int? status, string? statusName, bool isNetworkPartner)
    {
        var target = isNetworkPartner ? "a partner" : "an agent";
        var s = status ?? 0;
        var refusedStatus = s == 18 || (s >= 5 && s != 105);
        return refusedStatus && !string.IsNullOrWhiteSpace(statusName)
            ? $"Job status is {statusName.Trim()}, so it cannot be handed to {target}."
            : $"Job's status does not allow it to be handed to {target}.";
    }

    /// <summary>M8 (2026-12-09): hand assign to an Agent or Network Partner.
    /// Same job set as the EF bulk update it replaces: the picked jobs plus
    /// their one-level child jobs (deeper family reach is still a Section Z
    /// call). One dbo.UTL_stpJob_AssignAgent per job, because tucJob triggers
    /// are not multi-row safe; the proc sets AgentID (+ NpAgentId for a
    /// partner), clears the courier, sets status 105 and stamps the dispatch
    /// date/time in tenant local time. Each Outcome lands on the result: a job
    /// it refused is listed with the reason, never counted as assigned. Each
    /// assigned job then gets the 'Hand' marker so the roster apply never
    /// moves it back (Steve D1).</summary>
    private async Task AssignJobsToAgentAsync(IReadOnlyList<int> jobIds, int agentId, bool isNetworkPartner, BulkAssignmentResult result)
    {
        var picked = jobIds.Distinct().ToList();
        var family = await Context.TucJobs
            .Where(j => picked.Contains(j.UcjbId) || (j.ParentId != null && picked.Contains(j.ParentId.Value)))
            .Select(j => new { j.UcjbId, j.UcjbNumber, j.ParentId, j.UcjbStatus })
            .ToListAsync();
        var numbers = family.ToDictionary(j => j.UcjbId, j => j.UcjbNumber);
        var statuses = family.ToDictionary(j => j.UcjbId, j => j.UcjbStatus);
        var statusIds = family.Where(j => j.UcjbStatus != null).Select(j => j.UcjbStatus!.Value).Distinct().ToList();
        var statusNames = await Context.TucJobStatuses
            .Where(s => statusIds.Contains(s.UcjsId))
            .ToDictionaryAsync(s => s.UcjsId, s => s.UcjsName);
        // Each picked job, then its children. A child also picked runs once.
        var ordered = picked
            .SelectMany(id => family.Where(j => j.ParentId == id && !picked.Contains(j.UcjbId))
                .OrderBy(j => j.UcjbId).Select(j => j.UcjbId).Prepend(id))
            .Distinct()
            .ToList();
        var agentName = await Context.TucAgents.Where(a => a.UcagId == agentId).Select(a => a.UcagName).FirstOrDefaultAsync();
        agentName = string.IsNullOrWhiteSpace(agentName) ? $"Agent {agentId}" : agentName.Trim();

        foreach (var jobId in ordered)
        {
            var jobNumber = numbers.GetValueOrDefault(jobId);
            string outcome;
            try
            {
                outcome = await AssignAgentToJobAsync(jobId, agentId, isNetworkPartner);
            }
            catch (Exception ex)
            {
                // The proc runs in one transaction, so a failure leaves the job as it was.
                logger.LogWarning(ex, "AssignAgent failed for job {JobId}", jobId);
                result.Failed++;
                result.Errors.Add($"Job {jobNumber ?? jobId.ToString()}: {ex.Message}");
                result.FailedJobs.Add(new FailedJobDto { JobId = jobId, JobNumber = jobNumber, NowUnassigned = false });
                continue;
            }

            if (outcome == "Assigned")
            {
                result.Succeeded++;
                await TryMarkAgentHandAssignedAsync(jobId, agentId, isNetworkPartner ? agentId : null);
            }
            else if (outcome == "SkippedDone")
            {
                var status = statuses.GetValueOrDefault(jobId);
                var statusName = status is int sid ? statusNames.GetValueOrDefault(sid) : null;
                result.Rejected.Add(new RejectedJobDto { JobId = jobId, JobNumber = jobNumber, Reason = SkippedDoneReason(status, statusName, isNetworkPartner) });
            }
            else if (AgentRefusalReasons.TryGetValue(outcome, out var reason))
            {
                result.Rejected.Add(new RejectedJobDto { JobId = jobId, JobNumber = jobNumber, Reason = string.Format(reason, agentName) });
            }
            else
            {
                result.Failed++;
                result.Errors.Add($"Job {jobNumber ?? jobId.ToString()}: unexpected outcome '{outcome}'.");
                result.FailedJobs.Add(new FailedJobDto { JobId = jobId, JobNumber = jobNumber, NowUnassigned = false });
            }
        }
    }

    /// <summary>EXEC dbo.UTL_stpJob_AssignAgent for one job; returns its
    /// Outcome. Virtual so tests can script outcomes.</summary>
    protected virtual async Task<string> AssignAgentToJobAsync(int jobId, int agentId, bool isNetworkPartner)
    {
        // TODO(D3F-hand-assign): open for Steve. A hand assign never passes @StampOnly, so a
        // future-dated job goes to 105 now (the roster only stamps it and sets 105 on the day,
        // UTL_fnRosterAgentStampOnly), and a family parent pick puts the partner on every leg
        // (D2 governs the roster only). Same as before M8; no change until Steve rules.
        var rows = await Context.Database.SqlQueryRaw<AssignAgentOutcomeRow>(
                "EXEC dbo.UTL_stpJob_AssignAgent @JobID, @AgentId, @IsNetworkPartner",
                SpParam.Of("@JobID", jobId),
                SpParam.Of("@AgentId", agentId),
                SpParam.Of("@IsNetworkPartner", isNetworkPartner))
            .ToListAsync();
        return rows.Count == 1 ? rows[0].Outcome : $"{rows.Count} result rows";
    }

    /// <summary>The 'Hand' RouteAutoAssignLog row for an agent hand assign
    /// (no courier; NpAgentId only for a Network Partner). The proc only
    /// writes for route jobs, so a non-route job is a no-op. Named
    /// parameters: the two agent ids were appended to the proc in M8.
    /// Virtual so tests can record the call.</summary>
    protected virtual Task MarkAgentHandAssignedAsync(int jobId, int agentId, int? npAgentId) =>
        Context.Database.ExecuteSqlRawAsync(
            "EXEC dbo.UTL_stpRouteRoster_MarkHandAssigned @JobID = @JobID, @CourierID = NULL, @AgentId = @AgentId, @NpAgentId = @NpAgentId",
            SpParam.Of("@JobID", jobId),
            SpParam.Of("@AgentId", agentId),
            SpParam.Of("@NpAgentId", npAgentId));

    /// <summary>Same rule as the courier marker: the job already carries the
    /// agent when this runs, so a marker failure is logged and the assign
    /// still counts.</summary>
    private async Task TryMarkAgentHandAssignedAsync(int jobId, int agentId, int? npAgentId)
    {
        try
        {
            await MarkAgentHandAssignedAsync(jobId, agentId, npAgentId);
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "Hand-assign marker not written for job {JobId} (agent {AgentId}, NP {NpAgentId})", jobId, agentId, npAgentId);
        }
    }

    /// <summary>POST /api/runviewer/jobs/unassign - per-target-type
    /// unassign. Courier via uspRestoreJob SP; Agent + NP via EF bulk
    /// update to status=0 + null dispatch dates.</summary>
    public async Task<BulkAssignmentResult> UnassignAsync(BulkUnassignRequest request)
    {
        var result = new BulkAssignmentResult { TargetType = request.Target };

        foreach (var jobId in request.JobIds)
            await scopeGuard.EnsureTucJobInScopeAsync(jobId);

        switch (request.Target)
        {
            case "Courier":
                foreach (var jobId in request.JobIds)
                {
                    try
                    {
                        await RestoreJobAsync(jobId);
                        result.Succeeded++;
                    }
                    catch (Exception ex)
                    {
                        result.Failed++;
                        result.Errors.Add($"Job {jobId}: {ex.Message}");
                    }
                }
                break;

            // TODO(hand-unassign-hand-row): open for Steve. A hand Unassign of an Agent / NP writes
            // no 'Hand' RouteAutoAssignLog row, so the roster apply refills the job with the
            // rostered partner. Unchanged in M8.
            case "Agent":
                var updatedAgent = await Context.TucJobs
                    .Where(j => request.JobIds.Contains(j.UcjbId))
                    .ExecuteUpdateAsync(u => u
                        .SetProperty(j => j.AgentId, (int?)null)
                        .SetProperty(j => j.UcjbStatus, StatusUnassigned)
                        .SetProperty(j => j.UcjbDispDate, (DateTime?)null)
                        .SetProperty(j => j.UcjbDispTime, (DateTime?)null));
                result.Succeeded = updatedAgent;
                break;

            case "NetworkPartner":
                var updatedNp = await Context.TucJobs
                    .Where(j => request.JobIds.Contains(j.UcjbId))
                    .ExecuteUpdateAsync(u => u
                        .SetProperty(j => j.AgentId, (int?)null)
                        .SetProperty(j => j.NpAgentId, (int?)null)
                        .SetProperty(j => j.UcjbStatus, StatusUnassigned)
                        .SetProperty(j => j.UcjbDispDate, (DateTime?)null)
                        .SetProperty(j => j.UcjbDispTime, (DateTime?)null));
                result.Succeeded = updatedNp;
                break;

            default:
                result.Errors.Add($"Unknown target '{request.Target}'.");
                result.Failed = request.JobIds.Count;
                break;
        }

        return result;
    }

    /// <summary>Cheetah R2 (contract v2, migration 20261128100500): the four
    /// run procs take an optional last @RunDate and, for a CAPS route run
    /// (RunId = -RouteId), collect that route's jobs for the date themselves
    /// (dbo.RVW_fncRouteRunJobIDs) and then do exactly what they do for a
    /// tblBulkRun run: restore before re-assigning, skip completed jobs,
    /// pre-assign = status 18, transfer = despatch, release = status 0.
    /// @RunDate is sent ONLY for a route run, so a real run's call sends the
    /// same parameters as before (now by name, which the procs accept) and
    /// still works against a tenant that has not had the migration yet.
    /// The procs RAISERROR (50000) on an unknown courier or a route run with
    /// no date; that is a request problem, not a server fault.</summary>
    private async Task ExecRunProcAsync(string proc, int runId, DateTime? runDate, params (string Name, object? Value)[] args)
    {
        var (sql, parameters) = RunProcCall(proc, runId, runDate, args);
        try
        {
            await Context.Database.ExecuteSqlRawAsync(sql, parameters);
        }
        catch (Microsoft.Data.SqlClient.SqlException ex) when (ex.Number == 50000)
        {
            logger.LogWarning(ex, "{Proc} rejected by proc: {Message}", proc, ex.Message);
            throw new RunCourierRejectedException(ex.Message);
        }
    }

    private static (string Sql, object[] Parameters) RunProcCall(string proc, int runId, DateTime? runDate, (string Name, object? Value)[] args)
    {
        if (runId < 0 && runDate == null)
        {
            throw new RunCourierRejectedException("Pick a run date first.");
        }

        List<(string Name, object? Value)> parameters =
        [
            ("@RunID", runId),
            .. args
        ];
        if (runId < 0)
        {
            parameters.Add(("@RunDate", runDate!.Value.Date));
        }

        var sql = $"EXEC dbo.{proc} " + string.Join(", ", parameters.Select(p => $"{p.Name} = {p.Name}"));
        return (sql, [.. parameters.Select(p => (object)SpParam.Of(p.Name, p.Value))]);
    }

    /// <summary>Fix round 1 F1 (Kevin, 2026-11-28, option A): on a CAPS route
    /// run (RunId &lt; 0) Pre-assign, Re-assign and dropping a courier on the
    /// run all mean "move it to this driver now". RVW_stpTransferRun restores
    /// each job off the old courier (never a completed one) and despatches it
    /// to the new one. Its route branch returns one outcome row per job
    /// (20261128100500); they are mapped onto the same result the job Assign
    /// path fills, so the toast reads the same ("Moved 3 jobs from 512 to 1.").</summary>
    private async Task<BulkAssignmentResult> TransferRouteRunAsync(int runId, string? fromCourierCode, string toCourierCode, DateTime? runDate)
    {
        var from = string.IsNullOrWhiteSpace(fromCourierCode) ? null : fromCourierCode.Trim();
        var (sql, parameters) = RunProcCall("RVW_stpTransferRun", runId, runDate,
            [("@FromCourierCode", from), ("@ToCourierCode", toCourierCode)]);
        List<RouteRunOutcomeRow> rows;
        try
        {
            rows = await QueryRouteRunOutcomesAsync(sql, parameters);
        }
        catch (Microsoft.Data.SqlClient.SqlException ex) when (ex.Number == 50000)
        {
            logger.LogWarning(ex, "RVW_stpTransferRun rejected by proc: {Message}", ex.Message);
            throw new RunCourierRejectedException(ex.Message);
        }

        var result = new BulkAssignmentResult { TargetType = "Courier", TargetCode = toCourierCode };
        // Same-courier re-assign (the resend): the proc restores and despatches
        // back to the same driver and reports "Moved"; count it as a plain
        // success so the toast reads "Assigned 3 jobs to 220", not "Moved from 220 to 220".
        var resend = from != null && string.Equals(from, toCourierCode?.Trim(), StringComparison.OrdinalIgnoreCase);
        foreach (var row in rows)
        {
            switch (row.Outcome)
            {
                case "Moved" when resend:
                    result.Succeeded++;
                    break;
                case "Moved":
                    result.Succeeded++;
                    result.Moved++;
                    break;
                case "Assigned":
                case "Voided": // transfer to the void code 800
                    result.Succeeded++;
                    break;
                case "Skipped":
                    result.Rejected.Add(new RejectedJobDto { JobId = row.JobID, JobNumber = row.JobNumber, Reason = "Job is already completed." });
                    break;
                default:
                    result.Failed++;
                    result.FailedJobs.Add(new FailedJobDto { JobId = row.JobID, JobNumber = row.JobNumber, NowUnassigned = row.NowUnassigned });
                    break;
            }
        }
        if (result.Moved > 0 && from != null)
        {
            result.FromCourierCodes.Add(from);
        }

        logger.LogInformation(
            "Route run {RunId} to {To}: {Ok} ok, {Moved} moved from {From}, {Skipped} skipped, {Fail} failed",
            runId, toCourierCode, result.Succeeded, result.Moved, from, result.Rejected.Count, result.Failed);
        return result;
    }

    /// <summary>Runs the route-run transfer and reads its outcome rows.</summary>
    protected virtual Task<List<RouteRunOutcomeRow>> QueryRouteRunOutcomesAsync(string sql, object[] parameters) =>
        Context.Database.SqlQueryRaw<RouteRunOutcomeRow>(sql, parameters).ToListAsync();

    /// <summary>POST /api/runviewer/jobs/preassign-run - pre-assign an
    /// entire run to a courier (or re-assign from one courier to
    /// another). Wraps legacy RVW_stpPreAssignRun so the drag-drop
    /// flow can hit a single SP instead of iterating jobIds through
    /// the courier-per-job path. runDate is required when runId &lt; 0.
    /// A route run (runId &lt; 0) goes to TransferRouteRunAsync instead and
    /// returns what happened per job; a real run returns null (status 18,
    /// no despatch, unchanged).</summary>
    public async Task<BulkAssignmentResult?> PreAssignRunAsync(int runId, string? fromCourierCode, string toCourierCode, DateTime? runDate = null)
    {
        // Branches B2: a run-level write needs the whole run to be the caller's (its courier, or every job). No-op unless branch limited.
        await branchGuard.EnsureRunInScopeAsync(runId);
        if (runId < 0)
        {
            // Re-assign to the driver the run is already on is the ops "resend"
            // path (the phone missed the job): the transfer restores every job
            // (void on the phone) and despatches it again, same as any re-assign.
            return await TransferRouteRunAsync(runId, fromCourierCode, toCourierCode, runDate);
        }
        // #816: the proc RAISERRORs on an unknown / inactive courier code
        // before writing anything (surfaced as RunCourierRejectedException).
        await ExecRunProcAsync("RVW_stpPreAssignRun", runId, runDate,
            ("@FromCourierCode", string.IsNullOrEmpty(fromCourierCode) ? null : fromCourierCode),
            ("@ToCourierCode", toCourierCode));
        return null;
    }

    /// <summary>POST /api/runviewer/jobs/unassign-run - release a whole
    /// run from a courier. Wraps legacy RVW_stpUnAssignRun.</summary>
    public async Task UnAssignRunAsync(int runId, string courierCode, DateTime? runDate = null)
    {
        // Branches B2: a run-level write needs the whole run to be the caller's (its courier, or every job). No-op unless branch limited.
        await branchGuard.EnsureRunInScopeAsync(runId);
        await ExecRunProcAsync("RVW_stpUnAssignRun", runId, runDate, ("@CourierCode", courierCode));
    }

    /// <summary>POST /api/runviewer/jobs/transfer-run - bulk-transfer
    /// every job on a run from one courier to another. Wraps legacy
    /// RVW_stpTransferRun. Different from `PreAssignRunAsync` in that
    /// the latter is a soft pre-assign while this actually moves the
    /// jobs off the source courier.</summary>
    public async Task TransferRunAsync(int runId, string? fromCourierCode, string? toCourierCode, DateTime? runDate = null)
    {
        // Branches B2: a run-level write needs the whole run to be the caller's (its courier, or every job). No-op unless branch limited.
        await branchGuard.EnsureRunInScopeAsync(runId);
        await ExecRunProcAsync("RVW_stpTransferRun", runId, runDate,
            ("@FromCourierCode", fromCourierCode ?? string.Empty),
            ("@ToCourierCode", toCourierCode ?? string.Empty));
    }

    /// <summary>POST /api/runviewer/jobs/release-run - "Release To Courier":
    /// the run's pre-assigned jobs (status 18) go to status 0 and keep their
    /// courier, so MARS_stpJobMessages_UpdateSent sends them to that
    /// driver's phone. No restore. Wraps legacy RVW_stpReleaseRun.</summary>
    public async Task ReleaseRunAsync(int runId, string courierCode, DateTime? runDate = null)
    {
        // Branches B2: a run-level write needs the whole run to be the caller's (its courier, or every job). No-op unless branch limited.
        await branchGuard.EnsureRunInScopeAsync(runId);
        await ExecRunProcAsync("RVW_stpReleaseRun", runId, runDate, ("@CourierCode", courierCode));
    }

    /// <summary>POST /api/runviewer/jobs/transfer-original-run-order -
    /// reassign the run's ORIGINAL owner (the courier who first held it
    /// before any subsequent TransferRun / ReleaseRun / UnAssignRun
    /// swaps). Separate from TransferRunAsync because that moves the
    /// current jobs; this rewrites who "owns" the run for reporting +
    /// courier-percentage rollups. Wraps legacy RVW_stpTransferOriginalRunOrder.</summary>
    public async Task TransferOriginalRunOrderAsync(int runId, string? toCourierCode)
    {
        // Cheetah R2: a route run has no tblBulkRun row to keep the order on.
        if (runId < 0)
        {
            throw new RunCourierRejectedException("Original run order is not kept for route runs.");
        }

        // Branches B2: a run-level write needs the whole run to be the caller's (its courier, or every job). No-op unless branch limited.
        await branchGuard.EnsureRunInScopeAsync(runId);
        await Context.Database.ExecuteSqlRawAsync(
            "EXEC dbo.RVW_stpTransferOriginalRunOrder @RunID, @ToCourierCode",
            SpParam.Of("@RunID", runId),
            SpParam.Of("@ToCourierCode", toCourierCode ?? string.Empty));
    }
}

/// <summary>#816: RVW_stpPreAssignRun / RVW_stpUnAssignRun refused the
/// courier code (RAISERROR 50000). Nothing was written.</summary>
public sealed class RunCourierRejectedException(string message) : Exception(message);
