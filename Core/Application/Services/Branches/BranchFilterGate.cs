using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Domain;
using Serilog;

namespace RoutedOperations.Core.Application.Services.Branches;

/// <summary>Tenant switch for the Route Viewer / Route Builder Branch filter (card kevin-route-runs-region-filter-2026-12-19).</summary>
public interface IBranchFilterGate
{
    Task<bool> IsEnabledAsync();
}

/// <summary>
/// Reads the tenant switch from dbo.AppConfig, the tenant feature-flag table Configurator maintains.
/// ON only when a row with ConfigKey 'RouteViewer.BranchFilter' is active and its value is 'true' or '1'.
/// No row = OFF (decision Q1: default OFF, nothing is seeded).
/// TODO(RVR-D5): the key does not follow the 'feature.*' naming Configurator's Feature Flags screen lists,
/// so the switch is set through the generic AppConfig admin until a product name for it is agreed.
/// Fails safe to OFF when the table cannot be read (no SELECT grant yet, or the table is missing).
/// </summary>
public class BranchFilterGate(IDbContextFactory<DynamicDespatchDbContext> contextFactory)
    : BaseService(contextFactory), IBranchFilterGate
{
    public const string ConfigKey = "RouteViewer.BranchFilter";

    private bool? _enabled;

    public async Task<bool> IsEnabledAsync()
    {
        if (_enabled.HasValue) return _enabled.Value;
        try
        {
            var values = await Context.AppConfigs.AsNoTracking()
                .Where(c => c.ConfigKey == ConfigKey && c.IsActive)
                .Select(c => c.ConfigValue)
                .ToListAsync();
            _enabled = values.Any(IsOn);
        }
        catch (SqlException ex)
        {
            Log.Warning(ex, "Branch filter gate: AppConfig not readable (Msg {Number}); treating {Key} as OFF", ex.Number, ConfigKey);
            _enabled = false;
        }
        return _enabled.Value;
    }

    public static bool IsOn(string? value)
    {
        var v = value?.Trim();
        return string.Equals(v, "true", StringComparison.OrdinalIgnoreCase) || v == "1";
    }
}
