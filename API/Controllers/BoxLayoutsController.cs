using System.Security.Claims;
using DeliverDifferent.AccessControl.Authorization;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using RoutedOperations.Core.Application.Dtos.Common;
using RoutedOperations.Core.Application.Services.BoxLayout;
using Serilog;

namespace RoutedOperations.API.Controllers;

public record SaveBoxLayoutsRequest(string Page, List<BoxLayoutDto> Layouts);

/// <summary>
/// The signed-in person's saved panel layouts, per page. The person comes from
/// the ContactID claim, never from the request, so nobody can read or replace
/// another person's layouts. A layout is a personal preference, so any signed-in
/// person may keep their own; no Access Control switch applies.
/// </summary>
[ApiController]
[Route("api/box-layouts")]
[Authorize]
[NoFeatureCheck("a personal layout preference for any page, read and written only for the signed-in person")]
public class BoxLayoutsController(BoxLayoutService svc) : BaseController
{
    private int GetCurrentContactId() =>
        int.TryParse(User?.FindFirstValue("ContactID"), out var id) ? id : 0;

    [HttpGet]
    public async Task<IActionResult> Get([FromQuery] string page)
    {
        var messageId = Guid.NewGuid();
        var contactId = GetCurrentContactId();
        Log.Information("({Method} {Path})({ContactId})({MessageId}) page={Page}", Request.Method, Request.Path, contactId, messageId, page);
        if (contactId <= 0 || string.IsNullOrWhiteSpace(page))
        {
            return BadRequest(new { messageId, error = "Page is required." });
        }

        var layouts = await svc.GetAsync(contactId, page);
        Log.Information("Response ({MessageId})({ContactId}): {Count} layouts", messageId, contactId, layouts.Count);
        return Ok(layouts);
    }

    [HttpPut]
    public async Task<IActionResult> Save([FromBody] SaveBoxLayoutsRequest request)
    {
        var messageId = Guid.NewGuid();
        var contactId = GetCurrentContactId();
        Log.Information("({Method} {Path})({ContactId})({MessageId}) page={Page} layouts={Count}",
            Request.Method, Request.Path, contactId, messageId, request.Page, request.Layouts?.Count);

        var refusal = await svc.SaveAsync(contactId, request.Page, request.Layouts ?? []);
        var response = new BaseResponse(messageId) { Success = refusal == null };
        if (refusal != null)
        {
            response.Messages.Add(new MessageDto { Message = refusal });
        }

        return HandleResponse(response);
    }
}
