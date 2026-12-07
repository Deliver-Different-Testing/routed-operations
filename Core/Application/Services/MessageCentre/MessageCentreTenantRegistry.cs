// Tenants whose Message Centre has been used lately on this pod. The background
// refresh only works for these, so an idle tenant costs nothing. Another pod that
// also saw the tenant may refresh it too: the row lease keeps them apart.
using System.Collections.Concurrent;

namespace RoutedOperations.Core.Application.Services.MessageCentre;

public class MessageCentreTenantRegistry
{
    private static readonly TimeSpan ActiveFor = TimeSpan.FromHours(2);
    private readonly ConcurrentDictionary<string, DateTime> _seen = new();

    public void Touch(string? tenantId)
    {
        if (!string.IsNullOrEmpty(tenantId))
        {
            _seen[tenantId] = DateTime.UtcNow;
        }
    }

    /// <summary>Tenants seen within the window; older ones are dropped.</summary>
    public IReadOnlyList<string> Active()
    {
        var cutoff = DateTime.UtcNow - ActiveFor;
        foreach (var kv in _seen.Where(kv => kv.Value < cutoff).ToList()) _seen.TryRemove(kv.Key, out _);
        return _seen.Keys.ToList();
    }
}
