using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using RoutedOperations.Core.Application.Services.AiAssistant;
using System.Net;
using System.Text;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;

namespace RoutedOperations.Tests.Services.AiAssistant;

public sealed class CspTokenProviderTests : IDisposable
{
    private readonly string _assertionPath = Path.Combine(Path.GetTempPath(), $"csp-token-{Guid.NewGuid():N}");
    private readonly StubHandler _handler = new();
    private readonly FakeTime _time = new();

    public CspTokenProviderTests() => File.WriteAllText(_assertionPath, "assertion-1\n");

    public void Dispose()
    {
        if (File.Exists(_assertionPath))
        {
            File.Delete(_assertionPath);
        }
    }

    private CspTokenProvider CreateSut(
        string? cspUrl = "https://csp.example.com/",
        string? clientSecret = null,
        string environment = "Production",
        string? assertionPath = null) =>
        new(
            new HttpClient(_handler),
            Options.Create(new ServiceAuthOptions { AssertionPath = assertionPath ?? _assertionPath, ClientSecret = clientSecret }),
            Options.Create(new CspKnowledgeOptions { BaseUrl = cspUrl }),
            new FakeEnv(environment),
            _time);

    private static HttpResponseMessage Token(string token, int expiresIn = 3600) =>
        new(HttpStatusCode.OK)
        {
            Content = new StringContent($$"""{"access_token":"{{token}}","token_type":"Bearer","expires_in":{{expiresIn}}}""", Encoding.UTF8, "application/json")
        };

    [Fact]
    public async Task Deployed_PostsTokenExchangeForm_WithNoAuthorizationHeader()
    {
        _handler.Responder = _ => Token("t1");

        var token = await CreateSut().GetTokenAsync(CancellationToken.None);

        Assert.Equal("t1", token);
        var request = Assert.Single(_handler.Requests);
        Assert.Equal(HttpMethod.Post, request.Method);
        Assert.Equal("https://csp.example.com/api/v1/knowledge/token", request.Uri);
        Assert.Equal("application/x-www-form-urlencoded", request.ContentType);
        Assert.Null(request.Authorization);
        Assert.Equal(
        [
            "grant_type=urn:ietf:params:oauth:grant-type:token-exchange",
            "subject_token=assertion-1",
            "subject_token_type=urn:ietf:params:oauth:token-type:jwt",
            "audience=csp"
        ], request.Form);
    }

    [Fact]
    public async Task Deployed_ReadsAssertionFileOnEveryTokenRequest()
    {
        _handler.Responder = _ => Token("t", 3600);
        var sut = CreateSut();

        await sut.GetTokenAsync(CancellationToken.None);
        await File.WriteAllTextAsync(_assertionPath, "assertion-2");
        _time.Advance(TimeSpan.FromSeconds(3600));
        await sut.GetTokenAsync(CancellationToken.None);

        Assert.Contains("subject_token=assertion-1", _handler.Requests[0].Form);
        Assert.Contains("subject_token=assertion-2", _handler.Requests[1].Form);
    }

    [Fact]
    public async Task Development_WithSecret_PostsFormWithoutAuthorizationHeader()
    {
        _handler.Responder = _ => Token("t1");

        await CreateSut(clientSecret: "dev-secret", environment: "Development").GetTokenAsync(CancellationToken.None);

        var request = Assert.Single(_handler.Requests);
        Assert.Equal("https://csp.example.com/api/v1/knowledge/token", request.Uri);
        Assert.Equal("application/x-www-form-urlencoded", request.ContentType);
        Assert.Null(request.Authorization);
        Assert.Equal(["grant_type=client_credentials", "client_id=routedoperations", "client_secret=dev-secret"], request.Form);
    }

    [Fact]
    public async Task Development_WithSecret_DoesNotNeedAssertionFile()
    {
        _handler.Responder = _ => Token("t1");

        var sut = CreateSut(clientSecret: "dev-secret", environment: "Development", assertionPath: _assertionPath + ".missing");

        Assert.Equal("t1", await sut.GetTokenAsync(CancellationToken.None));
    }

    [Fact]
    public async Task Production_IgnoresDevSecret()
    {
        _handler.Responder = _ => Token("t1");

        await CreateSut(clientSecret: "dev-secret", environment: "Production").GetTokenAsync(CancellationToken.None);

        var request = Assert.Single(_handler.Requests);
        Assert.Contains("subject_token=assertion-1", request.Form);
        Assert.DoesNotContain(request.Form, f => f.StartsWith("client_secret"));
        Assert.Null(request.Authorization);
    }

