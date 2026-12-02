// Message Centre REST surface (Run the day -> Message Centre,
// /route-viewer/messages). Texts, emails and DFRNT Voice calls to receivers,
// sent now or scheduled, plus the replies and call transcripts.
//
// RouteViewer.Admin: NP sessions cannot message receivers (the switch's NP
// and Customer ceilings are closed too). Every request and response is
// logged with a MessageId Guid (CLAUDE.md rule 3); message bodies are not
// logged because they carry receivers' names and addresses.
using DeliverDifferent.AccessControl.Authorization;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using RoutedOperations.Core.Application.Dtos.MessageCentre;
using RoutedOperations.Core.Application.Services.MessageCentre;
using RoutedOperations.Core.Application.Services.Np;
using Serilog;

namespace RoutedOperations.API.Controllers;

[ApiController]
[Route("api/message-centre")]
[Authorize(Policy = "RouteViewer.Admin")]
[RequireFeature("ro-message-centre")]
public class MessageCentreController(MessageCentreService service) : BaseController
{
    [HttpGet("capabilities")]
    public Task<IActionResult> Capabilities() => Run("capabilities", () => service.GetCapabilitiesAsync());

    [HttpGet("templates")]
    public Task<IActionResult> Templates() => Run("templates", () => Task.FromResult(service.GetTemplates()));

    [HttpGet("jobs")]
    public Task<IActionResult> Jobs([FromQuery] MessageCentreJobsQuery query) =>
        Run($"jobs date={query.Date:yyyy-MM-dd}", () => service.GetJobsAsync(query));

    [HttpGet("jobs/notifications")]
    public Task<IActionResult> JobNotifications([FromQuery] int jobId, [FromQuery] int bulkJobId, [FromQuery] DateTime? date) =>
        Run($"job-notifications job={jobId} bulk={bulkJobId}",
            () => service.GetJobNotificationsAsync(jobId, bulkJobId, date ?? throw new ArgumentException("Pick a date.")));

    [HttpGet("notifications")]
    public Task<IActionResult> Notifications([FromQuery] DateTime? date) =>
        Run($"notifications date={date:yyyy-MM-dd}",
            () => service.GetNotificationsAsync(date ?? throw new ArgumentException("Pick a date.")));

    [HttpGet("notifications/{id:long}")]
    public Task<IActionResult> Notification(long id) =>
        Run($"notification {id}", async () =>
            await service.GetNotificationAsync(id) ?? throw new ArgumentException("No such message."));

    [HttpPost("notifications")]
    public Task<IActionResult> Send([FromBody] SendNotificationsRequest? request) =>
        Run($"send jobs={request?.Jobs?.Count ?? 0} channels={string.Join(",", request?.Channels ?? new List<string>())} at={request?.ScheduledForLocal ?? "now"}",
            () => service.SendAsync(request ?? throw new ArgumentException("Nothing to send.")));

    [HttpPost("notifications/{id:long}/cancel")]
    public Task<IActionResult> Cancel(long id) =>
        Run($"cancel {id}", async () => new { cancelled = await service.CancelAsync(id) });

    [HttpPost("notifications/{id:long}/outcome")]
    public Task<IActionResult> Outcome(long id, [FromBody] SetOutcomeRequest? request) =>
        Run($"outcome {id}={request?.Outcome}", async () =>
        {
            await service.SetOutcomeAsync(id, (request ?? throw new ArgumentException("Pick an outcome.")).Outcome);
            return "ok";
        });

    // 200 { response: value } / 400 { message, messageId } / 403 for NP scope.
    private async Task<IActionResult> Run<T>(string what, Func<Task<T>> fn)
    {
        var messageId = Guid.NewGuid();
        Log.Information("Request ({MessageId}): MessageCentre {What}", messageId, what);
        try
        {
            var value = await fn();
            Log.Information("Response ({MessageId}): MessageCentre {What} ok", messageId, what);
            return Ok(new { response = value });
        }
        catch (NpLabelScopeException ex)
        {
            Log.Warning("Response ({MessageId}): MessageCentre {What} 403 {Message}", messageId, what, ex.Message);
            return StatusCode(StatusCodes.Status403Forbidden, new { message = ex.Message, messageId });
        }
        catch (ArgumentException ex)
        {
            Log.Warning("Response ({MessageId}): MessageCentre {What} 400 {Message}", messageId, what, ex.Message);
            return BadRequest(new { message = ex.Message, messageId });
        }
    }
}
