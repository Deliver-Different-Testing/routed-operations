using System;
using System.Security.Claims;

namespace RoutedOperations.Core.Application.Services.AiAssistant;

// Limits for the chat endpoint: each question costs a Claude call, so one person cannot run
// away with the bill. The window is per (tenant, user).
public static class AssistantRateLimit
{
    public const int PermitsPerWindow = 20;
    public static readonly TimeSpan Window = TimeSpan.FromMinutes(10);

    /// <summary>Tenant plus user, since Hub user ids are only unique within a tenant.</summary>
    public static string PartitionKey(ClaimsPrincipal? user)
    {
        var tenant = user?.FindFirst("CurrentTenantID")?.Value;
        var person = user?.FindFirst("ContactID")?.Value
                     ?? user?.FindFirst(ClaimTypes.Email)?.Value
                     ?? user?.Identity?.Name;
        return $"{tenant ?? "no-tenant"}:{person ?? "anonymous"}";
    }
}
