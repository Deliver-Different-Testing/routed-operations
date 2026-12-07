using System.Text.Json;
using Anthropic.Models.Beta.Messages;

namespace RoutedOperations.Core.Application.Services.AiAssistant.Tools;

public interface IAiTool
{
    BetaTool Definition { get; }
    Task<string> ExecuteAsync(JsonElement input, CancellationToken ct);
}