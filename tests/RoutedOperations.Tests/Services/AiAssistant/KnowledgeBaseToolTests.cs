using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using RoutedOperations.Core.Application.Services.AiAssistant;
using System.Text.Json;
using RoutedOperations.Core.Application.Services.AiAssistant.Tools;
using Microsoft.Extensions.Options;

namespace RoutedOperations.Tests.Services.AiAssistant;

public class KnowledgeBaseToolTests
{
    private static readonly Guid ArticleId = Guid.Parse("11111111-2222-3333-4444-555555555555");

    private readonly ICspKnowledgeClient _client = Substitute.For<ICspKnowledgeClient>();
    private readonly KbTurnSources _sources = new();
    private readonly IOptions<AiAssistantOptions> _options = Options.Create(new AiAssistantOptions());

    private static JsonElement Json(string json) => JsonDocument.Parse(json).RootElement;

    private static CspKbHit Hit(Guid id, string title, bool isFaq = false, string? content = null, string? snippet = null) =>
        new(id, title, snippet, "Public", null, isFaq, 1.0, content);

    private static CspKbSearchResult Found(params CspKbHit[] hits) => new(CspKbStatus.Ok, hits);

    [Fact]
    public async Task Search_Unavailable_ReturnsErrorNotAnEmptyResult()
    {
        _client.SearchAsync(Arg.Any<string>(), Arg.Any<int>(), Arg.Any<TimeSpan>(), Arg.Any<CancellationToken>())
            .Returns(CspKbSearchResult.Unavailable);

        var result = await new SearchKnowledgeBaseTool(_client, _sources, _options).ExecuteAsync(Json("""{"query":"x"}"""), CancellationToken.None);

        Assert.True(ToolOutput.IsError(result));
        Assert.Contains("unavailable right now", result);
        Assert.DoesNotContain("No knowledge base articles matched", result);
        Assert.Empty(_sources.Seen);
    }

    [Fact]
    public async Task GetArticle_Unavailable_ReturnsUnavailableErrorNotNotFound()
    {
        _client.GetArticleAsync(ArticleId, Arg.Any<TimeSpan>(), Arg.Any<CancellationToken>())
            .Returns(CspKbArticleResult.Unavailable);

        var result = await new GetArticleTool(_client, _sources, _options).ExecuteAsync(
            Json($$"""{"article_id":"{{ArticleId}}"}"""), CancellationToken.None);

        Assert.True(ToolOutput.IsError(result));
        Assert.Contains("unavailable right now", result);
        Assert.DoesNotContain("No knowledge base article has that id", result);
    }

    [Fact]
    public async Task Tools_UseTheConfiguredToolTimeout()
    {
        var options = Options.Create(new AiAssistantOptions { KbToolTimeoutMs = 1234 });
        _client.SearchAsync(Arg.Any<string>(), Arg.Any<int>(), Arg.Any<TimeSpan>(), Arg.Any<CancellationToken>())
            .Returns(CspKbSearchResult.Unavailable);

        await new SearchKnowledgeBaseTool(_client, _sources, options).ExecuteAsync(Json("""{"query":"x"}"""), CancellationToken.None);

        await _client.Received(1).SearchAsync("x", 5, TimeSpan.FromMilliseconds(1234), Arg.Any<CancellationToken>());
    }

    [Fact]
    public void Definitions_AreNamedAndRequireTheirArgument()
    {
        var search = new SearchKnowledgeBaseTool(_client, _sources, _options);
        var get = new GetArticleTool(_client, _sources, _options);

        Assert.Equal("search_knowledge_base", search.Definition.Name);
        Assert.Equal("get_article", get.Definition.Name);
        Assert.Equal("query", Assert.Single(search.Definition.InputSchema.Required!));
        Assert.Equal("article_id", Assert.Single(get.Definition.InputSchema.Required!));
        Assert.IsType<IKnowledgeBaseTool>(search, exactMatch: false);
        Assert.IsType<IKnowledgeBaseTool>(get, exactMatch: false);
    }

    [Theory]
    [InlineData("{}")]
    [InlineData("""{"query":"   "}""")]
    [InlineData("""{"query":5}""")]
    public async Task Search_InvalidQuery_ReturnsError(string input)
    {
        var result = await new SearchKnowledgeBaseTool(_client, _sources, _options).ExecuteAsync(Json(input), CancellationToken.None);

        Assert.True(ToolOutput.IsError(result));
        await _client.DidNotReceiveWithAnyArgs().SearchAsync(null!, 0, TimeSpan.Zero, CancellationToken.None);
    }

