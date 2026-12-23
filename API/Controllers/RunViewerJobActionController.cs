// Route Viewer job-action REST surface. All job-status mutations
// (activate / pickup / missing / complete / lmc / release / transfer /
// send-sms / cancel / move-back / add-note) live here so
// RunViewerJobController stays a pure read surface.
//
// URL scheme: `/api/runviewer/jobs/{action}` (POST). Bodies map 1:1
// with JobActionRequests.cs. Every write is `RouteViewer.Admin`
// policy - NP-scoped operators cannot mutate jobs through this
// controller (NP has its own courier-scoped action surface on the
// existing AssignmentController).
using Microsoft.AspNetCore.Authorization;
using DeliverDifferent.AccessControl.Authorization;
using Microsoft.AspNetCore.Mvc;
using RoutedOperations.Core.Application.Dtos.RouteViewer;
using RoutedOperations.Core.Application.Services.Np;
using RoutedOperations.Core.Application.Services.RouteViewer;
using RoutedOperations.Core.Application.Services.Run;

namespace RoutedOperations.API.Controllers;

[ApiController]
[Route("api/runviewer/jobs")]
[Authorize(Policy = "RouteViewer.Admin")]
// Access Control switch, ANY of the Route Viewer pages that call this:
// Runs, Print Manager, Mobile, Customer Services and Linehaul (job actions, text fields, GPS) (spec step 3b).
[RequireFeature("ro-route-viewer-runs", "ro-print-manager", "ro-mobile", "ro-customer-services", "ro-linehaul")]
public class RunViewerJobActionController(
    RouteViewerJobActionService actions,
    RunEtaService runEtaService) : BaseController
{
    [HttpPost("activate")]
    public Task<IActionResult> Activate([FromBody] JobActionRequest r) =>
        Run(() => actions.ActivateAsync(r.JobId));

    [HttpPost("pickup")]
    public Task<IActionResult> Pickup([FromBody] JobActionRequest r) =>
        Run(() => actions.PickupAsync(r.JobId));

    [HttpPost("missing")]
    public Task<IActionResult> Missing([FromBody] JobActionRequest r) =>
        Run(() => actions.MissingAsync(r.JobId));

    [HttpPost("complete")]
    public Task<IActionResult> Complete([FromBody] CompleteJobRequest r) =>
        Run(() => actions.CompleteAsync(r.JobId, r.PodName, r.CompletedTime));

    // #320: close a Missing job as Undeliverable. 200 { response: { updated } };
    // updated false = the job was no longer Missing and nothing changed.
    [HttpPost("mark-lost")]
    public Task<IActionResult> MarkLost([FromBody] JobActionRequest r) =>
        Run(async () => new { updated = await actions.MarkLostAsync(r.JobId) });

    [HttpPost("lmc")]
    public Task<IActionResult> Lmc([FromBody] LmcJobRequest r) =>
        Run(() => actions.LmcAsync(r.JobId, r.BulkJobId, r.FromCourierCode));

    [HttpPost("release")]
    public Task<IActionResult> Release([FromBody] JobActionRequest r) =>
        Run(() => actions.ReleaseAsync(r.JobId));

    [HttpPost("transfer-courier")]
    public Task<IActionResult> TransferCourier([FromBody] TransferJobRequest r) =>
        Run(() => actions.TransferJobAsync(r.JobId, r.FromCourierCode, r.ToCourierCode));

    [HttpPost("send-sms")]
    public Task<IActionResult> SendSms([FromBody] SendSmsRequest r) =>
        Run(() => actions.SendSmsAsync(r.JobId, r.Mobile, r.Message));

    [HttpPost("send-sms-run")]
    public Task<IActionResult> SendSmsRun([FromBody] SendSmsRunRequest r) =>
        Run(() => actions.SendSmsToRunAsync(r.RunId, r.Message));

    [HttpPost("cancel")]
    public Task<IActionResult> Cancel([FromBody] BulkJobActionRequest r) =>
        Run(() => actions.CancelJobsAsync(r.BulkJobIds));

    [HttpPost("move-back-to-runbuilder")]
    public Task<IActionResult> MoveBack([FromBody] MoveJobsBackToRunBuilderRequest r) =>
        Run(() => actions.MoveJobsBackToRunBuilderAsync(r.BulkJobIds, r.NewDateTime, r.NewSpeed, r.Void));

    [HttpPost("add-note")]
    public Task<IActionResult> AddJobNote([FromBody] AddJobNoteRequest r) =>
        Run(() => actions.AddJobNoteAsync(r.JobId, r.Notes));

    [HttpPost("add-bulk-note")]
    public Task<IActionResult> AddBulkNote([FromBody] AddBulkJobNoteRequest r) =>
        Run(() => actions.AddBulkJobNoteAsync(r.BulkJobId, r.Notes));

    /// <summary>Click-to-edit patch for text-field surface on the
    /// Detail pane. Body is a partial - server preserves unmentioned
    /// fields. See UpdateTextFieldsAsync for the SP round-trip.</summary>
    [HttpPost("{bulkJobId:int}/text-fields")]
    public Task<IActionResult> UpdateTextFields(int bulkJobId, [FromBody] UpdateJobTextFieldsRequest r) =>
        Run(async () =>
        {
            await actions.UpdateTextFieldsAsync(bulkJobId, r);
            if (r.Quantity is not (null or 0))
            {
                // A service's delivery minutes can be per piece, so the count
                // moves the run's estimates. Never throws; the save stands.
                await runEtaService.RecalculateForJobAndLegsAsync(bulkJobId);
            }
        });

    /// <summary>Update pickup OR delivery address + lat/lng. Body's
    /// `leg` field ("pickup" | "delivery") selects the target SP.</summary>
    [HttpPost("gps")]
    public Task<IActionResult> UpdateGps([FromBody] UpdateJobGpsRequest r) =>
        Run(() => actions.UpdateGpsAsync(r));

    // Shared try/catch wrapper - every action returns 200 { response:
    // "ok" } on success + 403 NpLabelScopeException / 400 on validation
    // failure. Keeps each endpoint one line.
    private Task<IActionResult> Run(Func<Task> fn) =>
        Run<object>(async () => { await fn(); return "ok"; });

    // Same, for an action that answers with a value: 200 { response: value }.
    private async Task<IActionResult> Run<T>(Func<Task<T>> fn)
    {
        try
        {
            return Ok(new { response = await fn() });
        }
        catch (NpLabelScopeException ex)
        {
            return StatusCode(StatusCodes.Status403Forbidden, new { message = ex.Message });
        }
        catch (ArgumentException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
    }
}
