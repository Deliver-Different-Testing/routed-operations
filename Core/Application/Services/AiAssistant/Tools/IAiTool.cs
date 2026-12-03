using System.Threading;
using System.Threading.Tasks;
using System.Text.Json;
using Anthropic.Models.Beta.Messages;

using RoutedOperations.Core.Application.Services.AiAssistant;

namespace RoutedOperations.Core.Application.Services.AiAssistant.Tools;

public interface IAiTool
{
    BetaTool Definition { get; }
    Task<string> ExecuteAsync(JsonElement input, CancellationToken ct);
}