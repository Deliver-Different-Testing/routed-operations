using System.Security.Claims;
using DeliverDifferent.AccessControl.Authorization;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using RoutedOperations.Core.Application.Services.ChainPicture;

namespace RoutedOperations.API.Controllers;

public record SaveChainPicturePreferenceRequest(bool Enabled);

/// <summary>
/// The signed-in person's own switch for the route picture above the schedule editor. The person comes from
/// the ContactID claim, never from the request. A personal preference, so no Access Control switch applies.
/// </summary>
[ApiController]
[Route("api/chain-picture-preference")]
[Authorize]
[NoFeatureCheck("a personal display preference, read and written only for the signed-in person")]
public class ChainPicturePreferenceController(ChainPicturePreferenceService svc) : BaseController
{
    private int GetCurrentContactId() =>
        int.TryParse(User?.FindFirstValue("ContactID"), out var id) ? id : 0;

    [HttpGet]
    public async Task<IActionResult> Get()
    {
        var contactId = GetCurrentContactId();
        if (contactId <= 0)
        {
            return BadRequest(new { error = "No signed-in contact." });
        }

        return Ok(new { enabled = await svc.GetAsync(contactId) });
    }

    [HttpPut]
    public async Task<IActionResult> Save([FromBody] SaveChainPicturePreferenceRequest request)
    {
        var contactId = GetCurrentContactId();
        if (contactId <= 0)
        {
            return BadRequest(new { error = "No signed-in contact." });
        }

        return await svc.SetAsync(contactId, request.Enabled)
            ? Ok()
            : BadRequest(new { error = "Your account has no staff record, so it can't keep this setting." });
    }
}
