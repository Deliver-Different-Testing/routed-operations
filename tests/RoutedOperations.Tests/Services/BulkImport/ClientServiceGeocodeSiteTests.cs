using Microsoft.EntityFrameworkCore;
using System.Net;
using System.Text;
using RoutedOperations.Core.Application.Dtos.BulkImport.Clients;
using RoutedOperations.Core.Application.Services.BulkImport;
using RoutedOperations.Core.Application.Services.Routing;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;
using RoutedOperations.Infrastructure;

namespace RoutedOperations.Tests.Services.BulkImport;

// Covers ClientService.GeocodeSiteAsync decision branches: client missing,
// no address (client + request), HERE no-match / failure, preview, confirm
// (write), request-address override and country-claim pass-through. HERE is
// stubbed with a fake HttpMessageHandler; no network.
public class ClientServiceGeocodeSiteTests
{
    private const string HitJson =
        "{\"items\":[{\"position\":{\"lat\":-36.85,\"lng\":174.76}," +
        "\"address\":{\"label\":\"1 Queen St, Auckland\",\"city\":\"Auckland\"}}]}";

    private sealed class StubHandler(HttpStatusCode status, string body) : HttpMessageHandler
    {
        public List<string> Urls { get; } = [];

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Urls.Add(request.RequestUri!.AbsoluteUri);
            return Task.FromResult(new HttpResponseMessage(status)
            {
                Content = new StringContent(body, Encoding.UTF8, "application/json")
            });
        }
    }

    private static (ClientService Svc, DynamicDespatchDbContext Seed, DbContextOptions<DespatchContext> Opts) NewSvc(
        string countryCode = null)
    {
        var opts = BulkImportTestHarness.NewOptions();
        var seed = BulkImportTestHarness.Context(opts);
        var accessor = BulkImportTestHarness.Accessor(countryCode);
        var cache = BulkImportTestHarness.Cache(accessor);
        return (new ClientService(BulkImportTestHarness.Factory(opts), accessor, cache, new BulkClientScope(accessor)),
            seed, opts);
    }

    private static HereGeocodeService Here(StubHandler h, string key = "k") =>
        new(new HttpClient(h), new AppSettings { HereMapsApiKey = key });

    private static async Task SeedClient(DynamicDespatchDbContext seed, string address = "1 Queen St",
        decimal? lat = null, decimal? lng = null)
    {
        seed.TucClients.Add(new TucClient
        {
            UcclId = 5, UcclCode = "C", UcclName = "Acme", UcclActive = true,
            UcclAddress = address, Latitude = lat, Longitude = lng
        });
        await seed.SaveChangesAsync();
    }

    [Fact]
    public async Task UnknownClient_Throws()
    {
        var (svc, _, _) = NewSvc();
        var h = new StubHandler(HttpStatusCode.OK, HitJson);

        await Assert.ThrowsAsync<InvalidOperationException>(
            () => svc.GeocodeSiteAsync(99, new ClientGeocodeRequest(), Here(h), "me"));
        Assert.Empty(h.Urls);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("   ")]
    public async Task NoClientAddress_NoRequestAddress_ReturnsMessageWithoutCallingHere(string clientAddress)
    {
        var (svc, seed, _) = NewSvc();
        await SeedClient(seed, clientAddress, 1.5m, 2.5m);
        var h = new StubHandler(HttpStatusCode.OK, HitJson);

        var r = await svc.GeocodeSiteAsync(5, new ClientGeocodeRequest { Address = " " }, Here(h), "me");

        Assert.False(r.Written);
        Assert.Null(r.AddressUsed);
        Assert.Null(r.Latitude);
        Assert.Equal(1.5, r.PreviousLatitude);
        Assert.Equal(2.5, r.PreviousLongitude);
        Assert.Contains("no site address", r.Message);
        Assert.Empty(h.Urls);
    }

    [Fact]
    public async Task NullRequest_UsesClientAddress_AndPreviews()
    {
        var (svc, seed, opts) = NewSvc();
        await SeedClient(seed, "  1 Queen St  ");
        var h = new StubHandler(HttpStatusCode.OK, HitJson);

        var r = await svc.GeocodeSiteAsync(5, null, Here(h), "me");

        Assert.False(r.Written);
        Assert.Equal("1 Queen St", r.AddressUsed);
        Assert.Equal(-36.85, r.Latitude);
        Assert.Equal(174.76, r.Longitude);
        Assert.Equal("1 Queen St, Auckland", r.FormattedAddress);
        Assert.Contains("Preview only", r.Message);
        Assert.Contains("1%20Queen%20St", h.Urls[0]);
        // Preview must not persist anything.
        var stored = await BulkImportTestHarness.Context(opts).TucClients.FindAsync([5], TestContext.Current.CancellationToken);
        Assert.Null(stored.Latitude);
        Assert.Null(stored.Longitude);
    }

    [Fact]
    public async Task HereNoMatch_ReturnsNotFoundMessageWithPreviousCoords()
    {
        var (svc, seed, _) = NewSvc();
        await SeedClient(seed, "Nowhere", 3m, 4m);
        var h = new StubHandler(HttpStatusCode.OK, "{\"items\":[]}");

        var r = await svc.GeocodeSiteAsync(5, new ClientGeocodeRequest { Confirm = true }, Here(h), "me");

        Assert.False(r.Written);
        Assert.Equal("Nowhere", r.AddressUsed);
        Assert.Null(r.Latitude);
        Assert.Equal(3.0, r.PreviousLatitude);
        Assert.Equal(4.0, r.PreviousLongitude);
        Assert.Contains("No match", r.Message);
    }

    [Fact]
    public async Task HereHttpFailure_IsTreatedAsNoMatch()
    {
        var (svc, seed, _) = NewSvc();
        await SeedClient(seed);
        var h = new StubHandler(HttpStatusCode.BadRequest, "bad");

        var r = await svc.GeocodeSiteAsync(5, new ClientGeocodeRequest(), Here(h), "me");

        Assert.False(r.Written);
        Assert.Null(r.Latitude);
        Assert.Contains("No match", r.Message);
    }

    [Fact]
    public async Task MissingHereApiKey_IsTreatedAsNoMatch()
    {
        var (svc, seed, _) = NewSvc();
        await SeedClient(seed);
        var h = new StubHandler(HttpStatusCode.OK, HitJson);

        var r = await svc.GeocodeSiteAsync(5, new ClientGeocodeRequest { Confirm = true }, Here(h, key: ""), "me");

        Assert.False(r.Written);
        Assert.Contains("No match", r.Message);
        Assert.Empty(h.Urls);
    }

    [Fact]
    public async Task Confirm_WritesCoordinatesAndReportsPreviousValues()
    {
        var (svc, seed, opts) = NewSvc();
        await SeedClient(seed, "1 Queen St", 10m, 20m);
        var h = new StubHandler(HttpStatusCode.OK, HitJson);

        var r = await svc.GeocodeSiteAsync(5, new ClientGeocodeRequest { Confirm = true }, Here(h), "alice");

        Assert.True(r.Written);
        Assert.Equal(-36.85, r.Latitude);
        Assert.Equal(174.76, r.Longitude);
        Assert.Equal(10.0, r.PreviousLatitude);
        Assert.Equal(20.0, r.PreviousLongitude);
        Assert.Equal("Site coordinates saved.", r.Message);
        var stored = await BulkImportTestHarness.Context(opts).TucClients.FindAsync([5], TestContext.Current.CancellationToken);
        Assert.Equal(-36.85m, stored.Latitude);
        Assert.Equal(174.76m, stored.Longitude);
    }

    [Fact]
    public async Task RequestAddress_OverridesStoredAddress()
    {
        var (svc, seed, _) = NewSvc();
        await SeedClient(seed, "Stored Address");
        var h = new StubHandler(HttpStatusCode.OK, HitJson);

        var r = await svc.GeocodeSiteAsync(5, new ClientGeocodeRequest { Address = "  Override Rd " }, Here(h), "me");

        Assert.Equal("Override Rd", r.AddressUsed);
        Assert.Contains("Override%20Rd", h.Urls[0]);
        Assert.DoesNotContain("Stored", h.Urls[0]);
    }

    [Fact]
    public async Task CountryClaim_IsPassedToHereAsAlpha3Filter()
    {
        var (svc, seed, _) = NewSvc("NZ");
        await SeedClient(seed);
        var h = new StubHandler(HttpStatusCode.OK, HitJson);

        await svc.GeocodeSiteAsync(5, new ClientGeocodeRequest(), Here(h), "me");

        Assert.Contains("countryCode:NZL", h.Urls[0]);
    }

    [Fact]
    public async Task NoCountryClaim_OmitsCountryFilter()
    {
        var (svc, seed, _) = NewSvc();
        await SeedClient(seed);
        var h = new StubHandler(HttpStatusCode.OK, HitJson);

        await svc.GeocodeSiteAsync(5, new ClientGeocodeRequest(), Here(h), "me");

        Assert.DoesNotContain("countryCode", h.Urls[0]);
    }
}
