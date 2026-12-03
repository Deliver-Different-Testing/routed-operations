using System.Text.Json;
using System.Text.Json.Serialization;
using DeliverDifferent.AccessControl.Authorization;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using RoutedOperations.Core.Application.Services.AiAssistant;
using Serilog;

namespace RoutedOperations.API.Controllers;

/// <summary>
/// Auto-mate chat (the AssistantWidget mounted once at the SPA root).
///   GET  /api/assistant/status    - { enabled }: whether the widget shows at all
///   POST /api/assistant/messages  - one turn, streamed as server-sent events
/// Tenant staff only (RouteBuilder.Read): the bot reads every CSP knowledge-base layer
/// (shipped, tenant, client), so network partners, couriers and customers stay out.
/// The tenant is the Hub-cookie CurrentTenantID the policy already requires.
/// </summary>
[ApiController]
[Route("api/assistant")]
[Authorize(Policy = "RouteBuilder.Read")]
[NoFeatureCheck("app-wide help chat, not one module's page; gated to tenant staff by RouteBuilder.Read")]
public class AssistantController(
    IAiAssistantService aiService,
    AnthropicConnection anthropic) : BaseController
{
    public const string ChatRateLimitPolicy = "assistant-chat";

    private static readonly JsonSerializerOptions EventJson = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
    };

    /// <summary>GET /api/assistant/status</summary>
    [HttpGet("status")]
    public IActionResult Status()
    {
        var messageId = Guid.NewGuid();
        Log.Information("({MessageId}) GET /api/assistant/status", messageId);

        var enabled = anthropic.IsConnected;
        Log.Information("({MessageId}) assistant enabled: {Enabled}", messageId, enabled);
        return Ok(new { enabled });
    }

    /// <summary>POST /api/assistant/messages</summary>
    [HttpPost("messages")]
    [EnableRateLimiting(ChatRateLimitPolicy)]
    public async Task Messages([FromBody] AiChatRequest request, CancellationToken ct)
    {
        var messageId = Guid.NewGuid();
        // Counts only: the conversation itself is the user's question text and stays out of the log.
        Log.Information("({MessageId}) POST /api/assistant/messages: {MessageCount} messages, page context {ContextChars} chars",
            messageId, request.Messages?.Count ?? 0, request.PageContext?.Length ?? 0);

        if (request.Messages is null)
        {
            Log.Warning("Response ({MessageId}): 400 no messages", messageId);
            Response.StatusCode = StatusCodes.Status400BadRequest;
            await Response.WriteAsJsonAsync(new { error = "No messages provided", messageId }, ct);
            return;
        }

        var events = 0;
        try
        {
            await using var stream = aiService.ChatStreamAsync(request, ct).GetAsyncEnumerator(ct);
            var hasFirst = await stream.MoveNextAsync();

            // Nothing has been sent yet, so a failure before any output can still be a real HTTP error.
            if (hasFirst && stream.Current is { Type: "error", HttpStatus: { } status } failure)
            {
                Log.Warning("Response ({MessageId}): {Status} {Error}", messageId, status, failure.Error);
                Response.StatusCode = status;
                await Response.WriteAsJsonAsync(new { error = failure.Error, messageId }, ct);
                return;
            }

            Response.ContentType = "text/event-stream";
            Response.Headers.CacheControl = "no-cache";
            Response.Headers.Connection = "keep-alive";
            Response.Headers["X-Accel-Buffering"] = "no";

            for (var more = hasFirst; more; more = await stream.MoveNextAsync())
            {
                events++;
                var json = JsonSerializer.Serialize(stream.Current, EventJson);
                await Response.WriteAsync($"data: {json}\n\n", ct);
                await Response.Body.FlushAsync(ct);
            }

            Log.Information("Response ({MessageId}): streamed {EventCount} events", messageId, events);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            // Client disconnected mid-stream: expected for SSE.
            Log.Information("Response ({MessageId}): client disconnected after {EventCount} events", messageId, events);
        }
    }
}