    [Theory]
    [InlineData("https://csp", "Production", null, true, true)]
    [InlineData("", "Production", null, true, false)]
    [InlineData(null, "Production", null, true, false)]
    [InlineData("https://csp", "Production", null, false, false)]
    [InlineData("https://csp", "Production", "secret", false, false)]
    [InlineData("https://csp", "Development", "secret", false, true)]
    [InlineData("", "Development", "secret", false, false)]
    public void IsConfigured_RequiresCspUrlAndCredential(string? cspUrl, string env, string? secret, bool fileExists, bool expected)
    {
        var path = fileExists ? _assertionPath : _assertionPath + ".missing";

        Assert.Equal(expected, CreateSut(cspUrl, secret, env, path).IsConfigured);
    }

    [Fact]
    public async Task OneHourToken_RefreshesFiveMinutesBeforeExpiry()
    {
        var n = 0;
        _handler.Responder = _ => Token($"t{++n}", 3600);
        var sut = CreateSut();

        Assert.Equal("t1", await sut.GetTokenAsync(CancellationToken.None));
        _time.Advance(TimeSpan.FromSeconds(3299));
        Assert.Equal("t1", await sut.GetTokenAsync(CancellationToken.None));
        Assert.Single(_handler.Requests);

        _time.Advance(TimeSpan.FromSeconds(1));
        Assert.Equal("t2", await sut.GetTokenAsync(CancellationToken.None));
        Assert.Equal(2, _handler.Requests.Count);
    }

    [Fact]
    public async Task ShortToken_RefreshesAtHalfLife()
    {
        var n = 0;
        _handler.Responder = _ => Token($"t{++n}", 600);
        var sut = CreateSut();

        Assert.Equal("t1", await sut.GetTokenAsync(CancellationToken.None));
        _time.Advance(TimeSpan.FromSeconds(299));
        Assert.Equal("t1", await sut.GetTokenAsync(CancellationToken.None));

        _time.Advance(TimeSpan.FromSeconds(1));
        Assert.Equal("t2", await sut.GetTokenAsync(CancellationToken.None));
    }

    [Fact]
    public async Task TokenJustOverTenMinutes_RefreshesFiveMinutesBeforeExpiry()
    {
        var n = 0;
        _handler.Responder = _ => Token($"t{++n}", 601);
        var sut = CreateSut();

        await sut.GetTokenAsync(CancellationToken.None);
        _time.Advance(TimeSpan.FromSeconds(300));

        Assert.Equal("t1", await sut.GetTokenAsync(CancellationToken.None));
        _time.Advance(TimeSpan.FromSeconds(1));
        Assert.Equal("t2", await sut.GetTokenAsync(CancellationToken.None));
    }

    [Fact]
    public async Task Invalidate_ForcesNewRequest()
    {
        var n = 0;
        _handler.Responder = _ => Token($"t{++n}");
        var sut = CreateSut();
        await sut.GetTokenAsync(CancellationToken.None);

        sut.Invalidate();

        Assert.Equal("t2", await sut.GetTokenAsync(CancellationToken.None));
    }

    [Fact]
    public async Task ConcurrentCallers_ShareOneRequest()
    {
        var release = new TaskCompletionSource();
        _handler.Async = async (_, _) =>
        {
            await release.Task;
            return Token("t1");
        };
        var sut = CreateSut();

        var calls = Enumerable.Range(0, 10).Select(_ => sut.GetTokenAsync(CancellationToken.None)).ToArray();
        await Task.Delay(50);
        release.SetResult();
        var results = await Task.WhenAll(calls);

        Assert.All(results, r => Assert.Equal("t1", r));
        Assert.Single(_handler.Requests);
    }

    [Fact]
    public async Task MissingAssertionFile_ReturnsNull_WithoutCallingCsp()
    {
        var sut = CreateSut(assertionPath: _assertionPath + ".missing");

        Assert.Null(await sut.GetTokenAsync(CancellationToken.None));
        Assert.Empty(_handler.Requests);
    }

    [Fact]
    public async Task EmptyAssertionFile_ReturnsNull_WithoutCallingCsp()
    {
        await File.WriteAllTextAsync(_assertionPath, " \n");

        Assert.Null(await CreateSut().GetTokenAsync(CancellationToken.None));
        Assert.Empty(_handler.Requests);
    }

    [Fact]
    public async Task MissingBaseUrl_ReturnsNull_WithoutCallingCsp()
    {
        Assert.Null(await CreateSut(cspUrl: null).GetTokenAsync(CancellationToken.None));
        Assert.Empty(_handler.Requests);
    }

