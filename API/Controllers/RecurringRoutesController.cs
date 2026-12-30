using Microsoft.AspNetCore.Authorization;
using DeliverDifferent.AccessControl.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.SqlClient;
using RoutedOperations.Core.Application.Dtos.RecurringRoute;
using RoutedOperations.Core.Application.Services.RecurringRoute;
using Serilog;

namespace RoutedOperations.API.Controllers;

/// <summary>
/// Recurring routes module (Stage 2 - C.1'/C.2'/C.3'). Shares the Configurator
/// Route + ZipPolygon + Dispatch_RouteRoster tables rather than creating a
/// parallel set. Route Builder surface + Configurator DF Admin surface stay
/// in sync automatically.
/// </summary>
[ApiController]
[Route("api/recurring-routes")]
[Authorize(Policy = "RouteBuilder.Read")]
// Access Control switch: Recurring Routes owns the routes (Routed Ops switches spec step 3b).
// Actions other pages call declare their own keys below, which replace this one.
[RequireFeature("ro-recurring-routes")]
public class RecurringRoutesController(RecurringRouteService routes) : BaseController
{
    // ─── ROUTES ────────────────────────────────────────────────────────────

    [HttpGet]
    // Also the Roster tab of the Schedules (NEW) detail modal, which Client Overrides also opens.
    [RequireFeature("ro-recurring-routes", "ro-schedules-new", "ro-client-overrides")]
    public async Task<IActionResult> GetAll()
    {
        var list = await routes.GetAllAsync();
        return Ok(new { response = list });
    }

    /// <summary>K6: recent pickup addresses for the final-mile origin box.
    /// Read-only autocomplete; no Admin policy because it exposes nothing the
    /// Run Viewer does not already show.</summary>
    [HttpGet("pickup-address-suggestions")]
    public async Task<IActionResult> GetPickupAddressSuggestions(
        [FromQuery] string? q, [FromQuery] int max = 15)
    {
        var list = await routes.GetPickupAddressSuggestionsAsync(q, Math.Clamp(max, 1, 50));
        return Ok(new { response = list });
    }

    [HttpGet("{id:int}")]
    public async Task<IActionResult> GetOne(int id)
    {
        var r = await routes.GetByIdAsync(id);
        return r is null ? NotFound() : Ok(new { response = r });
    }

