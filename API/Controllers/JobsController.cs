using System.Globalization;
using Microsoft.AspNetCore.Authorization;
using DeliverDifferent.AccessControl.Authorization;
using Microsoft.AspNetCore.Mvc;
using Newtonsoft.Json;
using RoutedOperations.Core.Application.Dtos.Job;
using RoutedOperations.Core.Application.Services.Job;
using RoutedOperations.Core.Application.Services.Run;
using RoutedOperations.Core.Application.Utilities;
using Serilog;

namespace RoutedOperations.API.Controllers;

/// <summary>
/// Ports every read + write endpoint that used to live on the legacy
/// JobController plus the JobRepository. Dispatch + HD sync live on
/// RunsController so the URL surface reflects the domain split.
/// </summary>
[ApiController]
[Route("api/jobs")]
[Authorize(Policy = "RouteBuilder.Read")]
// Access Control switch: Route Builder, the only page that calls this (Routed Ops switches spec step 3b).
[RequireFeature("ro-route-builder")]
public class JobsController(
    JobService jobService,
    VoidJobService voidJobService,
    HdJobSyncService hdJobSyncService,
    RunEtaService runEtaService) : BaseController
{
    // GET /api/jobs?date=&clientIds=&regionIds=&ourRefs=&speeds=&branchIds=
    // branchIds is ignored unless the tenant's RouteViewer.BranchFilter switch is on.
    [HttpGet]
    public async Task<IActionResult> Get(
        [FromQuery] DateTime? date,
        [FromQuery] string? clientIds,
        [FromQuery] string? regionIds,
        [FromQuery] string? ourRefs,
        [FromQuery] string? speeds,
        [FromQuery] string? branchIds = null)
    {
        var jobs = await jobService.GetBulkJobsAsync(date, clientIds, regionIds, ourRefs, speeds, branchIds);
        return Ok(new { BulkJobs = jobs, MaxJsonLength = int.MaxValue });
    }

    // GET /api/jobs/filters/clients
    [HttpGet("filters/clients")]
    public async Task<IActionResult> GetClientFilters()
    {
        var clients = await jobService.GetClientFiltersAsync();
        return Ok(new { response = new { clients } });
    }

    // GET /api/jobs/filters/refs?runDate=
    [HttpGet("filters/refs")]
    public async Task<IActionResult> GetOurRefs([FromQuery] DateTime runDate)
    {
        var refs = await jobService.GetOurRefsAsync(runDate);
        return Ok(new { OurRefs = refs });
    }

    // GET /api/jobs/{id}/multibox-children
    [HttpGet("{id:int}/multibox-children")]
    public async Task<IActionResult> GetMultiboxChildren(int id)
    {
        var childIds = await jobService.GetMultiboxChildrenAsync(id);
        return Ok(new { response = childIds });
    }

    // GET /api/jobs/{id}/detail - lazy-loads the 5 heavy display-only fields
    // (Notes + tracking + POD email/mobile) that were dropped from the list
    // projection for perf. Called on JobDetail modal open.
    [HttpGet("{id:int}/detail")]
    public async Task<IActionResult> GetDetail(int id)
    {
        var extras = await jobService.GetJobDetailExtrasAsync(id);
        if (extras == null)
        {
            return NotFound();
        }

        return Ok(extras);
    }

    // PATCH /api/jobs/{id}         body: { field, value }
    [HttpPatch("{id:int}")]
    [Authorize(Policy = "RouteBuilder.Build")]
    public async Task<IActionResult> UpdateDetail(int id, [FromBody] UpdateJobDetailRequest body)
    {
        body.JobId = id;
        var messageId = Guid.NewGuid();
        Log.Information("({Method} {Path} {MessageId}): {Body}",
            Request.Method, Request.Path, messageId, JsonConvert.SerializeObject(body));

        var ok = await jobService.UpdateJobDetailAsync(id, body.Field, body.Value);
        if (ok && AffectsEta(body.Field))
        {
            // Review item 5: a coordinate / time edit moves the stop or its start.
            // Review 2 should-fix 4: notes and other fields do not, so they skip HERE.
            await runEtaService.RecalculateForJobsAsync([id]);
        }

        return Ok(new { response = ok ? "Success" : "Failed" });
    }

    /// <summary>
    /// Detail fields (tblBulkJob property names, as UpdateJobDetailAsync takes
    /// them) that feed RunEtaService: stop point, start time, speed (stop
    /// minutes come from its rate or service) and Qty (a service's delivery
    /// minutes can be per piece). Address text (address, suburb,
    /// postcode, AddressLine*) is left out on purpose: the recalc reads only
    /// coordinates and UpdateJobDetailAsync does not geocode (review 3 nit).
    /// </summary>
    private static readonly HashSet<string> EtaFields = new(StringComparer.Ordinal)
    {
        "PickUpLatitude", "PickUpLongitude", "DeliveryLatitude", "DeliveryLongitude",
        "BookDate", "BookTime", "PickupReadyDateTime", "Speed", "StopKind",
        "Qty",
    };

    public static bool AffectsEta(string? field) => field != null && EtaFields.Contains(field);

    // PATCH /api/jobs/{id}/gps     body: { address, lat, lng, postCode }
    [HttpPatch("{id:int}/gps")]
    [Authorize(Policy = "RouteBuilder.Build")]
    public async Task<IActionResult> UpdateGps(int id, [FromBody] UpdateGpsRequest body)
    {
        body.JobId = id;
        var ok = await jobService.UpdateGpsAsync(body);
        if (ok)
        {
            // Review item 5: the stop point moved, so the drive times changed.
            await runEtaService.RecalculateForJobsAsync([id]);
        }

        return Ok(new { response = ok ? "Success" : "Failed" });
    }

    // PATCH /api/jobs/{id}/stop-kind   body: { stopKind: null | 1 | 2 | 3 }
    // Part 4 right-click "Treat as pickup / delivery / both / auto".
    // null = auto (client derives from coordinates), 1 Delivery, 2 Pickup, 3 Both.
    [HttpPatch("{id:int}/stop-kind")]
    [Authorize(Policy = "RouteBuilder.Build")]
    public async Task<IActionResult> UpdateStopKind(int id, [FromBody] UpdateStopKindRequest body)
    {
        var messageId = Guid.NewGuid();
        Log.Information("({Method} {Path} {MessageId}): {Body}",
            Request.Method, Request.Path, messageId, JsonConvert.SerializeObject(body));

        if (body.StopKind is not null and not (1 or 2 or 3))
        {
            Log.Warning("Response ({MessageId}): invalid StopKind {StopKind}", messageId, body.StopKind);
            return BadRequest(new { response = "Failed", message = "StopKind must be null, 1, 2 or 3." });
        }

        // false only when the job is missing or outside the caller's branches.
        if (!await jobService.UpdateStopKindAsync(id, body.StopKind))
        {
            Log.Information("Response ({MessageId}): job {JobId} not found", messageId, id);
            return NotFound(new { response = "Failed", message = "Job not found." });
        }

        // Review item 5: pickup / delivery / both changes the stops of the run.
        // RecalculateForJobsAsync logs its own failures and never throws.
        await runEtaService.RecalculateForJobsAsync([id]);
        Log.Information("Response ({MessageId}): Success", messageId);
        return Ok(new { response = "Success" });
    }

    // POST /api/jobs/{id}/dock   body: { docked: true | false }
    // Part 5 "Mark on dock" / "Mark not on dock" (tblBulkJob.DockedManualAt/By).
    [HttpPost("{id:int}/dock")]
    [Authorize(Policy = "RouteBuilder.Build")]
    public async Task<IActionResult> SetDocked(int id, [FromBody] SetDockedRequest body)
    {
        var messageId = Guid.NewGuid();
        Log.Information("({Method} {Path} {MessageId}): {Body}",
            Request.Method, Request.Path, messageId, JsonConvert.SerializeObject(body));

        // false only when the job is missing or outside the caller's branches.
        if (!await jobService.SetDockedAsync(id, body.Docked, ResolveStaffName(), TenantNow()))
        {
            Log.Information("Response ({MessageId}): job {JobId} not found", messageId, id);
            return NotFound(new { response = "Failed", message = "Job not found." });
        }

        Log.Information("Response ({MessageId}): Success", messageId);
        return Ok(new { response = "Success" });
    }

    // POST /api/jobs/{id}/customer-confirmed   body: { date: "yyyy-MM-dd" | null }
    // Part 5 "Confirmed with customer" set / clear (tblBulkJob.CustomerConfirmed*).
    [HttpPost("{id:int}/customer-confirmed")]
    [Authorize(Policy = "RouteBuilder.Build")]
    public async Task<IActionResult> SetCustomerConfirmed(int id, [FromBody] SetCustomerConfirmedRequest body)
    {
        var messageId = Guid.NewGuid();
        Log.Information("({Method} {Path} {MessageId}): {Body}",
            Request.Method, Request.Path, messageId, JsonConvert.SerializeObject(body));

        DateTime? date = null;
        if (!string.IsNullOrWhiteSpace(body.Date))
        {
            if (!DateTime.TryParseExact(body.Date, "yyyy-MM-dd", CultureInfo.InvariantCulture,
                    DateTimeStyles.None, out var parsed))
            {
                Log.Warning("Response ({MessageId}): invalid Date {Date}", messageId, body.Date);
                return BadRequest(new { response = "Failed", message = "Date must be yyyy-MM-dd or null." });
            }

            date = parsed;
        }

        // false only when the job is missing or outside the caller's branches.
        if (!await jobService.SetCustomerConfirmedAsync(id, date, ResolveStaffName(), TenantNow()))
        {
            Log.Information("Response ({MessageId}): job {JobId} not found", messageId, id);
            return NotFound(new { response = "Failed", message = "Job not found." });
        }

        Log.Information("Response ({MessageId}): Success", messageId);
        return Ok(new { response = "Success" });
    }

    // Staff display name for the *By audit columns: FirstName + Surname claims,
    // then the identity name, then "unknown" (same order as RouteViewerJobActionService).
    private string ResolveStaffName()
    {
        var first = User.FindFirst("FirstName")?.Value;
        var surname = User.FindFirst("Surname")?.Value;
        var composed = string.Join(" ", new[] { first, surname }.Where(x => !string.IsNullOrWhiteSpace(x)));
        if (!string.IsNullOrWhiteSpace(composed))
        {
            return composed;
        }

        return string.IsNullOrWhiteSpace(User.Identity?.Name) ? "unknown" : User.Identity!.Name!;
    }

    private DateTime TenantNow() =>
        TimeZoneUtility.GetTenantNow(new HttpContextAccessor { HttpContext = HttpContext });

    // POST /api/jobs/bulk-move     body: BulkUpdateRouteDateRequest
    [HttpPost("bulk-move")]
    [Authorize(Policy = "RouteBuilder.Build")]
    public async Task<IActionResult> BulkMove([FromBody] BulkUpdateRouteDateRequest body)
    {
        if (!ModelState.IsValid)
        {
            return HandleInvalidModelState(Guid.NewGuid());
        }

        var result = await jobService.BulkUpdateRouteDateAsync(body);
        // Part 3 (DESIGN 2.5 Move Date): the estimate carries the date, so
        // recalc the runs the moved jobs are on. Failures are logged, not thrown.
        // Nothing moved (every job missing, or the save rolled back): no recalc.
        if (result.Success > 0)
        {
            await runEtaService.RecalculateForJobsAsync(body.JobIds);
        }

        return Ok(new { response = result });
    }

    // POST /api/jobs/void          body: VoidJobsRequest
    [HttpPost("void")]
    [Authorize(Policy = "RouteBuilder.Build")]
    public async Task<IActionResult> Void([FromBody] VoidJobsRequest body)
    {
        if (!ModelState.IsValid)
        {
            return HandleInvalidModelState(Guid.NewGuid());
        }

        var result = await voidJobService.VoidAsync(body);
        return Ok(new { response = result });
    }

    // POST /api/jobs/sync-hd?runDate=
    [HttpPost("sync-hd")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> SyncHd([FromQuery] DateTime runDate)
    {
        var (result, message) = await hdJobSyncService.SyncAsync(runDate);
        return Ok(new { response = new { Result = result, Message = message } });
    }
}
