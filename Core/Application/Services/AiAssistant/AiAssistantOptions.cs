namespace RoutedOperations.Core.Application.Services.AiAssistant;

public sealed class AiAssistantOptions
{
    public const string SectionName = "AiAssistant";

    public string Effort { get; init; } = "low";
    public int MaxTokens { get; init; } = 16000;
    public int MaxConversationMessages { get; set; } = 50;
    public int MaxToolRounds { get; set; } = 4;
    public int MaxToolCallsPerTurn { get; set; } = 10;
    public int MaxToolResultChars { get; set; } = 12000;
    public int MaxMessageChars { get; set; } = 8000;
    public int MaxConversationChars { get; set; } = 40000;
    public int MaxPageContextChars { get; init; } = 200;
    public int GroundingTimeoutMs { get; init; } = 2000;
    public int KbToolTimeoutMs { get; init; } = 5000;
}
