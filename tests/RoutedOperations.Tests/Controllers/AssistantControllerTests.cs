using System.Reflection;
using System.Runtime.CompilerServices;
using System.Security.Claims;
using System.Text;
using System.Text.Json;
using DeliverDifferent.AccessControl.Authorization;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.Extensions.DependencyInjection;
using RoutedOperations.API.Controllers;
using RoutedOperations.Core.Application.Services.AiAssistant;

namespace RoutedOperations.Tests.Controllers;

/// <summary>
/// Auto-mate reads every CSP knowledge-base layer, so the chat is staff-only: pins the
/// controller to the policy that keeps partners, couriers and customers out, the status
/// flag to whether Claude is connected, and the wire shape the widget parses.
/// </summary>
public class AssistantControllerTests
{
    [Fact]
    public void Controller_IsTenantStaffOnly_AndOptsOutOfFeatureSwitchesOnPurpose()
    {
        var type = typeof(AssistantController);

        Assert.Equal("RouteBuilder.Read", type.GetCustomAttribute<AuthorizeAttribute>()?.Policy);
        Assert.NotNull(type.GetCustomAttribute<NoFeatureCheckAttribute>());
    }

    [Fact]
    public void Messages_IsRateLimited()
    {
        var attr = typeof(AssistantController).GetMethod(nameof(AssistantController.Messages))!
            .GetCustomAttribute<EnableRateLimitingAttribute>();

        Assert.Equal(AssistantController.ChatRateLimitPolicy, attr?.PolicyName);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void Status_IsEnabled_OnlyWhenClaudeIsConnected(bool expected)
    {
        var client = expected ? new Anthropic.AnthropicClient { ApiKey = "sk-test" } : null;
        var controller = NewController(Substitute.For<IAiAssistantService>(), new AnthropicConnection(client));

        var result = Assert.IsType<OkObjectResult>(controller.Status());

        Assert.Equal(expected, (bool)result.Value!.GetType().GetProperty("enabled")!.GetValue(result.Value)!);
    }

    [Fact]
    public async Task Messages_AnErrorBeforeAnyOutput_IsARealHttpError()
    {
        var service = ServiceReturning(new AiAssistantStreamEvent { Type = "error", Error = "Busy.", HttpStatus = 429 });
        var (controller, http) = NewControllerWithHttp(service);

        await controller.Messages(new AiChatRequest(), CancellationToken.None);

        Assert.Equal(429, http.Response.StatusCode);
        Assert.Equal("Busy.", ReadBody(http).GetProperty("error").GetString());
    }

    [Fact]
    public async Task Messages_StreamsEventsAsCamelCaseFrames_WithoutNullsOrTheHttpStatus()
    {
        var service = ServiceReturning(
            new AiAssistantStreamEvent { Type = "status", Text = "searching_kb" },
            new AiAssistantStreamEvent { Type = "text_delta", Text = "Hi" },
            new AiAssistantStreamEvent { Type = "error", Error = "Mid-stream failure", HttpStatus = 502 });
        var (controller, http) = NewControllerWithHttp(service);

        await controller.Messages(new AiChatRequest(), CancellationToken.None);

        Assert.Equal("text/event-stream", http.Response.ContentType);
        Assert.Equal("no", http.Response.Headers["X-Accel-Buffering"].ToString());
        var frames = Encoding.UTF8.GetString(((MemoryStream)http.Response.Body).ToArray())
            .Split("\n\n", StringSplitOptions.RemoveEmptyEntries);
        Assert.Equal(
            [
                "data: {\"type\":\"status\",\"text\":\"searching_kb\"}",
                "data: {\"type\":\"text_delta\",\"text\":\"Hi\"}",
                "data: {\"type\":\"error\",\"error\":\"Mid-stream failure\"}"
            ],
            frames);
    }

    [Fact]
    public void RateLimitKey_CarriesTenantAndUser_SoTenantsDoNotShareAnAllowance()
    {
        Assert.Equal("7:42", AssistantRateLimit.PartitionKey(User("7", "42")));
        Assert.NotEqual(AssistantRateLimit.PartitionKey(User("7", "42")), AssistantRateLimit.PartitionKey(User("8", "42")));
        Assert.Equal("no-tenant:anonymous", AssistantRateLimit.PartitionKey(new ClaimsPrincipal(new ClaimsIdentity())));
        return;

        static ClaimsPrincipal User(string tenant, string contact) => new(new ClaimsIdentity(
            [new Claim("CurrentTenantID", tenant), new Claim("ContactID", contact)], "test"));
    }

    private static IAiAssistantService ServiceReturning(params AiAssistantStreamEvent[] events)
    {
        var service = Substitute.For<IAiAssistantService>();
        service.ChatStreamAsync(Arg.Any<AiChatRequest>(), Arg.Any<CancellationToken>()).Returns(_ => Enumerate(events));
        return service;
    }

    private static async IAsyncEnumerable<AiAssistantStreamEvent> Enumerate(
        AiAssistantStreamEvent[] events, [EnumeratorCancellation] CancellationToken ct = default)
    {
        foreach (var e in events)
        {
            yield return e;
        }

        await Task.CompletedTask;
    }

    private static AssistantController NewController(IAiAssistantService service, AnthropicConnection connection) =>
        new(service, connection);

    private static (AssistantController Controller, DefaultHttpContext Http) NewControllerWithHttp(IAiAssistantService service)
    {
        var http = new DefaultHttpContext { RequestServices = new ServiceCollection().BuildServiceProvider() };
        http.Response.Body = new MemoryStream();
        var controller = NewController(service, new AnthropicConnection(null));
        controller.ControllerContext = new ControllerContext { HttpContext = http };
        return (controller, http);
    }

    private static JsonElement ReadBody(HttpContext http) =>
        JsonDocument.Parse(((MemoryStream)http.Response.Body).ToArray()).RootElement;
}
