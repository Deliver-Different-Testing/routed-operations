using RoutedOperations.Core.Application.Services.BulkPolygon;

namespace RoutedOperations.Tests.Services.BulkPolygon;

/// <summary>
/// Shared-border spec 3.1: the zone-clash message gives the overlap in m² below
/// 10,000 m² and in hectares at or above it, so an operator can tell a sliver
/// from a real overlap at a glance.
/// </summary>
public class ZoneOverlapAreaFormatTests
{
    [Theory]
    [InlineData(846.2, "850 m²")]
    [InlineData(1234.0, "1,230 m²")]
    [InlineData(9_994.0, "9,990 m²")]
    [InlineData(10_000.0, "1 ha")]
    [InlineData(12_345.0, "1.2 ha")]
    [InlineData(97_627.8, "9.8 ha")]
    public void Area_switches_from_square_metres_to_hectares_at_one_hectare(double m2, string expected) =>
        Assert.Equal(expected, BulkPolygonService.FormatOverlapArea(m2));

    /// <summary>
    /// Review C5 + C6 (Kevin, 2026-12-10). The unit is chosen on the ROUNDED
    /// value, so nothing ever reads "10,000 m²" (which an operator would take
    /// for 1 ha while the message says m²), and hectares carry a thousands
    /// separator like square metres do. The smallest overlap that can be
    /// refused (just over 500 m²) still reads as a plain number.
    /// </summary>
    [Theory]
    [InlineData(500.4, "500 m²")]
    [InlineData(9_995.0, "1 ha")]
    [InlineData(9_999.9, "1 ha")]
    [InlineData(12_345_678.0, "1,234.6 ha")]
    public void Unit_is_picked_on_the_rounded_value_and_hectares_get_a_thousands_separator(double m2, string expected) =>
        Assert.Equal(expected, BulkPolygonService.FormatOverlapArea(m2));
}