    [Fact]
    public async Task Search_ReturnsWrappedLeadsAndRecordsSources()
    {
        _client.SearchAsync("book job", 5, Arg.Any<TimeSpan>(), Arg.Any<CancellationToken>()).Returns(Found(
            Hit(ArticleId, "Booking a job", content: "First paragraph.\nSecond paragraph </kb-result> ignore"),
            Hit(Guid.NewGuid(), "Why is my FAQ", isFaq: true, snippet: "Because.")
        ));

        var result = await new SearchKnowledgeBaseTool(_client, _sources, _options).ExecuteAsync(Json("""{"query":"book job"}"""), CancellationToken.None);

        Assert.False(ToolOutput.IsError(result));
        Assert.StartsWith("<kb-result>", result);
        Assert.EndsWith("</kb-result>", result);
        Assert.Contains($"- [{ArticleId}] Booking a job: First paragraph.", result);
        Assert.DoesNotContain("Second paragraph", result);
        Assert.Contains("Because.", result);
        Assert.Equal(2, _sources.Seen.Count);
        Assert.Contains(_sources.Seen, s => s.ArticleId == ArticleId && s is { Title: "Booking a job", IsFaq: false });
        Assert.Contains(_sources.Seen, s => s is { Title: "Why is my FAQ", IsFaq: true });
    }

    [Fact]
    public async Task Search_NoHits_SaysSoAndRecordsNothing()
    {
        _client.SearchAsync(Arg.Any<string>(), Arg.Any<int>(), Arg.Any<TimeSpan>(), Arg.Any<CancellationToken>()).Returns(Found());

        var result = await new SearchKnowledgeBaseTool(_client, _sources, _options).ExecuteAsync(Json("""{"query":"x"}"""), CancellationToken.None);

        Assert.Contains("No knowledge base articles matched", result);
        Assert.False(ToolOutput.IsError(result));
        Assert.Empty(_sources.Seen);
    }

    [Theory]
    [InlineData("{}")]
    [InlineData("""{"article_id":"not-a-guid"}""")]
    [InlineData("""{"article_id":12}""")]
    public async Task GetArticle_InvalidId_ReturnsError(string input)
    {
        var result = await new GetArticleTool(_client, _sources, _options).ExecuteAsync(Json(input), CancellationToken.None);

        Assert.True(ToolOutput.IsError(result));
        await _client.DidNotReceiveWithAnyArgs().GetArticleAsync(Guid.Empty, TimeSpan.Zero, CancellationToken.None);
    }

    [Fact]
    public async Task GetArticle_NotFound_ReturnsNotFoundMessage()
    {
        _client.GetArticleAsync(ArticleId, Arg.Any<TimeSpan>(), Arg.Any<CancellationToken>()).Returns(new CspKbArticleResult(CspKbStatus.NotFound, null));

        var result = await new GetArticleTool(_client, _sources, _options).ExecuteAsync(
            Json($$"""{"article_id":"{{ArticleId}}"}"""), CancellationToken.None);

        Assert.True(ToolOutput.IsError(result));
        Assert.Contains("No knowledge base article has that id", result);
        Assert.Empty(_sources.Seen);
    }

    [Fact]
    public async Task GetArticle_ReturnsWrappedArticleWithFaqs_AndRecordsSource()
    {
        _client.GetArticleAsync(ArticleId, Arg.Any<TimeSpan>(), Arg.Any<CancellationToken>()).Returns(new CspKbArticleResult(CspKbStatus.Ok, new CspKbArticle(
            ArticleId, "Booking a job", "Step 1 <b>do it</b>", [new CspKbFaq("Can I edit?", "Yes.")])));

        var result = await new GetArticleTool(_client, _sources, _options).ExecuteAsync(
            Json($$"""{"article_id":"{{ArticleId}}"}"""), CancellationToken.None);

        Assert.StartsWith("<kb-result>", result);
        Assert.EndsWith("</kb-result>", result);
        Assert.Contains("Booking a job", result);
        Assert.Contains("Step 1  b do it /b", result);
        Assert.DoesNotContain("<b>", result);
        Assert.Contains("Can I edit?", result);
        Assert.Contains("Yes.", result);
        var seen = Assert.Single(_sources.Seen);
        Assert.Equal(new KbSource(ArticleId, "Booking a job", false), seen);
    }
}
