using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using RoutedOperations.Core.Application.Services.AiAssistant;
using System.Diagnostics;
using System.Net;
using System.Text;
using Microsoft.Extensions.Options;

namespace RoutedOperations.Tests.Services.AiAssistant;

public class CspKnowledgeClientTests
{
    private static readonly Guid ArticleId = Guid.Parse("11111111-2222-3333-4444-555555555555");
    private static readonly TimeSpan Budget = TimeSpan.FromSeconds(2);

    private readonly StubHandler _handler = new();
    private readonly CspKnowledgeCircuit _circuit = new();
    private readonly FakeTokenProvider _tokens = new();

    private CspKnowledgeClient CreateSut(string? baseUrl = "https://csp.example.com/") =>
        new(new HttpClient(_handler), Options.Create(new CspKnowledgeOptions { BaseUrl = baseUrl }), _tokens, _circuit);

    private static HttpResponseMessage Json(string json, HttpStatusCode status = HttpStatusCode.OK) =>
        new(status) { Content = new StringContent(json, Encoding.UTF8, "application/json") };

    [Theory]
    [InlineData(null, true)]
    [InlineData("", true)]
    [InlineData("https://csp.example.com", false)]
    public async Task Unconfigured_MakesNoCall(string? baseUrl, bool providerConfigured)
    {
        _tokens.Configured = providerConfigured;
        var sut = CreateSut(baseUrl);

        var search = await sut.SearchAsync("how do I book", 3, Budget, CancellationToken.None);
        var article = await sut.GetArticleAsync(ArticleId, Budget, CancellationToken.None);

        Assert.False(sut.IsConfigured);
        Assert.Equal(CspKbStatus.Unavailable, search.Status);
        Assert.Equal(CspKbStatus.Unavailable, article.Status);
        Assert.Empty(_handler.Requests);
    }

    [Fact]
    public async Task SearchAsync_SendsBearerAndEncodedQuery_AndMapsHits()
    {
        _handler.Responder = _ => Json($$"""
            [{"articleId":"{{ArticleId}}","title":"Booking a job","snippet":"snip","layer":"Public","categoryName":"Jobs","isFaq":true,"score":1.5,"content":"Full text"}]
            """);

        var result = await CreateSut().SearchAsync("book & track?", 3, Budget, CancellationToken.None);

        var request = Assert.Single(_handler.Requests);
        Assert.Equal("https://csp.example.com/api/v1/knowledge/search?q=book%20%26%20track%3F&limit=3", request.RequestUri!.AbsoluteUri);
        Assert.Equal("Bearer tok-1", request.Headers.Authorization!.ToString());
        Assert.Equal(CspKbStatus.Ok, result.Status);
        var hit = Assert.Single(result.Hits);
        Assert.Equal(ArticleId, hit.ArticleId);
        Assert.Equal("Booking a job", hit.Title);
        Assert.Equal("snip", hit.Snippet);
        Assert.Equal("Jobs", hit.CategoryName);
        Assert.True(hit.IsFaq);
        Assert.Equal(1.5, hit.Score);
        Assert.Equal("Full text", hit.Content);
    }

    [Fact]
    public async Task SearchAsync_EmptyArray_IsOkWithNoHits_NotUnavailable()
    {
        _handler.Responder = _ => Json("[]");

        var result = await CreateSut().SearchAsync("q", 3, Budget, CancellationToken.None);

        Assert.Equal(CspKbStatus.Ok, result.Status);
        Assert.Empty(result.Hits);
    }

    [Fact]
    public async Task GetArticleAsync_SendsBearer_AndMapsArticleWithFaqs()
    {
        _handler.Responder = _ => Json($$"""
            {"articleId":"{{ArticleId}}","title":"Booking a job","content":"Steps","faqs":[{"question":"Q?","answer":"A."}]}
            """);

        var result = await CreateSut().GetArticleAsync(ArticleId, Budget, CancellationToken.None);

        var request = Assert.Single(_handler.Requests);
        Assert.Equal($"https://csp.example.com/api/v1/knowledge/articles/{ArticleId}", request.RequestUri!.AbsoluteUri);
        Assert.Equal("Bearer tok-1", request.Headers.Authorization!.ToString());
        Assert.Equal(CspKbStatus.Ok, result.Status);
        Assert.Equal("Booking a job", result.Article!.Title);
        Assert.Equal("Steps", result.Article.Content);
        Assert.Equal("Q?", Assert.Single(result.Article.Faqs!).Question);
    }

