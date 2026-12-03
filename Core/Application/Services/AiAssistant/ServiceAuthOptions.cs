namespace RoutedOperations.Core.Application.Services.AiAssistant;

public sealed class ServiceAuthOptions
{
    public const string SectionName = "ServiceAuth";

    public string ClientId { get; set; } = "routedoperations";
    public string AssertionPath { get; set; } = "/var/run/secrets/dfrnt/csp-token";
    public string? ClientSecret { get; set; }
}
