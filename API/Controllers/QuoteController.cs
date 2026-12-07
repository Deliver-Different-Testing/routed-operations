using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using DeliverDifferent.AccessControl.Authorization;
using Microsoft.AspNetCore.Mvc;
using RoutedOperations.Core.Application.Dtos.Quote;
using RoutedOperations.Core.Application.Services.Quote;

namespace RoutedOperations.API.Controllers;

/// <summary>
/// Quoting module (Stage 2 - C.3). Upload shadow jobs, run pricing
/// simulations, tear down when done. All operations scoped by QuoteSetCode
/// so multiple concurrent quote scenarios don't collide.
/// </summary>
[ApiController]
[Route("api/quote")]
[Authorize(Policy = "RouteBuilder.Quote")]
// Access Control switch: Quoting (Routed Ops switches spec step 3b).
[RequireFeature("ro-quoting")]
public class QuoteController(QuoteService quote, QuotePricingService pricing) : BaseController
{
    [HttpGet("sets")]
    public async Task<IActionResult> GetSets()
    {
        var sets = await quote.GetSetsAsync();
        return Ok(new { response = sets });
    }

    [HttpPost("upload")]
    public async Task<IActionResult> Upload([FromBody] QuoteUploadRequest req)
    {
        if (!ModelState.IsValid)
        {
            return HandleInvalidModelState(Guid.NewGuid());
        }

        if (string.IsNullOrWhiteSpace(req.QuoteSetCode))
        {
            return BadRequest(new { message = "QuoteSetCode is required" });
        }

        var problem = await quote.ValidateUploadAsync(req);
        if (problem != null)
        {
            return BadRequest(new { message = problem });
        }

        var result = await quote.UploadAsync(req);
        return Ok(new { response = result });
    }

    [HttpPost("simulate")]
    public async Task<IActionResult> Simulate([FromBody] QuoteSimulateRequest req)
    {
        if (!ModelState.IsValid)
        {
            return HandleInvalidModelState(Guid.NewGuid());
        }

        var result = await quote.SimulateAsync(req);
        return Ok(new { response = result });
    }

    /// <summary>
    /// Start pricing every job in a set through the DFRNT API /rates for one
    /// customer, service and vehicle. Returns 202 at once; the page polls
    /// GET sets/{code}/jobs for progress and results.
    /// </summary>
    [HttpPost("price")]
    public async Task<IActionResult> Price([FromBody] QuotePriceRequest req)
    {
        if (!ModelState.IsValid)
        {
            return HandleInvalidModelState(Guid.NewGuid());
        }

        var caller = new QuotePriceCaller(
            int.TryParse(User.FindFirstValue("ContactID"), out var contactId) ? contactId : 0,
            User.FindFirstValue(ClaimTypes.Name) ?? "",
            User.FindFirstValue("CurrentTenantID") ?? "",
            User.FindFirstValue("Connection") ?? "",
            User.FindFirstValue("TimeZone") ?? "",
            User.FindFirstValue("TenantCode") ?? "",
            (User.FindFirstValue("CountryCode") ?? "").ToUpperInvariant());

        var outcome = await pricing.StartAsync(req, caller);
        if (outcome.Started == null)
        {
            return BadRequest(new { message = outcome.Error });
        }

        return Accepted(new { response = outcome.Started });
    }

    [HttpGet("sets/{quoteSetCode}/jobs")]
    public async Task<IActionResult> GetJobs(string quoteSetCode)
    {
        var results = await pricing.GetResultsAsync(quoteSetCode);
        return Ok(new { response = results });
    }

    [HttpDelete("sets/{quoteSetCode}")]
    public async Task<IActionResult> DeleteSet(string quoteSetCode)
    {
        var deleted = await quote.DeleteSetAsync(quoteSetCode);
        return Ok(new { response = new { quoteSetCode, deleted } });
    }
}
