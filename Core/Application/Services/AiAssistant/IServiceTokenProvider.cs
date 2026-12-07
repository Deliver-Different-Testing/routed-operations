namespace RoutedOperations.Core.Application.Services.AiAssistant;

public interface IServiceTokenProvider
{
    bool IsConfigured { get; }

    Task<string?> GetTokenAsync(CancellationToken ct);

    void Invalidate();
}
