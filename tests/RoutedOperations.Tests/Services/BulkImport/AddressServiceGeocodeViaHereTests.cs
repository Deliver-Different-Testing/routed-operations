using System.Globalization;
using System.Net;
using System.Text;
using RoutedOperations.Core.Application.Dtos.BulkImport.Address;
using RoutedOperations.Core.Application.Services.BulkImport;
using RoutedOperations.Core.Application.Services.Routing;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;
using RoutedOperations.Infrastructure;

namespace RoutedOperations.Tests.Services.BulkImport;

// Drives AddressService.GeocodeViaHereInto (private) through the public
// Geocode(). With an empty tblBulkJob every workable address falls through to
// the HERE fallback, which is stubbed with a fake HttpMessageHandler (no
// network). Asserts the query HERE receives (US vs NZ composition, suburb
// alias, country hint) and the per-row result (hit, suggested postcode/zip,
// no-match and HTTP-failure placeholders, ordering).
public class AddressServiceGeocodeViaHereTests
{
    private static string Hit(double lat, double lng, string? postalCode = null) =>
        "{\"items\":[{\"position\":{\"lat\":" + lat.ToString(CultureInfo.InvariantCulture)
        + ",\"lng\":" + lng.ToString(CultureInfo.InvariantCulture)
        + "},\"address\":{\"label\":\"x\",\"city\":\"c\""
        + (postalCode == null ? "" : ",\"postalCode\":\"" + postalCode + "\"") + "}}]}";

    private const string NoMatch = "{\"items\":[]}";

