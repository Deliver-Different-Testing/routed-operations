using RoutedOperations.Core.Application.Services.BulkImport;
using RoutedOperations.Core.Domain.Despatch;
using RoutedOperations.Core.Domain.Models;

namespace RoutedOperations.Tests.Services.BulkImport;

// AU bulk upload: rows are priced on road km like the booking page, without
// needing a postcode, and AU state codes are never read as US states.
public class AuBulkRatingTests
{
    private static TblBulkJob SydneyRow(string? toPostcode = "2000") => new()
    {
        JobNumber = "J1",
        ClientId = 1,
        Speed = 421,
        BookTime = new DateTime(2026, 12, 8, 9, 0, 0),
        PickUpLatitude = "-33.8688",
        PickUpLongitude = "151.2093",
        DeliveryLatitude = "-33.9",
        DeliveryLongitude = "151.1",
        DeliveryAddressLine6 = "NSW",
        DeliveryAddressLine7 = toPostcode,
        ToPostCode = int.TryParse(toPostcode, out var z) ? z : 0,
        Qty = 1,
        Weight = 5m,
        Size = 3
    };

    [Theory]
    [InlineData(0f, 1)]         // a route came back under 1 km: the booking page bills 1 km
    [InlineData(999f, 1)]
    [InlineData(1000f, 1)]
    [InlineData(1499f, 1)]
    [InlineData(1500f, 2)]      // banker's rounding as WebAPI: 1.5 -> 2
    [InlineData(2500f, 2)]      // 2.5 -> 2 (even)
    [InlineData(61234f, 61)]
    public void Km_follow_the_booking_page_rule(float meters, int km) =>
        Assert.Equal(km, UsBulkRating.KmFromCarMeters(meters));

    [Fact]
    public void A_row_with_no_postcode_is_still_rated_on_distance_for_AU()
    {
        var origin = new UsRateOrigin("-33.8688", "151.2093", null, null);

        var request = UsBulkRating.BuildRequest(SydneyRow(toPostcode: null), origin, null, "NSW", 12, zipOptional: true);

        Assert.NotNull(request);
        Assert.Equal(0, request!.FromZipCode);
        Assert.Equal(0, request.ToZipCode);
        Assert.Equal(12, request.TotalDistance);
    }

    [Fact]
    public void A_row_with_no_postcode_is_still_unrated_for_US()
    {
        var origin = new UsRateOrigin("39.5", "-119.8", null, null);

        Assert.Null(UsBulkRating.BuildRequest(SydneyRow(toPostcode: null), origin, null, null, 12));
    }

    [Fact]
    public void A_0800_postcode_is_kept_as_800()
    {
        var origin = new UsRateOrigin("-33.8688", "151.2093", 2000, "NSW");

        var request = UsBulkRating.BuildRequest(SydneyRow("0800"), origin, "NSW", "NT", 12, zipOptional: true);

        Assert.Equal(800, request!.ToZipCode);
    }

    [Theory]
    [InlineData(100, 50, 50, 0.25)]       // cm to m3, as WebAPI Package.ResolveCubicMetres
    [InlineData(30, 20, 10, 0.006)]
    [InlineData(1, 1, 1, 0.0001)]         // the smallest volume stored and rated on
    [InlineData(0, 50, 50, 0)]            // a missing dimension means no volume
    public void AU_cubic_is_in_cubic_metres_from_cm(double l, double w, double h, double expected) =>
        Assert.Equal((decimal)expected, UsBulkRating.UnitCubic((decimal)l, (decimal)w, (decimal)h, metric: true));

    [Fact]
    public void US_cubic_is_still_cubic_feet_from_inches() =>
        Assert.Equal(1.448m, UsBulkRating.UnitCubic(10, 25, 10, metric: false));

    [Fact]
    public void AU_request_sends_cubic_metres_for_the_row()
    {
        var origin = new UsRateOrigin("-33.8688", "151.2093", 2000, "NSW");
        var row = SydneyRow();
        row.Length = 100; row.Width = 50; row.Height = 50; row.Qty = 2;

        var request = UsBulkRating.BuildRequest(row, origin, "NSW", "NSW", 12, zipOptional: true, metric: true);

        Assert.Equal(0.5m, request!.Cubic);
        Assert.Equal("0.25,0.25", request.CubicList);
    }

    [Theory]
    [InlineData("WA", "WA")]    // Western Australia, not Washington
    [InlineData(" NT ", "NT")]
    [InlineData(" ", null)]
    public void AU_state_codes_pass_through(string? state, string? expected)
    {
        Assert.Equal(expected, UsBulkRating.StatePassThrough(state));
        Assert.Equal("Washington", UsBulkRating.StateName("WA"));   // the US map is unchanged
    }

    [Theory]
    [InlineData("AU", Country.Au)]
    [InlineData("au", Country.Au)]
    [InlineData("NZ", Country.Nz)]
    [InlineData("US", Country.Us)]
    [InlineData("GB", null)]
    [InlineData(null, null)]
    public void Tenant_country_is_read_from_the_claim_code(string? code, Country? expected) =>
        Assert.Equal(expected, TenantCountry.FromCode(code));

    [Fact]
    public void Only_NZ_resolves_suburbs_from_the_suburb_table()
    {
        Assert.True(TenantCountry.UsesTextAddress(Country.Au));
        Assert.True(TenantCountry.UsesTextAddress(Country.Us));
        Assert.False(TenantCountry.UsesTextAddress(Country.Nz));
        Assert.False(TenantCountry.UsesTextAddress(null));
    }

    [Theory]
    [InlineData(null, true, true)]     // the client list reads a missing country as US
    [InlineData(null, false, false)]   // the pricing paths read it as not US
    [InlineData("AU", true, false)]    // AU is never US, even where a missing claim defaults to US
    [InlineData("us", false, true)]
    [InlineData("NZ", true, false)]
    public void Us_check_keeps_each_callers_missing_claim_default(string? code, bool whenMissing, bool expected) =>
        Assert.Equal(expected, TenantCountry.IsUs(code, whenMissing));

    [Theory]
    [InlineData("nz", true)]
    [InlineData("AU", false)]
    [InlineData(null, false)]
    public void Nz_check(string? code, bool expected) => Assert.Equal(expected, TenantCountry.IsNz(code));
}
