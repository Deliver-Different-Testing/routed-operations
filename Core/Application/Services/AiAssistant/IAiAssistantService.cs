namespace RoutedOperations.Core.Application.Services.AiAssistant;

public interface IAiAssistantService
{
    IAsyncEnumerable<AiAssistantStreamEvent> ChatStreamAsync(AiChatRequest request, CancellationToken ct);
}
