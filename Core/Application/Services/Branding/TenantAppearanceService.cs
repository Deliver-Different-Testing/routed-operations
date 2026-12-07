using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Domain;

namespace RoutedOperations.Core.Application.Services.Branding;

/// <summary>
/// Reads the tenant's Branding (tblSetting.AppearanceDefaultsJson), which the
/// configurator's Branding page owns. Read-only here: the SPA themes itself
/// from it. Anything malformed counts as "not configured" so a bad row can
/// never reach the theme.
/// </summary>
public class TenantAppearanceService(IDbContextFactory<DynamicDespatchDbContext> contextFactory)
    : BaseService(contextFactory)
{
    private static readonly Regex Hex = new(@"\A#[0-9a-fA-F]{6}\z",RegexOptions.Compiled);
    private static readonly string[] Contrasts = ["auto", "standard", "high"];
    private static readonly string[] ColourFields = ["primary", "secondary", "textLight", "textDark"];

    /// <summary>The validated blob, or null when nothing (valid) is set.</summary>
    public async Task<Dictionary<string, string>?> GetAsync()
    {
        var json = await Context.TblSettings
            .AsNoTracking()
            .Select(s => s.AppearanceDefaultsJson)
            .FirstOrDefaultAsync();
        return Parse(json);
    }

    public static Dictionary<string, string>? Parse(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
        {
            return null;
        }

        try
        {
            using var doc = JsonDocument.Parse(json);
            if (doc.RootElement.ValueKind != JsonValueKind.Object)
            {
                return null;
            }

            var result = new Dictionary<string, string>();
            foreach (var prop in doc.RootElement.EnumerateObject())
            {
                if (prop.Value.ValueKind != JsonValueKind.String)
                {
                    continue;
                }

                var value = prop.Value.GetString() ?? "";
                var name = ColourFields.FirstOrDefault(f => string.Equals(f, prop.Name, StringComparison.OrdinalIgnoreCase));
                if (name != null && Hex.IsMatch(value))
                {
                    result[name] = value;
                }
                else if (string.Equals(prop.Name, "contrast", StringComparison.OrdinalIgnoreCase) && Contrasts.Contains(value))
                {
                    result["contrast"] = value;
                }
            }
            return result.Count == 0 ? null : result;
        }
        catch (JsonException)
        {
            return null;
        }
    }
}
