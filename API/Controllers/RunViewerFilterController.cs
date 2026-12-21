// Filter-dropdown endpoints for the Route Viewer Home module + Print +
// Linehaul + Scans + CS filter panels. Home fires all 5 on initial load
// (clients + speeds + regions + topup-services + suburbs). Every screen
// refires clients/speeds/regions when the date filter changes; suburbs
// + topup-services stay stable for the session.
//
// Cache candidates in a later perf pass - LookupDto rows are tiny + rarely
// change. Not cached in P1; TenantScopedCache is available if we want to
// layer it in.
using Microsoft.AspNetCore.Authorization;
using DeliverDifferent.AccessControl.Authorization;
using Microsoft.AspNetCore.Mvc;
using RoutedOperations.Core.Application.Services.RouteViewer;

namespace RoutedOperations.API.Controllers;

[ApiController]
[Route("api/runviewer/filters")]
[Authorize(Policy = "RouteViewer.Read")]
// Access Control switch, ANY of the Route Viewer pages that call this:
// Runs, Scan Manager, Print Manager and Linehaul (filter lookups; Mobile has them disabled) (spec step 3b).
[RequireFeature("ro-route-viewer-runs", "ro-scan-manager", "ro-print-manager", "ro-linehaul")]
public class RunViewerFilterController(
    RouteViewerFilterService filterService) : BaseController
{
    /// <summary>
    /// GET /api/runviewer/filters/clients?runDate=
    /// Client dropdown for the filter panel + client scope switcher. The
    /// contact comes from the session, never the query string; older
    /// clients still send multipleClients / contactId and both are ignored.
    /// </summary>
    [HttpGet("clients")]
    public async Task<IActionResult> GetClients([FromQuery] DateTime? runDate)
    {
        var rows = await filterService.GetClientListAsync(runDate);
        return Ok(new { response = rows });
    }

    /// <summary>GET /api/runviewer/filters/speeds?runDate=</summary>
    [HttpGet("speeds")]
    public async Task<IActionResult> GetSpeeds([FromQuery] DateTime? runDate)
    {
        var rows = await filterService.GetSpeedListAsync(runDate);
        return Ok(new { response = rows });
    }

    /// <summary>GET /api/runviewer/filters/regions?runDate=&amp;branchIds=
    /// branchIds narrows to those branches' depots plus depots with no branch; ignored when the
    /// tenant's Branch filter switch is off.</summary>
    [HttpGet("regions")]
    public async Task<IActionResult> GetRegions([FromQuery] DateTime? runDate, [FromQuery] string? branchIds = null)
    {
        var rows = await filterService.GetRegionListAsync(runDate, branchIds);
        return Ok(new { response = rows });
    }

    /// <summary>GET /api/runviewer/filters/branches - Branch dropdown.
    /// Shape: { enabled, response: [{ id, label }] }. Same `response` list as the other lookups, plus
    /// `enabled` (the tenant's RouteViewer.BranchFilter switch) so the screen knows whether to show the
    /// control; disabled always comes with an empty list.
    /// Route Builder shows the same Branch control, so this action also admits ro-route-builder. The action-level
    /// RequireFeature replaces the controller's list for this action only; the other lookups stay Route Viewer only.
    /// RouteViewer.Read (staff or partner) already admits every RouteBuilder.Read caller (tenant staff).</summary>
    [HttpGet("branches")]
    [RequireFeature("ro-route-viewer-runs", "ro-scan-manager", "ro-print-manager", "ro-linehaul", "ro-route-builder")]
    public async Task<IActionResult> GetBranches()
    {
        var (enabled, rows) = await filterService.GetBranchListAsync();
        return Ok(new { enabled, response = rows });
    }

    /// <summary>GET /api/runviewer/filters/suburbs - full suburb list
    /// for the GPS-form Select2 picker.</summary>
    [HttpGet("suburbs")]
    public async Task<IActionResult> GetSuburbs()
    {
        var rows = await filterService.GetSuburbListAsync();
        return Ok(new { response = rows });
    }

    /// <summary>GET /api/runviewer/filters/topup-services - Top Up
    /// service dropdown for the Book Top Up dialog.</summary>
    [HttpGet("topup-services")]
    public async Task<IActionResult> GetTopUpServices()
    {
        var rows = await filterService.GetTopUpListAsync();
        return Ok(new { response = rows });
    }
}