    [HttpPost]
    // Polygon Builder creates a route from a drawn polygon.
    [RequireFeature("ro-recurring-routes", "ro-polygon-builder")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> Create([FromBody] UpsertRouteRequest req)
    {
        if (!ModelState.IsValid)
        {
            return HandleInvalidModelState(Guid.NewGuid());
        }

        try
        {
            var created = await routes.CreateAsync(req);
            return Ok(new { response = created });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
    }

    [HttpPut("{id:int}")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> Update(int id, [FromBody] UpsertRouteRequest req)
    {
        if (!ModelState.IsValid)
        {
            return HandleInvalidModelState(Guid.NewGuid());
        }

        try
        {
            // Roster card: a changed default target (or a route switched on or off)
            // changes who should drive the route's jobs, so re-apply the roster.
            // TODO(D6) pausing a route (Active true -> false) re-applies too, built without Steve (review N6).
            // An inactive route resolves to no driver, so every open job the roster put on a driver from
            // tomorrow on is Blanked (courier cleared); hand-assigned jobs are kept. Re-activating fills
            // them again. If Steve wants a pause to leave jobs alone, drop "before.Active != req.Active"
            // from targetChanged below; the jobs then keep the old driver until the next roster change.
            var before = await routes.GetByIdAsync(id);
            var targetChanged = before is not null && (before.DefaultTargetType != req.DefaultTargetType
                || before.DefaultTargetId != req.DefaultTargetId || before.Active != req.Active);
            if (targetChanged)
            {
                await routes.ApplyRosterToJobsAsync(id, adoptOnly: true);
            }

            var updated = await routes.UpdateAsync(id, req);
            if (updated is null)
            {
                return NotFound();
            }

            if (!targetChanged)
            {
                return Ok(new { response = updated });
            }

            // Counts only when jobs could have moved, so the UI reports them only then (review R6).
            var applied = await routes.ApplyRosterToJobsAsync(id);
            return Ok(new { response = updated, jobsUpdated = applied?.JobsUpdated, jobsPending = applied?.JobsPending });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
    }

    /// <summary>
    /// Tote scanning only (schedule drawer, delivery leg): changes the master
    /// booking and delivery mode of a final-mile route and nothing else on it
    /// but UpdatedAt / UpdatedBy. The full PUT replaces the whole route, so the
    /// drawer cannot use it without risking someone else's route edit.
    ///
    /// No roster re-apply: the PUT does that only when the default target or
    /// Active changes, and this action changes neither, so there are no
    /// jobsUpdated / jobsPending counts to report.
    ///
    /// 400 for a first-mile route or a linehaul master, 409 when the route's
    /// master is no longer the one the caller saw, 404 for no route.
    /// </summary>
    [HttpPut("{id:int}/master-booking")]
    // Only the route owners' switch: the schedule drawer calls this, but a user
    // without Recurring Routes sees the state read-only there.
    [RequireFeature("ro-recurring-routes")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> SetMasterBooking(int id, [FromBody] SetRouteMasterBookingRequest req)
    {
        var messageId = Guid.NewGuid();
        if (!ModelState.IsValid)
        {
            return HandleInvalidModelState(messageId);
        }

        Log.Information("({Method} {Path})({MessageId}) expected={Expected} master={Master} mode={Mode}",
            Request.Method, Request.Path, messageId, req.ExpectedMasterBookingId, req.MasterBookingId, req.FinalMileDeliveryMode);
        try
        {
            var updated = await routes.SetMasterBookingAsync(id, req);
            if (updated is null)
            {
                Log.Warning("Response ({MessageId}): route {Id} not found", messageId, id);
                return NotFound();
            }

            Log.Information("Response ({MessageId}): route {Id} master={Master} mode={Mode}",
                messageId, id, updated.MasterBookingId, updated.FinalMileDeliveryMode);
            return Ok(new { response = updated });
        }
        catch (RouteMasterChangedException ex)
        {
            Log.Warning("Response ({MessageId}): {Message}", messageId, ex.Message);
            return Conflict(new { message = ex.Message });
        }
        catch (InvalidOperationException ex)
        {
            Log.Warning("Response ({MessageId}): {Message}", messageId, ex.Message);
            return BadRequest(new { message = ex.Message });
        }
    }

    [HttpPost("{sourceRouteId:int}/copy")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> Copy(int sourceRouteId, [FromBody] CopyRouteRequest req)
    {
        var copy = await routes.CopyAsync(sourceRouteId, req);
        return copy is null ? NotFound() : Ok(new { response = copy });
    }

    [HttpDelete("{id:int}")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> Delete(int id)
    {
        var ok = await routes.SoftDeleteAsync(id);
        return ok ? Ok(new { response = "Deactivated" }) : NotFound();
    }

    /// <summary>
    /// Remove a route permanently. Only for one that was never used.
    /// Returns 409 naming every reference when it is in use, rather than
    /// cascading (Steve, 22 Oct). Deactivation stays on DELETE /{id}.
    /// </summary>
    [HttpDelete("{id:int}/hard")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> HardDelete(int id)
    {
        try
        {
            var ok = await routes.HardDeleteAsync(id);
            return ok ? Ok(new { response = "Deleted" }) : NotFound();
        }
        catch (InvalidOperationException ex)
        {
            return Conflict(new { message = ex.Message });
        }
    }

    // Live recurring bookings bound to this route. Read-only drill-down for
    // the "Bookings on this route (N)" collapsible section in the edit modal.
    [HttpGet("{routeId:int}/bookings")]
    public async Task<IActionResult> GetBookings(int routeId)
    {
        var list = await routes.GetBookingsAsync(routeId);
        return Ok(new { response = list });
    }

    // Bookings the final-mile master picker can offer, searched by text.
    // Mirrors /api/recurring-linehaul-runs/{id}/linkable-bookings; the route
    // twin exists because a master has to be FOUND before it carries a RouteId,
    // so the read-only /bookings list above cannot feed the picker.
    [HttpGet("{routeId:int}/linkable-bookings")]
    public async Task<IActionResult> GetLinkableBookings(int routeId, [FromQuery] string? q)
    {
        var list = await routes.SearchLinkableBookingsAsync(routeId, q);
        return Ok(new { response = list });
    }

    // Live materialised jobs on this route (Mapped Stops drill-down list).
    // Same shape as /api/recurring-linehaul-runs/{id}/jobs so the frontend
    // reuses the MappedStopsDrilldown component.
    [HttpGet("{routeId:int}/jobs")]
    public async Task<IActionResult> GetMappedStops(int routeId)
    {
        var list = await routes.GetMappedStopsAsync(routeId);
        return Ok(new { response = list });
    }

    // ─── ROSTER ────────────────────────────────────────────────────────────

    [HttpGet("{routeId:int}/roster")]
    // Also the Roster tab of the Schedules (NEW) detail modal, which Client Overrides also opens.
    [RequireFeature("ro-recurring-routes", "ro-schedules-new", "ro-client-overrides")]
    public async Task<IActionResult> GetRoster(int routeId, [FromQuery] bool includeInactive = false)
    {
        var list = await routes.GetRosterAsync(routeId, includeInactive);
        return Ok(new { response = list });
    }

    [HttpPost("{routeId:int}/roster")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> AddRoster(int routeId, [FromBody] UpsertRouteRosterRequest req)
    {
        if (!ModelState.IsValid)
        {
            return HandleInvalidModelState(Guid.NewGuid());
        }

        try
        {
            // Roster card: the first call only records the jobs already on the old
            // roster driver (adoptOnly, no job changes), so the second one can
            // re-point them.
            await routes.ApplyRosterToJobsAsync(routeId, adoptOnly: true);
            var entry = await routes.AddRosterAsync(routeId, req);
            if (entry is null)
            {
                return NotFound();
            }

            var applied = await routes.ApplyRosterToJobsAsync(routeId);
            return Ok(new { response = entry, jobsUpdated = applied?.JobsUpdated, jobsPending = applied?.JobsPending });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
    }

    [HttpDelete("{routeId:int}/roster/{rosterId:int}")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> DeleteRoster(int routeId, int rosterId)
    {
        await routes.ApplyRosterToJobsAsync(routeId, adoptOnly: true);
        var ok = await routes.DeleteRosterAsync(routeId, rosterId);
        if (!ok)
        {
            return NotFound();
        }

        var applied = await routes.ApplyRosterToJobsAsync(routeId);
        return Ok(new { response = "Deactivated", jobsUpdated = applied?.JobsUpdated, jobsPending = applied?.JobsPending });
    }

    // ─── LOOKUPS ───────────────────────────────────────────────────────────

    /// <summary>
    /// GET /api/recurring-routes/coverage/lookup?q= - one typeahead over both
    /// postcodes and custom polygons (polygons spec part 1). Replaces the
    /// modal's split "Postal Codes" box plus read-only "Coverage polygons"
    /// list, which were two inputs for the same question.
    /// </summary>
    [HttpGet("coverage/lookup")]
    public async Task<IActionResult> SearchCoverage([FromQuery] string q, [FromQuery] int max = 25)
    {
        var list = await routes.SearchCoverageAsync(q, max);
        return Ok(new { response = list });
    }

    [HttpGet("zipcodes/search")]
    // Only Polygon Builder searches zipcodes.
    [RequireFeature("ro-polygon-builder")]
    public async Task<IActionResult> SearchZipcodes([FromQuery] string q, [FromQuery] int max = 25)
    {
        var list = await routes.SearchZipcodesAsync(q, max);
        return Ok(new { response = list });
    }

    /// <summary>
    /// Returns every zip's identity + centroid so the Polygon Builder can
    /// render a full-tenant marker layer client-side. Response is cached
    /// for the browser session; per-zip WKT still fetched on demand via
    /// the shapes endpoint below.
    /// </summary>
    [HttpGet("zipcodes/centroids")]
    [RequireFeature("ro-recurring-routes", "ro-polygon-builder")]
    public async Task<IActionResult> GetAllZipcodeCentroids()
    {
        var list = await routes.GetAllZipcodeCentroidsAsync();
        return Ok(new { response = list });
    }

    [HttpPost("zipcodes/shapes")]
    // ScheduleCoverageMap on both schedule editors, Polygon Builder and Recurring Routes.
    [RequireFeature("ro-recurring-routes", "ro-polygon-builder", "ro-schedules", "ro-schedules-new", "ro-client-overrides")]
    public async Task<IActionResult> GetPolygonShapes([FromBody] List<int>? zipPolygonIds)
    {
        var list = await routes.GetPolygonShapesAsync(zipPolygonIds ?? []);
        return Ok(new { response = list });
    }

    [HttpGet("assignable-targets")]
    [RequireFeature("ro-recurring-routes", "ro-polygon-builder")]
    public async Task<IActionResult> GetAssignableTargets()
    {
        var res = await routes.GetAssignableTargetsAsync();
        return Ok(new { response = res });
    }

    [HttpGet("schedules/lookup")]
    [RequireFeature("ro-recurring-routes", "ro-polygon-builder")]
    public async Task<IActionResult> GetSchedulesLookup()
    {
        var list = await routes.GetSchedulesLookupAsync();
        return Ok(new { response = list });
    }

    /// <summary>
    /// POST /api/recurring-routes/schedules/coverage-match - which live
    /// schedules share at least one postcode with the route's (usually
    /// unsaved) coverage at their delivery end (final-mile route setup spec
    /// 4.2). Same features and scope as the lookup above, whose rows it
    /// filters.
    ///
    /// Any SQL failure (function not installed yet, missing grant for the
    /// app login) gets a 500 ProblemDetails carrying the MessageId; the editor
    /// then shows the full list with a muted note rather than failing.
    /// </summary>
    [HttpPost("schedules/coverage-match")]
    [RequireFeature("ro-recurring-routes", "ro-polygon-builder")]
    public async Task<IActionResult> MatchScheduleCoverage([FromBody] CoverageMatchRequest req)
    {
        var messageId = Guid.NewGuid();
        if (!ModelState.IsValid)
        {
            return HandleInvalidModelState(messageId);
        }

        Log.Information("({Method} {Path})({MessageId}) direction={Direction} zips={Zips} polygons={Polygons}",
            Request.Method, Request.Path, messageId, req.Direction,
            req.ZipPolygonIds?.Count ?? 0, req.BulkPolygonIds?.Count ?? 0);
        try
        {
            var res = await routes.MatchScheduleCoverageAsync(req);
            Log.Information("Response ({MessageId}): routePostcodeCount={Count} rows={Rows}",
                messageId, res.RoutePostcodeCount, res.Rows.Count);
            return Ok(new { response = res });
        }
        catch (SqlException ex)
        {
            // 208 = function not installed on this tenant yet, 229 = no SELECT
            // grant for the app login; any SQL failure gets the same answer so
            // the editor falls back to the full list without a raw stack trace.
            Log.Error(ex, "Response ({MessageId}): schedule coverage query failed (SQL error {Number})", messageId, ex.Number);
            return Problem(
                title: "Coverage filter unavailable",
                detail: $"The schedule coverage query failed on this tenant. MessageId {messageId}.",
                statusCode: StatusCodes.Status500InternalServerError);
        }
    }
}
