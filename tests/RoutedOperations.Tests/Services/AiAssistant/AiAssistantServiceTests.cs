using RoutedOperations.Core.Application.Services.AiAssistant;
using System.Net;
using System.Text;
using System.Text.Json;
using Anthropic;
using Anthropic.Models.Beta.Messages;
using RoutedOperations.Core.Application.Services.AiAssistant.Tools;
using Microsoft.Extensions.Options;

namespace RoutedOperations.Tests.Services.AiAssistant;

public class AiAssistantServiceTests
{
    private AnthropicConnection _connection;
    private readonly AiAssistantOptions _options;
    private readonly AnthropicOptions _anthropicOptions;
    private readonly List<IAiTool> _tools;
    private readonly MockHttpMessageHandler _handler;
    private readonly ICspKnowledgeClient _knowledge = Substitute.For<ICspKnowledgeClient>();
    private readonly KbTurnSources _kbSources = new();

    public AiAssistantServiceTests()
    {
        _anthropicOptions = new AnthropicOptions
        {
            Model = "claude-sonnet-5-5"
        };
        _options = new AiAssistantOptions
        {
            MaxTokens = 4096,
            MaxConversationMessages = 50,
            MaxToolRounds = 1,
            GroundingTimeoutMs = 200
        };
        _tools = [];
        _handler = new MockHttpMessageHandler();

        _connection = new AnthropicConnection(new AnthropicClient
        {
            HttpClient = new HttpClient(_handler),
            ApiKey = "test-api-key",
            MaxRetries = 0
        });
    }

    private AiAssistantService CreateSut() =>
        new(_connection, _tools, Options.Create(_options), Options.Create(_anthropicOptions), _knowledge, _kbSources);

    private static AiChatRequest CreateRequest(string message = "Hello", string? pageContext = null) =>
        new()
        {
            Messages = [new AiChatMessage { Role = "user", Content = message }],
            PageContext = pageContext
        };

    private static string BuildSseStream(params string[] events) =>
        string.Join("", events);

    private static string SseEvent(string eventType, object data) =>
        $"event: {eventType}\ndata: {JsonSerializer.Serialize(data)}\n\n";

    private static string MessageStartEvent() =>
        SseEvent("message_start", new
        {
            type = "message_start",
            message = new
            {
                id = "msg_test", type = "message", role = "assistant",
                content = Array.Empty<object>(), model = "claude-sonnet-5-5",
                stop_reason = (string?)null, stop_sequence = (string?)null,
                usage = new { input_tokens = 10, output_tokens = 1 }
            }
        });

    private static string ContentBlockStartText(int index = 0) =>
        SseEvent("content_block_start", new
        {
            type = "content_block_start", index,
            content_block = new { type = "text", text = "" }
        });

    private static string TextDeltaEvent(string text, int index = 0) =>
        SseEvent("content_block_delta", new
        {
            type = "content_block_delta", index,
            delta = new { type = "text_delta", text }
        });

    private static string MessageDeltaEvent(string stopReason) =>
        SseEvent("message_delta", new
        {
            type = "message_delta",
            delta = new { stop_reason = stopReason, stop_sequence = (string?)null },
            usage = new { output_tokens = 10 }
        });

    private static string MessageStopEvent() =>
        SseEvent("message_stop", new { type = "message_stop" });

    private static string ContentBlockStartToolUse(string id, string name, int index = 1) =>
        SseEvent("content_block_start", new
        {
            type = "content_block_start", index,
            content_block = new { type = "tool_use", id, name, input = new { }, caller = new { type = "direct" } }
        });

    private static string InputJsonDelta(string partialJson, int index = 1) =>
        SseEvent("content_block_delta", new
        {
            type = "content_block_delta", index,
            delta = new { type = "input_json_delta", partial_json = partialJson }
        });

    private static string ContentBlockStartThinking(int index = 0) =>
        SseEvent("content_block_start", new
        {
            type = "content_block_start", index,
            content_block = new { type = "thinking", thinking = "", signature = "" }
        });

    private static string ThinkingDelta(string thinking, int index = 0) =>
        SseEvent("content_block_delta", new
        {
            type = "content_block_delta", index,
            delta = new { type = "thinking_delta", thinking }
        });

    private static string SignatureDelta(string signature, int index = 0) =>
        SseEvent("content_block_delta", new
        {
            type = "content_block_delta", index,
            delta = new { type = "signature_delta", signature }
        });

    private static string ContentBlockStop(int index = 0) =>
        SseEvent("content_block_stop", new { type = "content_block_stop", index });

    [Fact]
    public async Task ChatStreamAsync_EmitsTextDelta_WhenClaudeReturnsText()
    {
        // Arrange
        var sseContent = BuildSseStream(
            MessageStartEvent(),
            ContentBlockStartText(),
            TextDeltaEvent("Hello "),
            TextDeltaEvent("world!"),
            ContentBlockStop(),
            MessageDeltaEvent("end_turn"),
            MessageStopEvent());

        _handler.QueueResponse(new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent(sseContent, Encoding.UTF8, "text/event-stream")
        });

        var sut = CreateSut();

        // Act
        var events = await CollectEvents(sut.ChatStreamAsync(CreateRequest(), CancellationToken.None));