    [Fact]
    public async Task GetArticleAsync_404_IsNotFound_NotUnavailable()
    {
        _handler.Responder = _ => Json("{}", HttpStatusCode.NotFound);

        var result = await CreateSut().GetArticleAsync(ArticleId, Budget, CancellationToken.None);

        Assert.Equal(CspKbStatus.NotFound, result.Status);
        Assert.Null(result.Article);
        Assert.False(_circuit.IsOpen);
    }

    [Fact]
    public async Task GetArticleAsync_403_IsNotFound_AndDoesNotOpenCircuit()
    {
        _handler.Responder = _ => Json("{}", HttpStatusCode.Forbidden);

        var result = await CreateSut().GetArticleAsync(ArticleId, Budget, CancellationToken.None);

        Assert.Equal(CspKbStatus.NotFound, result.Status);
        Assert.False(_circuit.IsOpen);
    }

    [Fact]
    public async Task SearchAsync_403_OpensCircuit()
    {
        _handler.Responder = _ => Json("{}", HttpStatusCode.Forbidden);

        var result = await CreateSut().SearchAsync("q", 3, Budget, CancellationToken.None);

        Assert.Equal(CspKbStatus.Unavailable, result.Status);
        Assert.True(_circuit.IsOpen);
    }

    [Theory]
    [InlineData(HttpStatusCode.InternalServerError)]
    [InlineData(HttpStatusCode.BadGateway)]
    [InlineData(HttpStatusCode.Unauthorized)]
    [InlineData(HttpStatusCode.Forbidden)]
    [InlineData(HttpStatusCode.NotFound)]
    public async Task Search_NonSuccess_IsUnavailable(HttpStatusCode status)
    {
        _handler.Responder = _ => Json("{}", status);

        var result = await CreateSut().SearchAsync("q", 3, Budget, CancellationToken.None);

        Assert.Equal(CspKbStatus.Unavailable, result.Status);
        Assert.Empty(result.Hits);
    }

    [Theory]
    [InlineData(HttpStatusCode.InternalServerError)]
    [InlineData(HttpStatusCode.Unauthorized)]
    public async Task GetArticle_NonSuccess_IsUnavailable(HttpStatusCode status)
    {
        _handler.Responder = _ => Json("{}", status);

        var result = await CreateSut().GetArticleAsync(ArticleId, Budget, CancellationToken.None);

        Assert.Equal(CspKbStatus.Unavailable, result.Status);
    }

    [Fact]
    public async Task BadJson_IsUnavailable()
    {
        _handler.Responder = _ => Json("not json");
        var sut = CreateSut();

        Assert.Equal(CspKbStatus.Unavailable, (await sut.SearchAsync("q", 3, Budget, CancellationToken.None)).Status);
        Assert.Equal(CspKbStatus.Unavailable, (await sut.GetArticleAsync(ArticleId, Budget, CancellationToken.None)).Status);
    }

    [Fact]
    public async Task ConnectionRefused_IsUnavailable()
    {
        _handler.Responder = _ => throw new HttpRequestException("Connection refused");
        var sut = CreateSut();

        Assert.Equal(CspKbStatus.Unavailable, (await sut.SearchAsync("q", 3, Budget, CancellationToken.None)).Status);
        Assert.Equal(CspKbStatus.Unavailable, (await sut.GetArticleAsync(ArticleId, Budget, CancellationToken.None)).Status);
    }

    [Fact]
    public async Task SlowResponse_IsCutOffAtThePerCallBudget_AndIsUnavailable()
    {
        _handler.Async = async (_, ct) =>
        {
            await Task.Delay(Timeout.Infinite, ct);
            return Json("[]");
        };
        var clock = Stopwatch.StartNew();

        var result = await CreateSut().SearchAsync("q", 3, TimeSpan.FromMilliseconds(150), CancellationToken.None);

        Assert.Equal(CspKbStatus.Unavailable, result.Status);
        Assert.True(clock.Elapsed < TimeSpan.FromSeconds(2), $"took {clock.Elapsed}");
    }

