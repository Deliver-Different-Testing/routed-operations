using Microsoft.AspNetCore.Authorization;
using DeliverDifferent.AccessControl.Authorization;
using System.Globalization;
using Microsoft.AspNetCore.Mvc;
using Newtonsoft.Json;
using RoutedOperations.Core.Application.Dtos.Run;
using RoutedOperations.Core.Application.Services.Run;
using Serilog;

namespace RoutedOperations.API.Controllers;

/// <summary>
/// Run life cycle. Read-side listing lifts UTL_stpJob_tblBulkRunWithFilter to
/// EF LINQ; CRUD and job-move lift the other legacy SPs to EF too. Dispatch
/// (send-to-live) stays on the RunCommitService's SP wrapper for safety.
/// </summary>
[ApiController]
[Route("api/runs")]
[Authorize(Policy = "RouteBuilder.Read")]
// Access Control switch: Route Builder, the only page that calls this (Routed Ops switches spec step 3b).
[RequireFeature("ro-route-builder")]
public class RunsController(
    RunService runService,
    RunCommitService runCommitService,
    RunEtaService runEtaService) : BaseController
{
    // GET /api/runs?date=&clientIds=&regionIds=&ourRefs=&speeds=
    [HttpGet]
    public async Task<IActionResult> Get(
        [FromQuery] DateTime? date,
        [FromQuery] string? clientIds,
        [FromQuery] string? regionIds,
        [FromQuery] string? ourRefs,
        [FromQuery] string? speeds)
    {
        var runs = await runService.GetBulkRunsAsync(date, clientIds, regionIds, ourRefs, speeds);
        return Ok(new { response = runs, MaxJsonLength = int.MaxValue });
    }

    // POST /api/runs               body: InsertOrUpdateRunRequest
    // #1018 C2: POST /runs, /runs/with-jobs and /runs/{id}/assign-many also
    // return Runs, the touched runs as GET shows them (null on failure), so
    // the cockpit can patch its lists and reload in the background.
    [HttpPost]
    [Authorize(Policy = "RouteBuilder.Build")]
    public async Task<IActionResult> InsertOrUpdate([FromBody] InsertOrUpdateRunRequest body)
    {
        if (!ModelState.IsValid)
        {
            return HandleInvalidModelState(Guid.NewGuid());
        }

        var (result, message) = await runService.InsertOrUpdateRunAsync(body);
        // #1018 C2: on success the message is the run id.
        await RecalcEtaAsync(result, RunIdFromMessage(message));
        var runs = await TouchedRunsAsync(result, RunIdFromMessage(message));
        return Ok(new { response = new { Result = result, Message = message, Runs = runs } });
    }

    // PUT /api/runs/{id}           body: InsertOrUpdateRunRequest
    // #1018 C2: courier assign and lock / unlock save here, so this returns
    // the run too and the cockpit patches it instead of a foreground reload.
    [HttpPut("{id:int}")]
    [Authorize(Policy = "RouteBuilder.Build")]
    public async Task<IActionResult> Update(int id, [FromBody] InsertOrUpdateRunRequest body)
    {
        body.Id = id;
        if (!ModelState.IsValid)
        {
            return HandleInvalidModelState(Guid.NewGuid());
        }

        var (result, message) = await runService.UpdateRunAsync(body);
        var runs = await TouchedRunsAsync(result, [id]);
        return Ok(new { response = new { Result = result, Message = message, Runs = runs } });
    }

    // DELETE /api/runs/{id}
    [HttpDelete("{id:int}")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> Delete(int id)
    {
        var (result, message) = await runService.DeleteAsync(id);
        return Ok(new { response = new { Result = result, Message = message } });
    }

    // POST /api/runs/{runId}/assign     body: UpdateJobToRunRequest
    [HttpPost("{runId:int}/assign")]
    [Authorize(Policy = "RouteBuilder.Build")]
    public async Task<IActionResult> AssignJob(int runId, [FromBody] UpdateJobToRunRequest body)
    {
        body.RunId = runId;
        var (result, message) = await runService.UpdateJobToRunAsync(body.JobId, body.FromRunId, body.RunId);
        await RecalcEtaAsync(result, [runId, .. body.FromRunId.HasValue ? new[] { body.FromRunId.Value } : []]);
        return Ok(new { response = new { Result = result, Message = message } });
    }

    // POST /api/runs/with-jobs     body: InsertOrUpdateRunRequest (Id null, Jobs filled)
    // Create run + assign all jobs in one transaction (Create Run from group).
    [HttpPost("with-jobs")]
    [Authorize(Policy = "RouteBuilder.Build")]
    public async Task<IActionResult> CreateWithJobs([FromBody] InsertOrUpdateRunRequest body)
    {
        if (!ModelState.IsValid)
        {
            return HandleInvalidModelState(Guid.NewGuid());
        }

        var (result, message) = await runService.CreateRunWithJobsAsync(body);
        await RecalcEtaAsync(result, RunIdFromMessage(message));
        var runs = await TouchedRunsAsync(result, RunIdFromMessage(message));
        return Ok(new { response = new { Result = result, Message = message, Runs = runs } });
    }

    // POST /api/runs/{runId}/assign-many     body: AssignJobsToRunRequest
    // Multi-job assign (and merge, via DeleteRunId) in one transaction.
    [HttpPost("{runId:int}/assign-many")]
    [Authorize(Policy = "RouteBuilder.Build")]
    public async Task<IActionResult> AssignJobs(int runId, [FromBody] AssignJobsToRunRequest body)
    {
        if (!ModelState.IsValid)
        {
            return HandleInvalidModelState(Guid.NewGuid());
        }

        var (result, message) = await runService.AssignJobsToRunAsync(runId, body.Jobs, body.DeleteRunId);
        // #1018 C2: the target plus every run the jobs came from, bar a merged-away (deleted) one.
        var touched = body.Jobs.Where(j => j.FromRunId.HasValue).Select(j => j.FromRunId!.Value)
            .Append(runId).Where(id => id != body.DeleteRunId).Distinct().ToList();
        await RecalcEtaAsync(result, touched);
        var runs = await TouchedRunsAsync(result, touched);
        return Ok(new { response = new { Result = result, Message = message, Runs = runs } });
    }

    // DELETE /api/runs/jobs/{jobId}
    [HttpDelete("jobs/{jobId:int}")]
    [Authorize(Policy = "RouteBuilder.Build")]
    public async Task<IActionResult> RemoveJob(int jobId)
    {
        // Part 3: find the source run first; the removal clears the job's estimate.
        var fromRunId = await runService.GetRunIdForJobAsync(jobId);
        var (result, message) = await runService.RemoveJobFromRunAsync(jobId);
        await RecalcEtaAsync(result, fromRunId.HasValue ? [fromRunId.Value] : null);
        return Ok(new { response = new { Result = result, Message = message } });
    }

    // POST /api/runs/{runId}/jobs/{jobId}/start-end   body: SetJobStartEndRequest
    [HttpPost("{runId:int}/jobs/{jobId:int}/start-end")]
    [Authorize(Policy = "RouteBuilder.Build")]
    public async Task<IActionResult> SetJobStartEnd(int runId, int jobId, [FromBody] SetJobStartEndRequest body)
    {
        var (result, message) = await runService.SetJobStartEndAsync(runId, jobId, body.IsStart, body.IsEnd);
        await RecalcEtaAsync(result, [runId]);
        return Ok(new { response = new { Result = result, Message = message } });
    }

    // PATCH /api/runs/{id}/start-time     body: SetRunStartTimeRequest
    // Part 3 / R2: the run context-menu "Set start time". "HH:mm" sets
    // tblBulkRun.PlannedStartTime; null / empty clears it (back to derived).
    [HttpPatch("{id:int}/start-time")]
    [Authorize(Policy = "RouteBuilder.Build")]
    public async Task<IActionResult> SetStartTime(int id, [FromBody] SetRunStartTimeRequest body)
    {
        var messageId = Guid.NewGuid();
        Log.Information("Request ({MessageId}): PATCH runs/{RunId}/start-time {Body}",
            messageId, id, JsonConvert.SerializeObject(body));

        TimeSpan? start = null;
        if (!string.IsNullOrWhiteSpace(body.StartTime))
        {
            if (!TimeSpan.TryParseExact(body.StartTime.Trim(), [@"h\:mm", @"hh\:mm"], CultureInfo.InvariantCulture, out var parsed)
                || parsed < TimeSpan.Zero || parsed >= TimeSpan.FromDays(1))
            {
                ModelState.AddModelError(nameof(body.StartTime), "Start time must be HH:mm (24 hour).");
                return HandleInvalidModelState(messageId);
            }

            start = parsed;
        }

        var (result, message) = await runService.SetPlannedStartTimeAsync(id, start);
        await RecalcEtaAsync(result, [id]);
        var runs = await TouchedRunsAsync(result, [id]);
        var response = new { Result = result, Message = message, Runs = runs };
        Log.Information("Response ({MessageId}): {Result} {Message}", messageId, result, message);
        return Ok(new { response });
    }

    // POST /api/runs/dispatch     body: DispatchRunsRequest
    // Send-to-live: wraps UTL_stpJob_InsertFromRunBuilder via Dapper (see RunCommitService).
    [HttpPost("dispatch")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> Dispatch([FromBody] DispatchRunsRequest body)
    {
        if (!ModelState.IsValid)
        {
            return HandleInvalidModelState(Guid.NewGuid());
        }

        var results = await runCommitService.DispatchAsync(body.Runs);
        return Ok(new { response = results });
    }

    // POST /api/runs/dispatch-jobs   body: DispatchJobsRequest
    // Send-selected variant: dispatch a flat list of job ids without needing
    // a locked run first. Legacy analogue: sendSelectedJobsToLive.
    [HttpPost("dispatch-jobs")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> DispatchJobs([FromBody] DispatchJobsRequest body)
    {
        if (!ModelState.IsValid)
        {
            return HandleInvalidModelState(Guid.NewGuid());
        }

        if (body.JobIds.Count == 0)
        {
            return Ok(new { response = Array.Empty<object>() });
        }

        var results = await runCommitService.DispatchJobsAsync(body);
        return Ok(new { response = results });
    }

    /// <summary>#1018 C2: the runs a successful save touched, as GET /api/runs
    /// shows them, for the cockpit to patch from. Null on failure, or when
    /// there is no run id to fetch, so the cockpit falls back to a reload.</summary>
    private async Task<List<RunDto>?> TouchedRunsAsync(string result, IReadOnlyCollection<int>? runIds) =>
        result == "Success" && runIds is { Count: > 0 } ? await runService.GetRunsByIdAsync(runIds) : null;

    /// <summary>
    /// Part 3: recalculate the estimated stop times of the runs a successful
    /// write touched (DESIGN 2.5). Runs after the write committed; a HERE or
    /// DB failure is logged inside RunEtaService and never fails the request.
    /// </summary>
    private async Task RecalcEtaAsync(string result, IReadOnlyCollection<int>? runIds)
    {
        if (result == "Success" && runIds is { Count: > 0 })
        {
            await runEtaService.RecalculateManyAsync(runIds.Select(i => (int?)i));
        }
    }

    /// <summary>Create calls answer Success with the new run id as the message.</summary>
    private static int[]? RunIdFromMessage(string message) => int.TryParse(message, out var id) ? [id] : null;
}