        // Assert
        Assert.Equal(3, events.Count);
        Assert.Equal("text_delta", events[0].Type);
        Assert.Equal("Hello ", events[0].Text);
        Assert.Equal("text_delta", events[1].Type);
        Assert.Equal("world!", events[1].Text);
        Assert.Equal("done", events[2].Type);
    }

    [Fact]
    public async Task ChatStreamAsync_EmitsDone_WhenClaudeStopsWithEndTurn()
    {
        // Arrange
        var sseContent = BuildSseStream(
            MessageStartEvent(),
            ContentBlockStartText(),
            TextDeltaEvent("Response"),
            ContentBlockStop(),
            MessageDeltaEvent("end_turn"),
            MessageStopEvent());

        _handler.QueueResponse(new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent(sseContent, Encoding.UTF8, "text/event-stream")
        });

        var sut = CreateSut();

        // Act
        var events = await CollectEvents(sut.ChatStreamAsync(CreateRequest(), CancellationToken.None));

        // Assert
        Assert.Equal("done", events.Last().Type);
    }

    [Fact]
    public async Task ChatStreamAsync_EmitsError_WhenNoMessagesProvided()
    {
        // Arrange
        var request = new AiChatRequest { Messages = [] };
        var sut = CreateSut();

        // Act
        var events = await CollectEvents(sut.ChatStreamAsync(request, CancellationToken.None));

        // Assert
        var singleEvent = Assert.Single(events);
        Assert.Equal("error", singleEvent.Type);
        Assert.Contains("No messages provided", singleEvent.Error);
        Assert.Equal(400, singleEvent.HttpStatus);
    }

    [Fact]
    public async Task ChatStreamAsync_EmitsError_WhenClaudeApiReturnsError()
    {
        // Arrange
        var errorJson = """{"type":"error","error":{"type":"server_error","message":"Internal server error"}}""";
        _handler.QueueResponse(new HttpResponseMessage(HttpStatusCode.InternalServerError)
        {
            Content = new StringContent(errorJson, Encoding.UTF8, "application/json")
        });

        var sut = CreateSut();

        // Act
        var events = await CollectEvents(sut.ChatStreamAsync(CreateRequest(), CancellationToken.None));

        // Assert
        var singleEvent = Assert.Single(events);
        Assert.Equal("error", singleEvent.Type);
        Assert.Contains("Couldn't reach Auto-mate", singleEvent.Error);
        Assert.Equal(502, singleEvent.HttpStatus);
    }

    [Fact]
    public async Task ChatStreamAsync_SaysItIsNotConnected_WhenTheTokenIsRejected()
    {
        _handler.QueueResponse(new HttpResponseMessage(HttpStatusCode.Unauthorized)
        {
            Content = new StringContent(
                """{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}""",
                Encoding.UTF8, "application/json")
        });

        var events = await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest(), CancellationToken.None));

        var error = Assert.Single(events);
        Assert.Equal("error", error.Type);
        Assert.Equal("Sorry, I'm not connected right now. Please try again later.", error.Error);
        Assert.Equal(503, error.HttpStatus);
    }

    [Fact]
    public async Task ChatStreamAsync_EmitsSetupError_WhenTheConfiguredModelDoesNotExist()
    {
        _handler.QueueResponse(new HttpResponseMessage(HttpStatusCode.NotFound)
        {
            Content = new StringContent(
                """{"type":"error","error":{"type":"not_found_error","message":"model: claude-sonnet-4-20250514"}}""",
                Encoding.UTF8, "application/json")
        });

        var events = await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest(), CancellationToken.None));

        var error = Assert.Single(events);
        Assert.Equal("error", error.Type);
        Assert.Contains("isn't set up correctly", error.Error);
        Assert.Equal(503, error.HttpStatus);
    }

    [Fact]
    public async Task ChatStreamAsync_EmitsBusyError_WhenRateLimited()
    {
        _handler.QueueResponse(new HttpResponseMessage(HttpStatusCode.TooManyRequests)
        {
            Content = new StringContent(
                """{"type":"error","error":{"type":"rate_limit_error","message":"slow down"}}""",
                Encoding.UTF8, "application/json")
        });

        var events = await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest(), CancellationToken.None));

        var error = Assert.Single(events);
        Assert.Equal("error", error.Type);
        Assert.Contains("busy", error.Error);
        Assert.Equal(429, error.HttpStatus);
    }

    [Fact]
    public async Task ChatStreamAsync_ExecutesTools_WhenClaudeRequestsToolUse()
    {
        // Arrange
        var stubTool = new StubAiTool("get_log_summary", """{"totalRequests":100}""");
        _tools.Add(stubTool);

        // First response: Claude requests tool use
        var firstSse = BuildSseStream(
            MessageStartEvent(),
            ContentBlockStartText(),
            TextDeltaEvent("Let me check. "),
            ContentBlockStop(),
            ContentBlockStartToolUse("tool_1", "get_log_summary"),
            InputJsonDelta("{}"),
            ContentBlockStop(1),
            MessageDeltaEvent("tool_use"),
            MessageStopEvent());

        _handler.QueueResponse(new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent(firstSse, Encoding.UTF8, "text/event-stream")
        });

        // Second response: Claude responds with text after tool result
        var secondSse = BuildSseStream(
            MessageStartEvent(),
            ContentBlockStartText(),
            TextDeltaEvent("There are 100 total requests."),
            ContentBlockStop(),
            MessageDeltaEvent("end_turn"),
            MessageStopEvent());

        _handler.QueueResponse(new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent(secondSse, Encoding.UTF8, "text/event-stream")
        });

        var sut = CreateSut();

        // Act
        var events = await CollectEvents(sut.ChatStreamAsync(CreateRequest(), CancellationToken.None));

        // Assert
        var toolUseEvent = events.FirstOrDefault(e => e.Type == "tool_use");
        Assert.NotNull(toolUseEvent);
        Assert.Equal("get_log_summary", toolUseEvent.ToolName);

        var textEvents = events.Where(e => e.Type == "text_delta").ToList();
        Assert.Contains(textEvents, e => e.Text!.Contains("100 total requests"));

        Assert.Equal(1, stubTool.ExecutionCount);
    }

    [Fact]
    public async Task ChatStreamAsync_HandlesUnknownTool_Gracefully()
    {
        // Arrange - no tools registered, but Claude requests one
        var firstSse = BuildSseStream(
            MessageStartEvent(),
            ContentBlockStartToolUse("tool_1", "unknown_tool", 0),
            InputJsonDelta("{}", 0),
            ContentBlockStop(),
            MessageDeltaEvent("tool_use"),
            MessageStopEvent());

        _handler.QueueResponse(new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent(firstSse, Encoding.UTF8, "text/event-stream")
        });

        // Claude responds after getting error result
        var secondSse = BuildSseStream(
            MessageStartEvent(),
            ContentBlockStartText(),
            TextDeltaEvent("I couldn't find that tool."),
            ContentBlockStop(),
            MessageDeltaEvent("end_turn"),
            MessageStopEvent());

        _handler.QueueResponse(new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent(secondSse, Encoding.UTF8, "text/event-stream")
        });

        var sut = CreateSut();

        // Act
        var events = await CollectEvents(sut.ChatStreamAsync(CreateRequest(), CancellationToken.None));

        // Assert - should not crash, should complete with done
        Assert.Equal("done", events.Last().Type);
    }

    [Fact]
    public async Task ChatStreamAsync_ForbidsToolUse_OnTheRoundAfterMaxToolRounds()
    {
        var stubTool = new StubAiTool("get_log_summary", """{"data":"ok"}""");
        _tools.Add(stubTool);
        var bodies = CaptureBodies();
        QueueToolTurn("get_log_summary", "{}");
        QueueTextTurn("Here is the answer.");

        var events = await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest(), CancellationToken.None));

        Assert.Equal("done", events.Last().Type);
        Assert.Equal(1, stubTool.ExecutionCount);
        using var first = JsonDocument.Parse(bodies[0]);
        Assert.False(first.RootElement.TryGetProperty("tool_choice", out _));
        using var final = JsonDocument.Parse(bodies[1]);
        Assert.Equal("none", final.RootElement.GetProperty("tool_choice").GetProperty("type").GetString());
        Assert.Equal(1, final.RootElement.GetProperty("tools").GetArrayLength());
    }

    [Fact]
    public async Task ChatStreamAsync_CapsTotalToolCalls_AndAnswersTheExtraCallsWithErrors()
    {
        var stubTool = new StubAiTool("get_log_summary", """{"data":"ok"}""");
        _tools.Add(stubTool);
        _options.MaxToolRounds = 5;
        _options.MaxToolCallsPerTurn = 2;
        var bodies = CaptureBodies();
        QueueSse(MessageStartEvent(),
            ContentBlockStartToolUse("tool_1", "get_log_summary", 0), InputJsonDelta("{}", 0), ContentBlockStop(0),
            ContentBlockStartToolUse("tool_2", "get_log_summary", 1), InputJsonDelta("{}", 1), ContentBlockStop(1),
            ContentBlockStartToolUse("tool_3", "get_log_summary", 2), InputJsonDelta("{}", 2), ContentBlockStop(2),
            MessageDeltaEvent("tool_use"), MessageStopEvent());
        QueueTextTurn("Here is the answer.");

        var events = await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest(), CancellationToken.None));

        Assert.Equal("done", events.Last().Type);
        Assert.Equal(2, stubTool.ExecutionCount);
        using var final = JsonDocument.Parse(bodies[1]);
        Assert.Equal("none", final.RootElement.GetProperty("tool_choice").GetProperty("type").GetString());
        var toolResults = final.RootElement.GetProperty("messages").EnumerateArray().Last().GetProperty("content");
        Assert.Equal(3, toolResults.GetArrayLength());
        Assert.True(toolResults[2].GetProperty("is_error").GetBoolean());
        Assert.False(toolResults[0].TryGetProperty("is_error", out var first) && first.GetBoolean());
    }

    [Fact]
    public async Task ChatStreamAsync_YieldsTextBeforeTheResponseFinishes()
    {
        var pipe = new System.IO.Pipelines.Pipe();
        _handler.QueueResponse(new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StreamContent(pipe.Reader.AsStream())
            {
                Headers = { ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue("text/event-stream") }
            }
        });
        await pipe.Writer.WriteAsync(Encoding.UTF8.GetBytes(
            MessageStartEvent() + ContentBlockStartText() + TextDeltaEvent("Hello")), TestContext.Current.CancellationToken);

        await using var events = CreateSut().ChatStreamAsync(CreateRequest(), CancellationToken.None)
            .GetAsyncEnumerator(TestContext.Current.CancellationToken);

        var moved = events.MoveNextAsync().AsTask();
        Assert.Same(moved, await Task.WhenAny(moved, Task.Delay(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken)));
        Assert.True(await moved);
        Assert.Equal("text_delta", events.Current.Type);
        Assert.Equal("Hello", events.Current.Text);

        await pipe.Writer.WriteAsync(Encoding.UTF8.GetBytes(
            ContentBlockStop() + MessageDeltaEvent("end_turn") + MessageStopEvent()), TestContext.Current.CancellationToken);
        await pipe.Writer.CompleteAsync();
        AiAssistantStreamEvent? last = null;
        while (await events.MoveNextAsync())
        {
            last = events.Current;
        }

        Assert.Equal("done", last?.Type);
    }

    [Fact]
    public async Task ChatStreamAsync_OptsIntoServerSideRefusalFallback()
    {
        var bodies = CaptureBodies();
        string? betaHeader = null;
        var capture = _handler.OnRequest!;
        _handler.OnRequest = req =>
        {
            capture(req);
            betaHeader = req.Headers.TryGetValues("anthropic-beta", out var v) ? string.Join(",", v) : null;
        };
        QueueTextTurn("OK");

        await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest(), CancellationToken.None));

        using var doc = JsonDocument.Parse(bodies[0]);
        Assert.Equal("default", doc.RootElement.GetProperty("fallbacks").GetString());
        Assert.Contains("server-side-fallback-2026-07-01", betaHeader);
    }

    // SDK 13 moved to API version 2026-10-21 and sends the key as a bearer token; pin both so a
    // package bump can't change the wire contract unnoticed.
    [Fact]
    public async Task ChatStreamAsync_SendsApiVersion20261021_AndBearerKey()
    {
        CaptureBodies();
        string? version = null;
        string? auth = null;
        var hasXApiKey = true;
        var capture = _handler.OnRequest!;
        _handler.OnRequest = req =>
        {
            capture(req);
            version = req.Headers.TryGetValues("anthropic-version", out var v) ? string.Join(",", v) : null;
            auth = req.Headers.Authorization?.ToString();
            hasXApiKey = req.Headers.Contains("x-api-key");
        };
        QueueTextTurn("OK");

        await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest(), CancellationToken.None));

        Assert.Equal("2026-10-21", version);
        Assert.StartsWith("Bearer ", auth);
        Assert.False(hasXApiKey);
    }

    [Fact]
    public async Task ChatStreamAsync_DropsDeclinedPartialBlocks_BeforeAFallbackBoundary()
    {
        var stubTool = new StubAiTool("get_log_summary", """{"data":"ok"}""");
        _tools.Add(stubTool);
        _options.MaxToolRounds = 2;
        var bodies = CaptureBodies();
        QueueSse(MessageStartEvent(),
            ContentBlockStartThinking(0), ThinkingDelta("", 0), SignatureDelta("sig-declined", 0), ContentBlockStop(0),
            ContentBlockStartToolUse("tool_declined", "get_log_summary", 1), InputJsonDelta("{}", 1), ContentBlockStop(1),
            SseEvent("content_block_start", new
            {
                type = "content_block_start", index = 2,
                content_block = new
                {
                    type = "fallback", from = new { model = "claude-sonnet-5-5" }, to = new { model = "claude-opus-5" }
                }
            }),
            ContentBlockStop(2),
            ContentBlockStartToolUse("tool_kept", "get_log_summary", 3), InputJsonDelta("{}", 3), ContentBlockStop(3),
            MessageDeltaEvent("tool_use"), MessageStopEvent());
        QueueTextTurn("Answer.");

        await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest(), CancellationToken.None));

        Assert.Equal(1, stubTool.ExecutionCount);
        using var second = JsonDocument.Parse(bodies[1]);
        var history = second.RootElement.GetProperty("messages").EnumerateArray().ToList();
        var assistant = history[^2].GetProperty("content").GetRawText();
        Assert.DoesNotContain("sig-declined", assistant);
        Assert.DoesNotContain("tool_declined", assistant);
        Assert.Contains("tool_kept", assistant);
        Assert.Contains("tool_kept", history[^1].GetProperty("content").GetRawText());
    }

    [Fact]
    public async Task ChatStreamAsync_EmitsStartOverError_WhenTheRequestIsRejected()
    {
        _handler.QueueResponse(new HttpResponseMessage(HttpStatusCode.BadRequest)
        {
            Content = new StringContent(
                """{"type":"error","error":{"type":"invalid_request_error","message":"bad history"}}""",
                Encoding.UTF8, "application/json")
        });

        var events = await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest(), CancellationToken.None));

        var error = Assert.Single(events);
        Assert.Equal("error", error.Type);
        Assert.Contains("Start a new chat", error.Error);
        Assert.Equal(400, error.HttpStatus);
    }

    [Fact]
    public async Task ChatStreamAsync_EndsTheTurn_WhenTheModelCallsToolsAfterTheyAreForbidden()
    {
        var stubTool = new StubAiTool("get_log_summary");
        _tools.Add(stubTool);
        QueueToolTurn("get_log_summary", "{}");
        QueueToolTurn("get_log_summary", "{}");

        var events = await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest(), CancellationToken.None));

        Assert.Equal("done", events.Last().Type);
        Assert.Equal(1, stubTool.ExecutionCount);
    }

    [Fact]
    public async Task ChatStreamAsync_HandlesToolExecutionException_Gracefully()
    {
        // Arrange
        var failingTool = new StubAiTool("get_log_summary", throwException: new InvalidOperationException("DB connection failed"));
        _tools.Add(failingTool);

        var firstSse = BuildSseStream(
            MessageStartEvent(),
            ContentBlockStartToolUse("tool_1", "get_log_summary", 0),
            InputJsonDelta("{}", 0),
            ContentBlockStop(),
            MessageDeltaEvent("tool_use"),
            MessageStopEvent());

        _handler.QueueResponse(new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent(firstSse, Encoding.UTF8, "text/event-stream")
        });

        // Claude responds after getting error result
        var secondSse = BuildSseStream(
            MessageStartEvent(),
            ContentBlockStartText(),
            TextDeltaEvent("The tool failed, but I can still help."),
            ContentBlockStop(),
            MessageDeltaEvent("end_turn"),
            MessageStopEvent());

        _handler.QueueResponse(new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent(secondSse, Encoding.UTF8, "text/event-stream")
        });

        var sut = CreateSut();

        // Act
        var events = await CollectEvents(sut.ChatStreamAsync(CreateRequest(), CancellationToken.None));

        // Assert - should not crash, should complete
        Assert.Equal("done", events.Last().Type);
        Assert.Contains(events, e => e.Type == "text_delta" && e.Text!.Contains("tool failed"));
    }

    [Fact]
    public async Task ChatStreamAsync_CapsMessages_AtMaxConversationMessages()
    {
        // Arrange
        _options.MaxConversationMessages = 3;

        var messages = Enumerable.Range(1, 10)
            .Select(i => new AiChatMessage { Role = i % 2 == 1 ? "user" : "assistant", Content = $"Message {i}" })
            .ToList();

        var request = new AiChatRequest { Messages = messages };

        string? capturedBody = null;
        _handler.OnRequest = req =>
        {
            capturedBody ??= req.Content!.ReadAsStringAsync().Result;
        };

        var sseContent = BuildSseStream(
            MessageStartEvent(),
            ContentBlockStartText(),
            TextDeltaEvent("OK"),
            ContentBlockStop(),
            MessageDeltaEvent("end_turn"),
            MessageStopEvent());

        _handler.QueueResponse(new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent(sseContent, Encoding.UTF8, "text/event-stream")
        });

        var sut = CreateSut();

        // Act
        await CollectEvents(sut.ChatStreamAsync(request, CancellationToken.None));

        // Assert - last 3 messages, minus the leading assistant turn
        Assert.NotNull(capturedBody);
        using var doc = JsonDocument.Parse(capturedBody!);
        var messagesArray = doc.RootElement.GetProperty("messages");
        Assert.Equal(2, messagesArray.GetArrayLength());
    }

    [Fact]
    public async Task ChatStreamAsync_KeepsPageContext_OutOfSystemPrompt_SoCachePrefixStaysStable()
    {
        // Arrange
        string? capturedBody = null;
        _handler.OnRequest = req =>
        {
            capturedBody ??= req.Content!.ReadAsStringAsync().Result;
        };

        var sseContent = BuildSseStream(
            MessageStartEvent(),
            ContentBlockStartText(),
            TextDeltaEvent("OK"),
            ContentBlockStop(),
            MessageDeltaEvent("end_turn"),
            MessageStopEvent());

        _handler.QueueResponse(new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent(sseContent, Encoding.UTF8, "text/event-stream")
        });

        var sut = CreateSut();

        // Act
        await CollectEvents(sut.ChatStreamAsync(CreateRequest("Hi", "Dashboard - KPIs"), CancellationToken.None));

        // Assert
        Assert.NotNull(capturedBody);
        using var doc = JsonDocument.Parse(capturedBody!);
        Assert.DoesNotContain("Dashboard - KPIs", doc.RootElement.GetProperty("system").GetRawText());
        Assert.Contains("Dashboard - KPIs", doc.RootElement.GetProperty("messages").GetRawText());
    }

    private static readonly Guid TopId = Guid.Parse("aaaaaaaa-0000-0000-0000-000000000001");
    private static readonly Guid SecondId = Guid.Parse("aaaaaaaa-0000-0000-0000-000000000002");

    private void ConfigureKnowledge(params CspKbHit[] hits)
    {
        _knowledge.IsConfigured.Returns(true);
        _knowledge.SearchAsync(Arg.Any<string>(), Arg.Any<int>(), Arg.Any<TimeSpan>(), Arg.Any<CancellationToken>())
            .Returns(new CspKbSearchResult(CspKbStatus.Ok, hits));
    }

    private static CspKbHit KbHit(Guid id, string title, string content, bool isFaq = false) =>
        new(id, title, null, "Public", null, isFaq, 1.0, content);

    private static List<string?> ToolNames(string body)
    {
        using var doc = JsonDocument.Parse(body);
        return doc.RootElement.TryGetProperty("tools", out var tools)
            ? tools.EnumerateArray().Select(t => t.GetProperty("name").GetString()).ToList()
            : [];
    }

    [Fact]
    public async Task ChatStreamAsync_PrependsKnowledgeBaseBlock_ToLastUserMessage_NotSystemPrompt()
    {
        ConfigureKnowledge(
            KbHit(TopId, "Booking a job", "Step 1. Open Jobs.\nStep 2. Click <script>New</script>."),
            KbHit(SecondId, "Cancelling a job", "Lead sentence here.\nSecond paragraph hidden."));
        var bodies = CaptureBodies();
        QueueTextTurn("OK");

        await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest("How do I book a job?", "Dashboard"), CancellationToken.None));

        await _knowledge.Received(1).SearchAsync("How do I book a job?", 3, TimeSpan.FromMilliseconds(_options.GroundingTimeoutMs), Arg.Any<CancellationToken>());
        using var doc = JsonDocument.Parse(Assert.Single(bodies));
        var system = doc.RootElement.GetProperty("system").GetRawText();
        var message = doc.RootElement.GetProperty("messages")[0].GetProperty("content").GetString()!;
        Assert.DoesNotContain("Step 1. Open Jobs", system);
        Assert.DoesNotContain(TopId.ToString(), system);
        Assert.Contains("<knowledge-base>", message);
        Assert.Contains("</knowledge-base>", message);
        Assert.Contains($"- [{TopId}] Booking a job: Step 1. Open Jobs.", message);
        Assert.Contains("Click  script New /script .", message);
        Assert.Contains($"- [{SecondId}] Cancelling a job: Lead sentence here.", message);
        Assert.DoesNotContain("Second paragraph hidden", message);
        Assert.Contains("<page-context>Dashboard</page-context>", message);
        Assert.EndsWith("How do I book a job?", message);
    }

    private sealed class KbStubHandler(Func<HttpRequestMessage, CancellationToken, Task<HttpResponseMessage>> respond) : HttpMessageHandler
    {
        public int Calls;

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Interlocked.Increment(ref Calls);
            return respond(request, cancellationToken);
        }
    }

    private ICspKnowledgeClient UseRealKnowledgeClient(KbStubHandler handler, CspKnowledgeCircuit? circuit = null)
    {
        var client = new CspKnowledgeClient(
            new HttpClient(handler),
            Options.Create(new CspKnowledgeOptions { BaseUrl = "https://csp.example.com" }),
            StubTokenProvider(),
            circuit ?? new CspKnowledgeCircuit());
        _realKnowledge = client;
        return client;
    }

    private ICspKnowledgeClient? _realKnowledge;

    private static IServiceTokenProvider StubTokenProvider()
    {
        var provider = Substitute.For<IServiceTokenProvider>();
        provider.IsConfigured.Returns(true);
        provider.GetTokenAsync(Arg.Any<CancellationToken>()).Returns("tok");
        return provider;
    }

    private AiAssistantService CreateSutWithRealKnowledge() =>
        new(_connection, _tools, Options.Create(_options), Options.Create(_anthropicOptions), _realKnowledge!, _kbSources);

    public static TheoryData<string> UnavailableKinds => ["refused", "404", "401", "502"];

    private static KbStubHandler HandlerFor(string kind) => kind switch
    {
        "refused" => new KbStubHandler((_, _) => throw new HttpRequestException("Connection refused")),
        "404" => new KbStubHandler((_, _) => Task.FromResult(new HttpResponseMessage(HttpStatusCode.NotFound))),
        "401" => new KbStubHandler((_, _) => Task.FromResult(new HttpResponseMessage(HttpStatusCode.Unauthorized))),
        _ => new KbStubHandler((_, _) => Task.FromResult(new HttpResponseMessage(HttpStatusCode.BadGateway)))
    };

    [Theory]
    [MemberData(nameof(UnavailableKinds))]
    public async Task ChatStreamAsync_CspUnavailable_ChatCompletesWithoutBlockOrError(string kind)
    {
        UseRealKnowledgeClient(HandlerFor(kind));
        var bodies = CaptureBodies();
        QueueTextTurn("Plain answer");

        var events = await CollectEvents(CreateSutWithRealKnowledge().ChatStreamAsync(CreateRequest("How do I book?"), CancellationToken.None));

        Assert.DoesNotContain(events, e => e.Type == "error");
        Assert.Equal("done", events.Last().Type);
        Assert.Null(events.Last().Sources);
        Assert.Contains(events, e => e.Text == "Plain answer");
        Assert.DoesNotContain("<knowledge-base>", Assert.Single(bodies));
    }

    [Fact]
    public async Task ChatStreamAsync_SlowCsp_GroundingIsCutOffAtBudget_AndChatStillAnswers()
    {
        UseRealKnowledgeClient(new KbStubHandler(async (_, ct) =>
        {
            await Task.Delay(Timeout.Infinite, ct);
            return new HttpResponseMessage(HttpStatusCode.OK);
        }));
        var bodies = CaptureBodies();
        QueueTextTurn("Plain answer");
        var firstEventAt = TimeSpan.Zero;
        var clock = System.Diagnostics.Stopwatch.StartNew();

        var events = new List<AiAssistantStreamEvent>();
        await foreach (var evt in CreateSutWithRealKnowledge().ChatStreamAsync(CreateRequest("How do I book?"), CancellationToken.None))
        {
            if (events.Count == 0)
            {
                firstEventAt = clock.Elapsed;
            }

            events.Add(evt);
        }

        Assert.True(firstEventAt < TimeSpan.FromSeconds(2), $"first event after {firstEventAt}");
        Assert.DoesNotContain(events, e => e.Type == "error");
        Assert.Equal("done", events.Last().Type);
        Assert.DoesNotContain("<knowledge-base>", Assert.Single(bodies));
    }

    [Fact]
    public async Task ChatStreamAsync_OpenCircuit_SkipsGroundingWithoutHttpCall()
    {
        var circuit = new CspKnowledgeCircuit();
        circuit.RecordFailure("test", permanent: true);
        var handler = new KbStubHandler((_, _) => Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)));
        UseRealKnowledgeClient(handler, circuit);
        QueueTextTurn("Plain answer");

        var events = await CollectEvents(CreateSutWithRealKnowledge().ChatStreamAsync(CreateRequest("How do I book?"), CancellationToken.None));

        Assert.Equal(0, handler.Calls);
        Assert.Equal("done", events.Last().Type);
    }

    [Fact]
    public async Task ChatStreamAsync_CallerCancellationDuringGrounding_Cancels()
    {
        UseRealKnowledgeClient(new KbStubHandler(async (_, ct) =>
        {
            await Task.Delay(Timeout.Infinite, ct);
            return new HttpResponseMessage(HttpStatusCode.OK);
        }));
        using var cts = new CancellationTokenSource(TimeSpan.FromMilliseconds(100));

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            CollectEvents(CreateSutWithRealKnowledge().ChatStreamAsync(CreateRequest("How do I book?"), cts.Token)));
    }

    [Fact]
    public async Task ChatStreamAsync_KnowledgeToolUnavailable_ReturnsErrorResultToModel_AndChatCompletes()
    {
        UseRealKnowledgeClient(HandlerFor("refused"));
        _tools.Add(new SearchKnowledgeBaseTool(_realKnowledge!, _kbSources, Options.Create(_options)));
        _options.MaxToolRounds = 2;
        var bodies = CaptureBodies();
        QueueToolTurn("search_knowledge_base", """{"query":"book"}""");
        QueueTextTurn("I could not check help articles.");

        var events = await CollectEvents(CreateSutWithRealKnowledge().ChatStreamAsync(CreateRequest("How do I book?"), CancellationToken.None));

        Assert.DoesNotContain(events, e => e.Type == "error");
        Assert.Equal("done", events.Last().Type);
        Assert.Equal(2, bodies.Count);
        Assert.Contains("unavailable right now", bodies[1]);
        Assert.Contains("\"is_error\":true", bodies[1]);
    }

    [Fact]
    public async Task ChatStreamAsync_SystemPrompt_MentionsKnowledgeBaseOnlyWhenConfigured_AndIsStablePerConfiguration()
    {
        var bodies = CaptureBodies();
        QueueTextTurn("a");
        QueueTextTurn("b");
        QueueTextTurn("c");
        QueueTextTurn("d");

        await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest("one"), CancellationToken.None));
        await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest("two"), CancellationToken.None));
        ConfigureKnowledge();
        await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest("three"), CancellationToken.None));
        await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest("four"), CancellationToken.None));

        Assert.Equal(System(bodies[0]), System(bodies[1]));
        Assert.Equal(System(bodies[2]), System(bodies[3]));
        Assert.DoesNotContain("knowledge-base-use", System(bodies[0]));
        Assert.Contains("knowledge-base-use", System(bodies[2]));
        Assert.Contains("unavailable", System(bodies[2]));
        return;

        string System(string body)
        {
            using var doc = JsonDocument.Parse(body);
            return doc.RootElement.GetProperty("system").GetRawText();
        }
    }

    [Fact]
    public async Task ChatStreamAsync_NoKnowledgeBaseBlock_WhenUnconfigured()
    {
        var bodies = CaptureBodies();
        QueueTextTurn("OK");

        await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest("Hello"), CancellationToken.None));

        Assert.DoesNotContain("<knowledge-base>", Assert.Single(bodies));
        await _knowledge.DidNotReceiveWithAnyArgs().SearchAsync(null!, 0, TimeSpan.Zero, CancellationToken.None);
    }

    [Fact]
    public async Task ChatStreamAsync_NoKnowledgeBaseBlock_WhenNoHits()
    {
        ConfigureKnowledge();
        var bodies = CaptureBodies();
        QueueTextTurn("OK");

        await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest("Hello"), CancellationToken.None));

        Assert.DoesNotContain("<knowledge-base>", Assert.Single(bodies));
    }

    [Fact]
    public async Task ChatStreamAsync_ExcludesKnowledgeBaseTools_WhenUnconfigured()
    {
        _tools.Add(new StubAiTool("get_log_summary"));
        _tools.Add(new SearchKnowledgeBaseTool(_knowledge, _kbSources, Options.Create(_options)));
        _tools.Add(new GetArticleTool(_knowledge, _kbSources, Options.Create(_options)));
        var bodies = CaptureBodies();
        QueueTextTurn("OK");

        await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest("Hello"), CancellationToken.None));

        Assert.Equal(["get_log_summary"], ToolNames(Assert.Single(bodies)));
    }

    // The The only tools here are the knowledge-base ones, so with CSP unconfigured
    // the request must carry no tools (and no tool_choice) at all.
    [Fact]
    public async Task ChatStreamAsync_SendsNoTools_WhenOnlyKnowledgeBaseToolsAndUnconfigured()
    {
        _tools.Add(new SearchKnowledgeBaseTool(_knowledge, _kbSources, Options.Create(_options)));
        _tools.Add(new GetArticleTool(_knowledge, _kbSources, Options.Create(_options)));
        var bodies = CaptureBodies();
        QueueTextTurn("OK");

        var events = await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest("Hello"), CancellationToken.None));

        using var doc = JsonDocument.Parse(Assert.Single(bodies));
        Assert.False(doc.RootElement.TryGetProperty("tools", out _));
        Assert.False(doc.RootElement.TryGetProperty("tool_choice", out _));
        Assert.Equal("done", events[^1].Type);
    }

    [Fact]
    public async Task ChatStreamAsync_IncludesKnowledgeBaseTools_WhenConfigured()
    {
        ConfigureKnowledge();
        _tools.Add(new SearchKnowledgeBaseTool(_knowledge, _kbSources, Options.Create(_options)));
        _tools.Add(new GetArticleTool(_knowledge, _kbSources, Options.Create(_options)));
        var bodies = CaptureBodies();
        QueueTextTurn("OK");

        await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest("Hello"), CancellationToken.None));

        Assert.Equal(["search_knowledge_base", "get_article"], ToolNames(Assert.Single(bodies)));
    }

    [Fact]
    public async Task ChatStreamAsync_DoneEventCarriesCitedSources_NamedInAnswer()
    {
        ConfigureKnowledge(KbHit(TopId, "Booking a job", "Steps"), KbHit(SecondId, "Cancelling a job", "Lead"));
        QueueTextTurn("Open Jobs and click New. Source: Booking a job");

        var events = await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest("How do I book?"), CancellationToken.None));

        var done = events.Last();
        Assert.Equal("done", done.Type);
        Assert.Equal(new KbSource(TopId, "Booking a job", false), Assert.Single(done.Sources!));
    }

    [Fact]
    public async Task ChatStreamAsync_DoneEventIncludesToolSeenArticles()
    {
        ConfigureKnowledge(KbHit(TopId, "Booking a job", "Steps"));
        _tools.Add(new GetArticleTool(_knowledge, _kbSources, Options.Create(_options)));
        _knowledge.GetArticleAsync(SecondId, Arg.Any<TimeSpan>(), Arg.Any<CancellationToken>())
            .Returns(new CspKbArticleResult(CspKbStatus.Ok, new CspKbArticle(SecondId, "Cancelling a job", "How to cancel", null)));
        _options.MaxToolRounds = 2;
        QueueToolTurn("get_article", $$"""{"article_id":"{{SecondId}}"}""");
        QueueTextTurn("Cancel from the job page. Cancelling a job");

        var events = await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest("How do I cancel?"), CancellationToken.None));

        Assert.Equal(SecondId, Assert.Single(events.Last().Sources!).ArticleId);
    }

    [Fact]
    public async Task ChatStreamAsync_DoneEventHasNoSources_WhenKnowledgeNotUsed()
    {
        QueueTextTurn("Hi");

        var events = await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest("Hello"), CancellationToken.None));

        Assert.Null(events.Last().Sources);
    }

    [Fact]
    public void CitedSources_ReturnsEmpty_WhenAnswerNamesNone()
    {
        var hits = new[] { KbHit(TopId, "Booking a job", "x"), KbHit(SecondId, "Cancelling a job", "y", isFaq: true) };

        var sources = AiAssistantService.CitedSources("Something unrelated.", hits, []);

        Assert.Empty(sources);
    }

    [Fact]
    public void CitedSources_ReturnsOnlyNamedTitles_CaseInsensitive()
    {
        var hits = new[] { KbHit(TopId, "Booking a job", "x"), KbHit(SecondId, "Cancelling a job", "y") };

        var sources = AiAssistantService.CitedSources("see BOOKING A JOB", hits, []);

        Assert.Equal([new KbSource(TopId, "Booking a job", false)], sources);
    }

    [Fact]
    public void CitedSources_DropsTitleContainedInLongerNamedTitle()
    {
        var hits = new[] { KbHit(TopId, "Booking", "x"), KbHit(SecondId, "Booking a job", "y") };

        var sources = AiAssistantService.CitedSources("Read Booking a job.", hits, []);

        Assert.Equal([new KbSource(SecondId, "Booking a job", false)], sources);
    }

    [Fact]
    public void CitedSources_IncludesToolSeen_AndDeduplicatesById()
    {
        var hits = new[] { KbHit(TopId, "Booking a job", "x") };
        var seen = new[] { new KbSource(TopId, "Booking a job", false), new KbSource(SecondId, "Cancelling a job", false) };

        var sources = AiAssistantService.CitedSources("Booking a job and Cancelling a job", hits, seen);

        Assert.Equal(2, sources.Count);
    }

    [Fact]
    public void CitedSources_NoGroundingHits_AndNoneNamed_ReturnsEmpty()
    {
        var seen = new[] { new KbSource(SecondId, "Cancelling a job", false) };

        Assert.Empty(AiAssistantService.CitedSources("Nothing named.", [], seen));
    }

    private List<string> CaptureBodies()
    {
        var bodies = new List<string>();
        _handler.OnRequest = req => bodies.Add(req.Content!.ReadAsStringAsync().Result);
        return bodies;
    }

    private void QueueSse(params string[] events) =>
        _handler.QueueResponse(new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent(BuildSseStream(events), Encoding.UTF8, "text/event-stream")
        });

    private void QueueTextTurn(string text, string stopReason = "end_turn") =>
        QueueSse(MessageStartEvent(), ContentBlockStartText(), TextDeltaEvent(text), ContentBlockStop(),
            MessageDeltaEvent(stopReason), MessageStopEvent());

    private void QueueToolTurn(string toolName, string inputJson) =>
        QueueSse(MessageStartEvent(), ContentBlockStartToolUse("tool_1", toolName, 0),
            InputJsonDelta(inputJson, 0), ContentBlockStop(), MessageDeltaEvent("tool_use"), MessageStopEvent());

    [Fact]
    public async Task ChatStreamAsync_CachesSystemPromptAndHistory_AndSendsEffort_WithoutTemperature()
    {
        var bodies = CaptureBodies();
        QueueTextTurn("OK");

        await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest(), CancellationToken.None));

        using var doc = JsonDocument.Parse(bodies[0]);
        Assert.Equal("claude-sonnet-5-5", doc.RootElement.GetProperty("model").GetString());
        Assert.Equal("ephemeral", doc.RootElement.GetProperty("cache_control").GetProperty("type").GetString());
        Assert.Equal("ephemeral",
            doc.RootElement.GetProperty("system")[0].GetProperty("cache_control").GetProperty("type").GetString());
        Assert.Equal("low", doc.RootElement.GetProperty("output_config").GetProperty("effort").GetString());
        Assert.False(doc.RootElement.TryGetProperty("temperature", out _));
    }

    [Fact]
    public async Task ChatStreamAsync_DropsLeadingAssistantMessages_AfterCapping()
    {
        _options.MaxConversationMessages = 4;
        var request = new AiChatRequest
        {
            Messages =
            [
                new AiChatMessage { Role = "user", Content = "1" },
                new AiChatMessage { Role = "assistant", Content = "2" },
                new AiChatMessage { Role = "user", Content = "3" },
                new AiChatMessage { Role = "assistant", Content = "4" },
                new AiChatMessage { Role = "user", Content = "5" }
            ]
        };
        var bodies = CaptureBodies();
        QueueTextTurn("OK");

        await CollectEvents(CreateSut().ChatStreamAsync(request, CancellationToken.None));

        using var doc = JsonDocument.Parse(bodies[0]);
        var messages = doc.RootElement.GetProperty("messages");
        Assert.Equal(3, messages.GetArrayLength());
        Assert.Equal("user", messages[0].GetProperty("role").GetString());
    }

    [Fact]
    public async Task ChatStreamAsync_EmitsTruncationNotice_WhenMaxTokensReached()
    {
        QueueTextTurn("partial", "max_tokens");

        var events = await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest(), CancellationToken.None));

        Assert.Contains(events, e => e.Type == "text_delta" && e.Text!.Contains("cut off"));
        Assert.Equal("done", events.Last().Type);
    }

    [Fact]
    public async Task ChatStreamAsync_EmitsError_WhenClaudeRefuses()
    {
        QueueTextTurn("", "refusal");

        var events = await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest(), CancellationToken.None));

        var error = Assert.Single(events, e => e.Type == "error");
        Assert.Equal(422, error.HttpStatus);
    }

    [Fact]
    public async Task ChatStreamAsync_ReturnsIsErrorToolResult_WhenToolInputIsMalformed()
    {
        var stub = new StubAiTool("get_log_summary");
        _tools.Add(stub);
        var bodies = CaptureBodies();
        QueueToolTurn("get_log_summary", "{\"fromDate\":");
        QueueTextTurn("Sorry.");

        var events = await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest(), CancellationToken.None));

        Assert.Equal("done", events.Last().Type);
        Assert.Equal(0, stub.ExecutionCount);
        Assert.Contains("\"is_error\":true", bodies[1]);
    }

    [Fact]
    public async Task ChatStreamAsync_MarksUnknownToolResult_AsError()
    {
        var bodies = CaptureBodies();
        QueueToolTurn("unknown_tool", "{}");
        QueueTextTurn("Sorry.");

        await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest(), CancellationToken.None));

        Assert.Contains("\"is_error\":true", bodies[1]);
    }

    [Fact]
    public async Task ChatStreamAsync_MarksToolExceptionAsError_WithoutLeakingMessage()
    {
        _tools.Add(new StubAiTool("get_log_summary", throwException: new InvalidOperationException("DB connection failed")));
        var bodies = CaptureBodies();
        QueueToolTurn("get_log_summary", "{}");
        QueueTextTurn("Sorry.");

        await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest(), CancellationToken.None));

        Assert.Contains("\"is_error\":true", bodies[1]);
        Assert.DoesNotContain("DB connection failed", bodies[1]);
    }

    [Fact]
    public async Task ChatStreamAsync_TruncatesOversizedToolResults()
    {
        _options.MaxToolResultChars = 1000;
        _tools.Add(new StubAiTool("get_log_summary", new string('x', 50_000)));
        var bodies = CaptureBodies();
        QueueToolTurn("get_log_summary", "{}");
        QueueTextTurn("Done.");

        await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest(), CancellationToken.None));

        Assert.Contains("[truncated", bodies[1]);
        Assert.True(bodies[1].Length < 10_000);
    }

    [Fact]
    public async Task ChatStreamAsync_ReplaysThinkingBlocksUnchanged_WhenContinuingAfterToolUse()
    {
        _tools.Add(new StubAiTool("get_log_summary"));
        var bodies = CaptureBodies();
        QueueSse(MessageStartEvent(),
            ContentBlockStartThinking(), ThinkingDelta("hmm"), SignatureDelta("sig123"), ContentBlockStop(),
            ContentBlockStartToolUse("tool_1", "get_log_summary"), InputJsonDelta("{}"), ContentBlockStop(1),
            MessageDeltaEvent("tool_use"), MessageStopEvent());
        QueueTextTurn("Done.");

        await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest(), CancellationToken.None));

        using var doc = JsonDocument.Parse(bodies[1]);
        var assistant = doc.RootElement.GetProperty("messages")[1].GetProperty("content");
        Assert.Equal("thinking", assistant[0].GetProperty("type").GetString());
        Assert.Equal("sig123", assistant[0].GetProperty("signature").GetString());
        Assert.Equal("tool_use", assistant[1].GetProperty("type").GetString());
    }

    [Fact]
    public async Task ChatStreamAsync_SendsSearchingStatusFirst_WhenKnowledgeBaseConfigured()
    {
        ConfigureKnowledge();
        QueueTextTurn("OK");

        var events = await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest(), CancellationToken.None));

        Assert.Equal(["status", "text_delta", "done"], events.Select(e => e.Type));
        Assert.Equal("searching_kb", events[0].Text);
    }

    [Fact]
    public async Task ChatStreamAsync_SendsNoStatus_WhenKnowledgeBaseUnconfigured()
    {
        QueueTextTurn("OK");

        var events = await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest(), CancellationToken.None));

        Assert.DoesNotContain(events, e => e.Type == "status");
    }

    [Fact]
    public async Task ChatStreamAsync_SendsOneThinkingStatus_PerThinkingBlock()
    {
        QueueSse(MessageStartEvent(),
            ContentBlockStartThinking(), ThinkingDelta(""), ThinkingDelta(""), SignatureDelta("sig123"), ContentBlockStop(),
            ContentBlockStartText(1), TextDeltaEvent("Answer.", 1), ContentBlockStop(1),
            MessageDeltaEvent("end_turn"), MessageStopEvent());

        var events = await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest(), CancellationToken.None));

        var status = Assert.Single(events, e => e.Type == "status");
        Assert.Equal("thinking", status.Text);
        Assert.Equal(["status", "text_delta", "done"], events.Select(e => e.Type));
    }

    [Fact]
    public async Task ChatStreamAsync_DoesNotLeakApiErrorDetails_ToTheUser()
    {
        _handler.QueueResponse(new HttpResponseMessage(HttpStatusCode.BadRequest)
        {
            Content = new StringContent(
                """{"type":"error","error":{"type":"invalid_request_error","message":"secret internal detail"}}""",
                Encoding.UTF8, "application/json")
        });

        var events = await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest(), CancellationToken.None));

        var error = Assert.Single(events);
        Assert.DoesNotContain("secret internal detail", error.Error);
    }

    [Fact]
    public async Task ChatStreamAsync_EmitsError_WhenMessageExceedsMaxLength()
    {
        _options.MaxMessageChars = 100;

        var events = await CollectEvents(CreateSut()
            .ChatStreamAsync(CreateRequest(new string('a', 101)), CancellationToken.None));

        var error = Assert.Single(events);
        Assert.Equal("error", error.Type);
        Assert.Contains("too long", error.Error);
        Assert.Equal(400, error.HttpStatus);
    }

    // Each message under its own cap can still add up to a very expensive request.
    [Fact]
    public async Task ChatStreamAsync_EmitsError_WhenConversationExceedsMaxLength()
    {
        _options.MaxMessageChars = 100;
        _options.MaxConversationChars = 250;
        var request = new AiChatRequest
        {
            Messages =
            [
                new AiChatMessage { Role = "user", Content = new string('a', 100) },
                new AiChatMessage { Role = "assistant", Content = new string('b', 100) },
                new AiChatMessage { Role = "user", Content = new string('c', 100) }
            ]
        };

        var events = await CollectEvents(CreateSut().ChatStreamAsync(request, CancellationToken.None));

        var error = Assert.Single(events);
        Assert.Equal("error", error.Type);
        Assert.Contains("Start a new chat", error.Error);
        Assert.Equal(400, error.HttpStatus);
    }

    [Fact]
    public async Task ChatStreamAsync_SaysItIsNotConnected_WithoutAnIdentityToken()
    {
        _connection = new AnthropicConnection(null);

        var events = await CollectEvents(CreateSut().ChatStreamAsync(CreateRequest(), CancellationToken.None));

        var error = Assert.Single(events);
        Assert.Equal("Sorry, I'm not connected right now. Please try again later.", error.Error);
        Assert.Equal(503, error.HttpStatus);
    }

    private static async Task<List<AiAssistantStreamEvent>> CollectEvents(IAsyncEnumerable<AiAssistantStreamEvent> stream)
    {
        var events = new List<AiAssistantStreamEvent>();
        await foreach (var evt in stream)
        {
            events.Add(evt);
        }
        return events;
    }

    /// <summary>
    /// A mock HTTP message handler that serves queued responses in order.
    /// </summary>
    private class MockHttpMessageHandler : HttpMessageHandler
    {
        private readonly Queue<HttpResponseMessage> _responses = new();
        public Action<HttpRequestMessage>? OnRequest { get; set; }

        public void QueueResponse(HttpResponseMessage response)
        {
            _responses.Enqueue(response);
        }

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            OnRequest?.Invoke(request);

            if (_responses.Count == 0)
            {
                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.InternalServerError)
                {
                    Content = new StringContent("No more queued responses")
                });
            }

            return Task.FromResult(_responses.Dequeue());
        }
    }

    /// <summary>
    /// A stub DFRNT tool for testing tool execution behavior.
    /// </summary>
    private class StubAiTool(string name, string result = "{}", Exception? throwException = null)
        : IAiTool
    {
        public BetaTool Definition => new()
        {
            Name = name,
            Description = $"Test tool: {name}",
            InputSchema = new InputSchema()
        };

        public int ExecutionCount { get; private set; }

        public Task<string> ExecuteAsync(JsonElement input, CancellationToken ct)
        {
            ExecutionCount++;
            return throwException != null ? throw throwException : Task.FromResult(result);
        }
    }
}
