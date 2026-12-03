using System;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using Anthropic;
using Anthropic.Core;
using Anthropic.Credentials;
using Serilog;

namespace RoutedOperations.Core.Application.Services.AiAssistant;

// The pod's projected service-account token is exchanged for a short-lived Anthropic token
// (workload identity federation); there is no API key. One connection serves the chat's SDK
// client. Register it once as a singleton: each identity token can be exchanged only once,
// so a second connection reading the same token file would be refused (jti_reused).
public sealed class AnthropicConnection(AnthropicClient? client)
{
    public AnthropicClient? Client { get; } = client;

    public bool IsConnected => Client is not null;

    public static AnthropicConnection Create(AnthropicOptions options, HttpClient? httpClient = null)
    {
        var federation = options.Federation;
        if (!federation.IsConnected)
        {
            Log.Warning("Claude isn't connected (no workload identity token at {TokenFile}, or AiAssistant:Anthropic:Federation " +
                        "is incomplete): the Auto-mate chat is hidden", federation.IdentityTokenFile);
            return new AnthropicConnection(null);
        }

        Log.Information("Anthropic client authenticating via workload identity federation (rule {RuleId})", federation.RuleId);
        var token = new SharedAccessToken(new WorkloadIdentityCredentials(new WorkloadIdentityOptions
        {
            FederationRuleId = federation.RuleId!,
            OrganizationId = federation.OrganizationId,
            ServiceAccountId = federation.ServiceAccountId,
            WorkspaceId = string.IsNullOrWhiteSpace(federation.WorkspaceId) ? null : federation.WorkspaceId,
            IdentityTokenProvider = new FileIdentityTokenProvider(federation.IdentityTokenFile),
            HttpClient = httpClient
        }));
        var clientOptions = new ClientOptions
        {
            Timeout = TimeSpan.FromSeconds(options.TimeoutSeconds),
            MaxRetries = options.MaxRetries,
            Credentials = token
        };
        if (httpClient is not null)
        {
            clientOptions.HttpClient = httpClient;
        }

        return new AnthropicConnection(new AnthropicClient(clientOptions));
    }

    // Keeps the exchanged access token in one cache so the identity token is exchanged once per access token.
    private sealed class SharedAccessToken(IAccessTokenProvider inner) : IAccessTokenProvider
    {
        // Wider than the SDK's own 120s advisory window, so its refresh always gets a new token here.
        private static readonly TimeSpan RefreshBefore = TimeSpan.FromMinutes(5);

        private readonly SemaphoreSlim _gate = new(1, 1);
        private AccessToken? _cached;

        public async ValueTask<AccessToken> GetTokenAsync(bool forceRefresh, CancellationToken ct)
        {
            var seen = _cached;
            if (!forceRefresh && IsFresh(seen))
            {
                return seen!;
            }

            await _gate.WaitAsync(ct);
            try
            {
                // Another caller refreshed while this one waited: use theirs rather than exchange again.
                if (IsFresh(_cached) && (!forceRefresh || !ReferenceEquals(_cached, seen)))
                {
                    return _cached!;
                }

                _cached = await inner.GetTokenAsync(forceRefresh, ct);
                return _cached;
            }
            finally
            {
                _gate.Release();
            }
        }

        private static bool IsFresh(AccessToken? token) =>
            token is not null && (token.ExpiresAt is not { } expiresAt ||
                                  DateTimeOffset.FromUnixTimeSeconds(expiresAt) - DateTimeOffset.UtcNow > RefreshBefore);

        public void Dispose()
        {
            inner.Dispose();
            _gate.Dispose();
        }
    }
}
