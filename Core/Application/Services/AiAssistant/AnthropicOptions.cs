using System.IO;

namespace RoutedOperations.Core.Application.Services.AiAssistant;

// Claude is reached with workload identity federation (see AnthropicConnection), shared by
// the chat and the document reviewers. The model is the chat's own (AiAssistant:Anthropic:Model),
// not ANTHROPIC_MODEL, which pins the reviewers to a model that supports forced tool_choice.
public sealed class AnthropicOptions
{
    public const string SectionName = "AiAssistant:Anthropic";

    public AnthropicFederationOptions Federation { get; init; } = new();
    public string Model { get; init; } = "claude-sonnet-5-5";
    public int TimeoutSeconds { get; init; } = 60;
    public int MaxRetries { get; set; } = 2;
}

// The Claude Console rule and service account the pod's token is exchanged under. None of
// these are secrets: the credential is the projected service-account token itself.
public sealed class AnthropicFederationOptions
{
    public string? RuleId { get; init; }
    public string? OrganizationId { get; init; }
    public string? ServiceAccountId { get; init; }
    public string? WorkspaceId { get; init; }
    public string IdentityTokenFile { get; init; } = "/var/run/secrets/anthropic.com/token";

    public bool IsConfigured =>
        !string.IsNullOrWhiteSpace(RuleId) && !string.IsNullOrWhiteSpace(OrganizationId) &&
        !string.IsNullOrWhiteSpace(ServiceAccountId);

    // Local dev has no projected token, so it is never connected.
    public bool IsConnected => IsConfigured && File.Exists(IdentityTokenFile);
}