    private sealed class StubHandler(Func<string, (HttpStatusCode Status, string Body)> respond) : HttpMessageHandler
    {
        public List<string> Urls { get; } = new();

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            var url = request.RequestUri!.AbsoluteUri;
            Urls.Add(url);
            var (status, body) = respond(url);
            return Task.FromResult(new HttpResponseMessage(status)
            {
                Content = new StringContent(body, Encoding.UTF8, "application/json")
            });
        }
    }

    private static StubHandler Always(string body, HttpStatusCode status = HttpStatusCode.OK) =>
        new(_ => (status, body));

    private static AddressService NewSvc(StubHandler handler, string countryCode, out DynamicDespatchDbContext seed)
    {
        var opts = BulkImportTestHarness.NewOptions();
        seed = BulkImportTestHarness.Context(opts);
        var accessor = BulkImportTestHarness.Accessor(countryCode);
        var cache = BulkImportTestHarness.Cache(accessor);
        var here = new HereGeocodeService(new HttpClient(handler), new AppSettings { HereMapsApiKey = "k" });
        return new AddressService(BulkImportTestHarness.Factory(opts), accessor, here, cache, new BulkClientScope(accessor));
    }

    // The decoded free-text query HERE was asked for.
    private static string Query(string url) =>
        Uri.UnescapeDataString(url.Split("q=")[1].Split('&')[0]);

    private static Task<GeocodeResponse> Run(AddressService svc, params AddressDto[] rows) =>
        svc.Geocode(new GeocodeRequest { Addresses = rows.ToList() });

    // ---------------- NZ ----------------

    [Fact]
    public async Task Nz_Hit_ReturnsInvariantCoordsGeoType2AndNzCountryHint()
    {
        var h = Always(Hit(-36.85, 174.76, "1010"));
        var svc = NewSvc(h, "NZ", out _);

        var resp = await Run(svc, new AddressDto { Address = " 1 Queen St ", Suburb = "Auckland", PostCode = "1010" });

        var row = Assert.Single(resp.Addresses);
        Assert.True(resp.Success);
        Assert.Equal("-36.85", row.Latitude);
        Assert.Equal("174.76", row.Longitude);
        Assert.Equal(2, row.GeoType);
        Assert.Equal("Auckland", row.Suburb);
        Assert.Equal("1010", row.PostCode);
        Assert.Null(row.SuggestedPostCode);
        var url = Assert.Single(h.Urls);
        Assert.Equal("1 Queen St, Auckland, 1010", Query(url));
        Assert.Contains("in=countryCode:NZL", url);
    }

    [Fact]
    public async Task Nz_HereReturnsDifferentPostcode_SuggestsItPadded()
    {
        var svc = NewSvc(Always(Hit(-36.8, 174.7, "612")), "NZ", out _);

        var resp = await Run(svc, new AddressDto { Address = "5 Main Rd", Suburb = "Henderson", PostCode = "0610" });

        Assert.Equal("0612", Assert.Single(resp.Addresses).SuggestedPostCode);
    }

    [Fact]
    public async Task Nz_HereHasNoPostcode_NoSuggestion()
    {
        var svc = NewSvc(Always(Hit(-36.8, 174.7)), "NZ", out _);

        var resp = await Run(svc, new AddressDto { Address = "5 Main Rd", Suburb = "Henderson", PostCode = "0610" });

        Assert.Null(Assert.Single(resp.Addresses).SuggestedPostCode);
    }

    [Fact]
    public async Task Nz_SuburbAlias_ReplacesSuburbInQuery_ButResultKeepsOriginal()
    {
        var h = Always(Hit(-41.2, 174.8, "5010"));
        var svc = NewSvc(h, "NZ", out var seed);
        seed.TucSuburbs.AddRange(
            new TucSuburb { UcsuId = 1, UcsuName = "  Lower Hutt ", GoogleSuburbAlias = " Hutt City ", PostCode = "5010" },
            // Alias column blank: filtered out, so this suburb is looked up as typed.
            new TucSuburb { UcsuId = 2, UcsuName = "Petone", GoogleSuburbAlias = "  ", PostCode = "5012" });
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var resp = await Run(svc,
            new AddressDto { Address = "9 High St", Suburb = "lower hutt", PostCode = "5010" },
            new AddressDto { Address = "3 Jackson St", Suburb = "Petone", PostCode = "5012" });

        Assert.Equal("9 High St, Hutt City, 5010", Query(h.Urls[0]));
        Assert.Equal("3 Jackson St, Petone, 5012", Query(h.Urls[1]));
        Assert.Equal("lower hutt", resp.Addresses.First().Suburb);
    }

    [Fact]
    public async Task Nz_NonNumericPostcode_IsLeftOutOfQuery()
    {
        var h = Always(Hit(-36.8, 174.7));
        var svc = NewSvc(h, "NZ", out _);

        await Run(svc, new AddressDto { Address = "5 Main Rd", Suburb = "Henderson", PostCode = "abc" });

        Assert.Equal("5 Main Rd, Henderson", Query(Assert.Single(h.Urls)));
    }

    [Fact]
    public async Task Nz_NoMatch_ReturnsNullCoordPlaceholderKeepingInputFields()
    {
        var svc = NewSvc(Always(NoMatch), "NZ", out _);

        var resp = await Run(svc, new AddressDto { Address = "Nowhere", Suburb = "Atlantis", PostCode = "9999" });

        var row = Assert.Single(resp.Addresses);
        Assert.Null(row.Latitude);
        Assert.Null(row.Longitude);
        Assert.Equal(0, row.GeoType);
        Assert.Equal("Nowhere", row.Address);
        Assert.Equal("Atlantis", row.Suburb);
        Assert.Equal("9999", row.PostCode);
    }

    [Fact]
    public async Task Nz_HttpFailure_ReturnsPlaceholderAndBatchSucceeds()
    {
        var svc = NewSvc(Always("boom", HttpStatusCode.InternalServerError), "NZ", out _);

        var resp = await Run(svc, new AddressDto { Address = "1 A St", Suburb = "X", PostCode = "1000" });

        Assert.True(resp.Success);
        Assert.Null(Assert.Single(resp.Addresses).Latitude);
    }

    [Fact]
    public async Task Nz_NoSuburb_NeverCallsHere_AndGetsPlaceholder()
    {
        var h = Always(Hit(1, 1));
        var svc = NewSvc(h, "NZ", out _);

        var resp = await Run(svc, new AddressDto { Address = "1 A St", Suburb = "  " });

        Assert.Empty(h.Urls);
        Assert.Null(Assert.Single(resp.Addresses).Latitude);
    }

    // ---------------- US ----------------

    [Fact]
    public async Task Us_Hit_ComposesCityStateZipQuery_WithUsaHint_AndEchoesUsFields()
    {
        var h = Always(Hit(40.71, -74.01, "10001"));
        var svc = NewSvc(h, "US", out _);

        var resp = await Run(svc, new AddressDto { Address = "1 Main St", City = "New York", State = "NY", ZipCode = "10001" });

        var row = Assert.Single(resp.Addresses);
        Assert.Equal("40.71", row.Latitude);
        Assert.Equal("-74.01", row.Longitude);
        Assert.Equal(2, row.GeoType);
        Assert.Equal("New York", row.City);
        Assert.Equal("NY", row.State);
        Assert.Equal("10001", row.ZipCode);
        var url = Assert.Single(h.Urls);
        Assert.Equal("1 Main St, New York, NY, 10001", Query(url));
        Assert.Contains("in=countryCode:USA", url);
    }

    [Fact]
    public async Task Us_ZipCompareIsCaseInsensitiveAndTrimmed_NoSuggestionWhenSame()
    {
        var svc = NewSvc(Always(Hit(1, 2, "ab12")), "US", out _);

        var resp = await Run(svc, new AddressDto { Address = "1 Main St", City = "C", ZipCode = " AB12 " });

        Assert.Null(Assert.Single(resp.Addresses).SuggestedZipCode);
    }

    [Fact]
    public async Task Us_HereZipDiffers_SuggestsHereZip()
    {
        var svc = NewSvc(Always(Hit(1, 2, "90210")), "US", out _);

        var resp = await Run(svc, new AddressDto { Address = "1 Main St", City = "C", ZipCode = "90211" });

        Assert.Equal("90210", Assert.Single(resp.Addresses).SuggestedZipCode);
    }

    [Fact]
    public async Task Us_HereHasNoZip_NoSuggestion()
    {
        var svc = NewSvc(Always(Hit(1, 2)), "US", out _);

        var resp = await Run(svc, new AddressDto { Address = "1 Main St", City = "C", ZipCode = "90211" });

        Assert.Null(Assert.Single(resp.Addresses).SuggestedZipCode);
    }

    [Fact]
    public async Task Us_OnlyCity_QueryOmitsBlankParts()
    {
        var h = Always(Hit(1, 2));
        var svc = NewSvc(h, "US", out _);

        await Run(svc, new AddressDto { Address = "1 Main St", City = "Boise", State = " ", ZipCode = null });

        Assert.Equal("1 Main St, Boise", Query(Assert.Single(h.Urls)));
    }

    [Fact]
    public async Task Us_NoCityOrZip_IsNotGeocoded()
    {
        var h = Always(Hit(1, 2));
        var svc = NewSvc(h, "US", out _);

        var resp = await Run(svc, new AddressDto { Address = "1 Main St", State = "NY" });

        Assert.Empty(h.Urls);
        Assert.Null(Assert.Single(resp.Addresses).Latitude);
    }

    [Fact]
    public async Task Us_MixedBatch_HitsAndMissesStayInInputOrder()
    {
        var h = new StubHandler(url =>
        {
            var q = Query(url);
            return q.StartsWith("2 ") ? (HttpStatusCode.OK, NoMatch)
                : (HttpStatusCode.OK, Hit(q.StartsWith("1 ") ? 10 : 30, 0, "1"));
        });
        var svc = NewSvc(h, "US", out _);

        var resp = await Run(svc,
            new AddressDto { Address = "1 A", City = "C" },
            new AddressDto { Address = "2 B", City = "C" },
            new AddressDto { Address = "3 C", City = "C" });

        Assert.Equal(new[] { "10", null, "30" }, resp.Addresses.Select(a => a.Latitude).ToArray());
        Assert.Equal(new[] { "1 A", "2 B", "3 C" }, resp.Addresses.Select(a => a.Address).ToArray());
    }
}
