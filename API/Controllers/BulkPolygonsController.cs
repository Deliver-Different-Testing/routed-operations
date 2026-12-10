using System.Security.Claims;
using DeliverDifferent.AccessControl.Authorization;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using RoutedOperations.Core.Application.Dtos.BulkPolygon;
using RoutedOperations.Core.Application.Services.BulkPolygon;

namespace RoutedOperations.API.Controllers;

/// <summary>
/// Operator-drawn coverage polygons (Stage 3 - Polygon Builder).
/// Storage: dbo.tblBulkRunPolygon + dbo.tblBulkRunPolygonPoint per Steve's
/// spec KEVIN-ZIP-POLYGON-TO-CUSTOM-COVERAGE-FLOW-2026-07-29. Participate
/// in prebook auto-assign via the point-in-polygon fallback in
/// UTL_stpRouteAutoAssign_ResolveOneSide when the zip-first pass returns
/// no candidates and the booking carries pickup coords.
/// </summary>
[ApiController]
[Route("api/bulk-polygons")]
[Authorize(Policy = "RouteBuilder.Read")]
// Access Control switch: Polygon Builder owns the polygons (Routed Ops switches spec step 3b).
// Actions other pages call declare their own keys below, which replace this one.
[RequireFeature("ro-polygon-builder")]
public class BulkPolygonsController(BulkPolygonService svc) : BaseController
{
    /// <summary>
    /// GET /api/bulk-polygons?app=SCHEDULES&amp;app=ROUTES - active polygons tagged with ANY
    /// listed app (tblBulkRunPolygonApp, perimeter spec 4.3). No app = every polygon, which is
    /// what the Builder uses. An unknown code is a 400.
    /// </summary>
    [HttpGet]
    // polygon pickers on both schedule editors and Bind Polygons.
    [RequireFeature("ro-polygon-builder", "ro-schedules", "ro-schedules-new", "ro-client-overrides")]
    public async Task<IActionResult> GetAll([FromQuery(Name = "app")] string[]? app = null)
    {
        try
        {
            var list = await svc.GetAllAsync(app);
            return Ok(new { response = list });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
    }

    [HttpGet("{id:int}")]
    // Only Recurring Routes reads a single polygon.
    [RequireFeature("ro-recurring-routes")]
    public async Task<IActionResult> GetOne(int id)
    {
        var row = await svc.GetByIdAsync(id);
        return row is null ? NotFound() : Ok(new { response = row });
    }

    [HttpPost]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> Create([FromBody] CreateBulkPolygonRequest req)
    {
        if (!ModelState.IsValid)
        {
            return HandleInvalidModelState(Guid.NewGuid());
        }

        try
        {
            var created = await svc.CreateAsync(req);
            return Ok(new { response = created });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
    }

    [HttpPut("{id:int}/shape")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> UpdateShape(int id, [FromBody] UpdateBulkPolygonShapeRequest req)
    {
        if (!ModelState.IsValid)
        {
            return HandleInvalidModelState(Guid.NewGuid());
        }

        try
        {
            var updated = await svc.UpdateShapeAsync(id, req);
            return updated is null ? NotFound() : Ok(new { response = updated });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
    }

    [HttpPut("{id:int}")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> UpdateMeta(int id, [FromBody] UpdateBulkPolygonMetaRequest req)
    {
        if (!ModelState.IsValid)
        {
            return HandleInvalidModelState(Guid.NewGuid());
        }

        try
        {
            var updated = await svc.UpdateMetaAsync(id, req);
            return updated is null ? NotFound() : Ok(new { response = updated });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
    }

    /// <summary>
    /// PUT /api/bulk-polygons/apps - the Builder's bulk "Used by: Set..." (spec 4.4.2). Adds then
    /// removes apps on every listed active polygon. PerimeterChanged in the result tells the UI
    /// a City boundary was set or unset.
    /// </summary>
    [HttpPut("apps")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> SetAppsBulk([FromBody] BulkPolygonAppsBulkRequest req)
    {
        if (!ModelState.IsValid)
        {
            return HandleInvalidModelState(Guid.NewGuid());
        }

        try
        {
            var result = await svc.SetAppsBulkAsync(req);
            return Ok(new { response = result });
        }
        catch (InvalidOperationException ex)
        {
            return BadRequest(new { message = ex.Message });
        }
    }

    /// <summary>
    /// POST /api/bulk-polygons/{polygonId}/zones - place this shape in a zone
    /// of a zone group (custom-polygons spec 3.1 / 3.2).
    ///
    /// Shapes in different zones of the same group may touch (share an edge,
    /// a corner, or a snapped T-junction). Refused with 400, naming the
    /// clashing shape, its zone and the shared area, only when the shared
    /// AREA with a shape already in a different zone of the same group is
    /// above both limits: 500 m² and 0.5% of the smaller shape (shared-border
    /// spec 3.1). A point on a shared line, or in a sliver under the limits,
    /// resolves to one zone per group, the lower zone when both shapes claim
    /// it (spec 3.2).
    /// </summary>
    [HttpPost("{polygonId:int}/zones")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> AddToZone(int polygonId, [FromBody] BulkPolygonAddToZoneRequest body)
    {
        try
        {
            var actor = User?.FindFirstValue(ClaimTypes.Name) ?? "unknown";
            var row = await svc.AddToZoneAsync(polygonId, body.PostcodeGroupId, body.Zone, actor);
            return Ok(new { response = row });
        }
        catch (InvalidOperationException e)
        {
            return BadRequest(new { message = e.Message });
        }
    }

    /// <summary>
    /// DELETE /api/bulk-polygons/zones/{membershipId} - take the shape out of
    /// that zone group.
    /// </summary>
    [HttpDelete("zones/{membershipId:int}")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> RemoveFromZone(int membershipId)
    {
        var ok = await svc.RemoveFromZoneAsync(membershipId);
        return ok ? Ok(new { response = "Removed" }) : NotFound();
    }

    /// <summary>Re-run the postcode overlay for every active polygon
    /// (backfills BulkRunPolygonZip.IsFull / OverlapPct and sliver rows).
    /// Idempotent.</summary>
    [HttpPost("refresh-overlays")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> RefreshOverlays()
    {
        var count = await svc.RefreshAllOverlaysAsync();
        return Ok(new { response = "Refreshed", polygons = count });
    }

    [HttpDelete("{id:int}")]
    [Authorize(Policy = "RouteBuilder.Admin")]
    public async Task<IActionResult> Delete(int id)
    {
        var ok = await svc.SoftDeleteAsync(id);
        return ok ? Ok(new { response = "Deactivated" }) : NotFound();
    }
}
