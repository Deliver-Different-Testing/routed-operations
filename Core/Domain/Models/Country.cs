using System.ComponentModel;

namespace RoutedOperations.Core.Domain.Models;

public enum Country
{
    [Description("NZ")] Nz = 1,
    [Description("US")] Us = 2,
    [Description("AU")] Au = 3
}

public static class CountryExtensions
{
    public static string GetDescription(this Country country)
    {
        var fieldInfo = country.GetType().GetField(country.ToString());
        var descriptionAttributes =
            (DescriptionAttribute[])fieldInfo?.GetCustomAttributes(typeof(DescriptionAttribute), false);

        return descriptionAttributes?.Length > 0 ? descriptionAttributes[0].Description : country.ToString();
    }
}

/// <summary>
/// The one place a tenant's CountryCode claim becomes a decision. Every
/// "is this US" copy answers NZ or US only; AU needs its own answer, so new
/// code asks here instead of adding another boolean.
/// </summary>
public static class TenantCountry
{
    public static Country? FromCode(string? code) =>
        code?.Trim().ToUpperInvariant() switch
        {
            "NZ" => Country.Nz,
            "US" => Country.Us,
            "AU" => Country.Au,
            _ => null
        };

    /// <summary>
    /// True for a US tenant. <paramref name="whenMissing"/> is the answer when
    /// the claim is absent (null): bulk import callers differ on it (the client
    /// list reads a missing country as US, the pricing paths as not US).
    /// </summary>
    public static bool IsUs(string? code, bool whenMissing = false) =>
        code is null ? whenMissing : FromCode(code) == Country.Us;

    public static bool IsNz(string? code) => FromCode(code) == Country.Nz;

    /// <summary>
    /// US and AU rows carry City/State/Zip as free text and are rated with
    /// the Excelerator proc; only NZ resolves suburbs from tucSuburb.
    /// </summary>
    public static bool UsesTextAddress(Country? country) => country is Country.Us or Country.Au;
}