    [Theory]
    [InlineData(HttpStatusCode.BadRequest)]
    [InlineData(HttpStatusCode.Unauthorized)]
    [InlineData(HttpStatusCode.Forbidden)]
    [InlineData(HttpStatusCode.NotFound)]
    [InlineData(HttpStatusCode.InternalServerError)]
    public async Task NonSuccess_ReturnsNull(HttpStatusCode status)
    {
        _handler.Responder = _ => new HttpResponseMessage(status) { Content = new StringContent("""{"error":"invalid_client"}""") };

        Assert.Null(await CreateSut().GetTokenAsync(CancellationToken.None));
    }

    [Theory]
    [InlineData("not json")]
    [InlineData("{}")]
    [InlineData("""{"access_token":"x","expires_in":0}""")]
    public async Task BadBody_ReturnsNull(string body)
    {
        _handler.Responder = _ => new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(body, Encoding.UTF8, "application/json") };

        Assert.Null(await CreateSut().GetTokenAsync(CancellationToken.None));
    }

    [Theory]
    [InlineData("bearer", true)]
    [InlineData("BEARER", true)]
    [InlineData("DPoP", false)]
    [InlineData("", false)]
    public async Task TokenType_MustBeBearerCaseInsensitive(string tokenType, bool accepted)
    {
        _handler.Responder = _ => new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent($$"""{"access_token":"t1","issued_token_type":"urn:ietf:params:oauth:token-type:access_token","token_type":"{{tokenType}}","expires_in":3600}""", Encoding.UTF8, "application/json")
        };

        Assert.Equal(accepted ? "t1" : null, await CreateSut().GetTokenAsync(CancellationToken.None));
    }

    [Fact]
    public async Task NetworkError_ReturnsNull_AndFailureIsNotCached()
    {
        _handler.Responder = _ => throw new HttpRequestException("refused");
        var sut = CreateSut();

        Assert.Null(await sut.GetTokenAsync(CancellationToken.None));

        _handler.Responder = _ => Token("t1");
        Assert.Equal("t1", await sut.GetTokenAsync(CancellationToken.None));
    }

    [Fact]
    public async Task InternalTimeout_ReturnsNull()
    {
        _handler.Async = async (_, ct) =>
        {
            await Task.Delay(Timeout.Infinite, ct);
            return Token("t");
        };

        var token = await CreateSut().GetTokenAsync(CancellationToken.None);

        Assert.Null(token);
    }

    [Fact]
    public async Task CallerCancellation_Propagates()
    {
        _handler.Async = async (_, ct) =>
        {
            await Task.Delay(Timeout.Infinite, ct);
            return Token("t");
        };
        using var cts = new CancellationTokenSource();

        var pending = CreateSut().GetTokenAsync(cts.Token);
        await cts.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => pending);
    }

    private sealed record Captured(HttpMethod Method, string Uri, string? ContentType, string? Authorization, string[] Form);

    private sealed class StubHandler : HttpMessageHandler
    {
        private readonly List<Captured> _requests = [];

        public List<Captured> Requests
        {
            get
            {
                lock (_requests)
                {
                    return [.. _requests];
                }
            }
        }

        public Func<HttpRequestMessage, HttpResponseMessage> Responder { get; set; } = _ => Token("t");
        public Func<HttpRequestMessage, CancellationToken, Task<HttpResponseMessage>>? Async { get; set; }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var body = request.Content is null ? string.Empty : await request.Content.ReadAsStringAsync(cancellationToken);
            var form = body.Length == 0
                ? []
                : body.Split('&').Select(p => Uri.UnescapeDataString(p.Replace('+', ' '))).ToArray();
            lock (_requests)
            {
                _requests.Add(new Captured(
                    request.Method,
                    request.RequestUri!.AbsoluteUri,
                    request.Content?.Headers.ContentType?.MediaType,
                    request.Headers.Authorization?.ToString(),
                    form));
            }

            return Async is null ? Responder(request) : await Async(request, cancellationToken);
        }
    }

    private sealed class FakeTime : TimeProvider
    {
        private DateTimeOffset _now = new(2026, 10, 30, 0, 0, 0, TimeSpan.Zero);

        public override DateTimeOffset GetUtcNow() => _now;

        public void Advance(TimeSpan by) => _now += by;
    }

    private sealed class FakeEnv(string name) : IHostEnvironment
    {
        public string EnvironmentName { get; set; } = name;
        public string ApplicationName { get; set; } = "test";
        public string ContentRootPath { get; set; } = string.Empty;
        public Microsoft.Extensions.FileProviders.IFileProvider ContentRootFileProvider { get; set; } = null!;
    }
}
