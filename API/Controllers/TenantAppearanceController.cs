using DeliverDifferent.AccessControl.Authorization;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using RoutedOperations.Core.Application.Services.Branding;
using Serilog;

namespace RoutedOperations.API.Controllers;

/// <summary>
/// The tenant's Branding, read-only, for every signed-in user (couriers, partners
/// and customers see the themed shell too), so only [Authorize]. Same contract as
/// the configurator's GET api/v1/tenant/appearance: 204 when nothing is set.
/// </summary>
[ApiController]
[Route("api/tenant/appearance")]
[Authorize]
[NoFeatureCheck("every signed-in user renders the themed shell")]
public class TenantAppearanceController(TenantAppearanceService service) : BaseController
{
    /// <summary>GET /api/tenant/appearance</summary>
    [HttpGet]
    public async Task<IActionResult> Get()
    {
        var messageId = Guid.NewGuid();
        Log.Information("({MessageId}) GET /api/tenant/appearance", messageId);

        var appearance = await service.GetAsync();
        Log.Information("({MessageId}) tenant appearance configured: {Configured}", messageId, appearance != null);
        return appearance == null ? NoContent() : Ok(appearance);
    }
}