    [Fact]
    public async Task CallerCancellation_Propagates()
    {
        _handler.Async = async (_, ct) =>
        {
            await Task.Delay(Timeout.Infinite, ct);
            return Json("[]");
        };
        using var cts = new CancellationTokenSource();
        var sut = CreateSut();

        var pending = sut.SearchAsync("q", 3, TimeSpan.FromSeconds(30), cts.Token);
        await cts.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => pending);
        Assert.False(_circuit.IsOpen);
    }

    [Fact]
    public async Task NullToken_MakesNoHttpCall_AndIsUnavailable()
    {
        _tokens.Token = null;
        var sut = CreateSut();

        Assert.Equal(CspKbStatus.Unavailable, (await sut.SearchAsync("q", 3, Budget, CancellationToken.None)).Status);
        Assert.Equal(CspKbStatus.Unavailable, (await sut.GetArticleAsync(ArticleId, Budget, CancellationToken.None)).Status);
        Assert.Empty(_handler.Requests);
    }

    [Fact]
    public async Task RepeatedNullTokens_OpenTheCircuit()
    {
        _tokens.Token = null;
        var sut = CreateSut();

        for (var i = 0; i < CspKnowledgeCircuit.TransientFailureThreshold; i++)
        {
            await sut.SearchAsync("q", 3, Budget, CancellationToken.None);
        }

        Assert.True(_circuit.IsOpen);
    }

    [Fact]
    public async Task Unauthorized_InvalidatesAndRetriesOnceWithFreshToken()
    {
        _tokens.Tokens.Enqueue("stale");
        _tokens.Tokens.Enqueue("fresh");
        _handler.Responder = r => r.Headers.Authorization!.Parameter == "fresh" ? Json("[]") : Json("{}", HttpStatusCode.Unauthorized);

        var result = await CreateSut().SearchAsync("q", 3, Budget, CancellationToken.None);

        Assert.Equal(CspKbStatus.Ok, result.Status);
        Assert.Equal(1, _tokens.Invalidations);
        Assert.Equal(["stale", "fresh"], _handler.Requests.Select(r => r.Headers.Authorization!.Parameter));
        Assert.False(_circuit.IsOpen);
    }

    [Fact]
    public async Task SecondUnauthorized_IsPermanentFailure_AfterExactlyOneRetry()
    {
        _handler.Responder = _ => Json("{}", HttpStatusCode.Unauthorized);

        var result = await CreateSut().SearchAsync("q", 3, Budget, CancellationToken.None);

        Assert.Equal(CspKbStatus.Unavailable, result.Status);
        Assert.Equal(2, _handler.Requests.Count);
        Assert.True(_circuit.IsOpen);
    }

    [Fact]
    public async Task Forbidden_IsPermanentFailure_WithoutRetry()
    {
        _handler.Responder = _ => Json("{}", HttpStatusCode.Forbidden);

        var result = await CreateSut().SearchAsync("q", 3, Budget, CancellationToken.None);

        Assert.Equal(CspKbStatus.Unavailable, result.Status);
        Assert.Single(_handler.Requests);
        Assert.Equal(0, _tokens.Invalidations);
        Assert.True(_circuit.IsOpen);
    }

    [Fact]
    public async Task OpenCircuit_MakesNoHttpCall()
    {
        _handler.Responder = _ => Json("{}", HttpStatusCode.NotFound);
        var sut = CreateSut();
        await sut.SearchAsync("q", 3, Budget, CancellationToken.None);
        Assert.True(_circuit.IsOpen);
        var callsSoFar = _handler.Requests.Count;

        var search = await sut.SearchAsync("q", 3, Budget, CancellationToken.None);
        var article = await sut.GetArticleAsync(ArticleId, Budget, CancellationToken.None);

        Assert.Equal(CspKbStatus.Unavailable, search.Status);
        Assert.Equal(CspKbStatus.Unavailable, article.Status);
        Assert.Equal(callsSoFar, _handler.Requests.Count);
    }

    [Fact]
    public async Task RepeatedTransientFailures_OpenTheCircuit()
    {
        _handler.Responder = _ => Json("{}", HttpStatusCode.InternalServerError);
        var sut = CreateSut();

        for (var i = 0; i < CspKnowledgeCircuit.TransientFailureThreshold - 1; i++)
        {
            await sut.SearchAsync("q", 3, Budget, CancellationToken.None);
            Assert.False(_circuit.IsOpen);
        }

        await sut.SearchAsync("q", 3, Budget, CancellationToken.None);

        Assert.True(_circuit.IsOpen);
    }

    private sealed class FakeTokenProvider : IServiceTokenProvider
    {
        public bool Configured { get; set; } = true;
        public string? Token { get; set; } = "tok-1";
        public Queue<string> Tokens { get; } = new();
        public int Invalidations { get; private set; }

        public bool IsConfigured => Configured;

        public Task<string?> GetTokenAsync(CancellationToken ct)
        {
            return Task.FromResult(Tokens.Count > 0 ? Tokens.Dequeue() : Token);
        }

        public void Invalidate() => Invalidations++;
    }

    private sealed class StubHandler : HttpMessageHandler
    {
        public List<HttpRequestMessage> Requests { get; } = [];
        public Func<HttpRequestMessage, HttpResponseMessage> Responder { get; set; } = _ => Json("[]");
        public Func<HttpRequestMessage, CancellationToken, Task<HttpResponseMessage>>? Async { get; set; }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Requests.Add(request);
            return Async is null ? Responder(request) : await Async(request, cancellationToken);
        }
    }
}
