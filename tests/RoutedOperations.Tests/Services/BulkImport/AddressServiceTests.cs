using System.Net;
using RoutedOperations.Core.Application.Dtos.BulkImport.Address;
using RoutedOperations.Core.Application.Services.BulkImport;
using RoutedOperations.Core.Application.Services.Routing;
using RoutedOperations.Core.Application.Utilities;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;
using RoutedOperations.Infrastructure;

namespace RoutedOperations.Tests.Services.BulkImport;

// Covers AddressService end-to-end. HereGeocodeService is a concrete class
// with non-virtual methods, so it can't be NSubstitute'd directly - instead
// each test wires a real HereGeocodeService over a fake HttpMessageHandler
// so the HERE branch of Geocode() executes the "no match" path (returns a
// null-coord placeholder) without any network call.
public class AddressServiceTests
{
    // Trivial HttpMessageHandler that always returns the same canned status.
    private sealed class FakeHandler(HttpStatusCode status = HttpStatusCode.InternalServerError, string body = "")
        : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
            => Task.FromResult(new HttpResponseMessage(status)
            {
                Content = new StringContent(body)
            });
    }

    private static HereGeocodeService NewHereSvc(HttpStatusCode status = HttpStatusCode.InternalServerError, string body = "")
    {
        var client = new HttpClient(new FakeHandler(status, body));
        // HereGeocodeService's GeocodeAsync early-returns null when the API
        // key is empty, which is exactly what we want for the tests that
        // exercise Geocode()'s "no result" path.
        var settings = new AppSettings { HereMapsApiKey = string.Empty };
        return new HereGeocodeService(client, settings);
    }

    private static AddressService NewSvc(
        out DynamicDespatchDbContext seed,
        string countryCode = "US",
        HttpStatusCode? hereStatus = null,
        string clientTypeId = null)
    {
        var opts = BulkImportTestHarness.NewOptions();
        seed = BulkImportTestHarness.Context(opts);
        var accessor = BulkImportTestHarness.Accessor(countryCode, clientTypeId);
        var cache = BulkImportTestHarness.Cache(accessor);
        var here = NewHereSvc(hereStatus ?? HttpStatusCode.InternalServerError);
        return new AddressService(BulkImportTestHarness.Factory(opts), accessor, here, cache, new BulkClientScope(accessor));
    }

    // ---------------- GetSuburbs -----------------

    [Fact]
    public async Task GetSuburbs_UsTenant_ReturnsEmptyList()
    {
        var svc = NewSvc(out var seed, countryCode: "US");
        seed.TucSuburbs.Add(new TucSuburb { UcsuId = 1, UcsuName = "Ignored", City = "X", PostCode = "1000", Alias = "", GoogleSuburbAlias = "" });
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var resp = await svc.GetSuburbs(Guid.NewGuid());

        Assert.True(resp.Success);
        Assert.Empty(resp.Suburbs);
    }

    [Fact]
    public async Task GetSuburbs_NzTenant_ProjectsAndOrders()
    {
        var svc = NewSvc(out var seed, countryCode: "NZ");
        seed.TucSuburbs.AddRange(
            new TucSuburb { UcsuId = 1, UcsuName = "Zeta", City = "Auckland", PostCode = "1010", Alias = "", GoogleSuburbAlias = "" },
            new TucSuburb { UcsuId = 2, UcsuName = "Alpha", City = "  ", PostCode = "23", Alias = ",", GoogleSuburbAlias = "GAlias" });
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var resp = await svc.GetSuburbs(Guid.NewGuid());

        Assert.True(resp.Success);
        var names = resp.Suburbs.Select(s => s.Name).ToArray();
        Assert.Equal(new[] { "Alpha", "Zeta" }, names);
        var alpha = resp.Suburbs.Single(s => s.Name == "Alpha");
        Assert.Null(alpha.City);     // whitespace collapses to null
        Assert.Equal("0023", alpha.PostCode); // pad-left 4
        Assert.Null(alpha.Alias);    // "," collapses to null
        Assert.Equal("GAlias", alpha.GoogleAlias);
    }

    [Fact]
    public async Task GetSuburbs_CachedResponse_IsReturnedOnSecondCall()
    {
        var opts = BulkImportTestHarness.NewOptions();
        var accessor = BulkImportTestHarness.Accessor("NZ");
        var cache = BulkImportTestHarness.Cache(accessor);
        var svc = new AddressService(BulkImportTestHarness.Factory(opts), accessor, NewHereSvc(), cache, new BulkClientScope(accessor));

        var mid = Guid.NewGuid();
        var first = await svc.GetSuburbs(mid);
        Assert.Empty(first.Suburbs);

        // Seed after warm.
        await using (var seed = BulkImportTestHarness.Context(opts))
        {
            seed.TucSuburbs.Add(new TucSuburb { UcsuId = 1, UcsuName = "Post", City = "X", PostCode = "1000", Alias = "", GoogleSuburbAlias = "" });
            await seed.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        var second = await svc.GetSuburbs(mid);
        Assert.Empty(second.Suburbs); // cached
    }

    // ---------------- GetZipCodes -----------------

    [Fact]
    public async Task GetZipCodes_NzTenant_ReturnsEmpty()
    {
        var svc = NewSvc(out _, countryCode: "NZ");
        var resp = await svc.GetZipCodes(Guid.NewGuid());
        Assert.True(resp.Success);
        Assert.Empty(resp.ZipCodes);
    }

    [Fact]
    public async Task GetZipCodes_UsTenant_ProjectsAndOrders()
    {
        var svc = NewSvc(out var seed, countryCode: "US");
        var zone = new ZoneName { ZoneNameId = 1, ZoneName1 = "ZN" };
        seed.ZoneNames.Add(zone);
        seed.ZoneZips.AddRange(
            new ZoneZip { ZoneZipId = 1, ZoneNumber = 2, ZoneNameId = 1, ZoneName = zone, Zip = "10001", ClientId = 5 },
            new ZoneZip { ZoneZipId = 2, ZoneNumber = 1, ZoneNameId = 1, ZoneName = zone, Zip = "10002", ClientId = null });
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var resp = await svc.GetZipCodes(Guid.NewGuid());

        Assert.Equal(new[] { 1, 2 }, resp.ZipCodes.Select(z => z.ZoneNumber ?? 0).ToArray());
        Assert.All(resp.ZipCodes, z => Assert.Equal("ZN", z.ZoneName));
    }

    // ---------------- GetRegions -----------------

    [Fact]
    public async Task GetRegions_FiltersInactiveAndOrdersByName()
    {
        var svc = NewSvc(out var seed, countryCode: "US");
        seed.TblBulkRegions.AddRange(
            new TblBulkRegion { BulkRegionId = 1, Name = "Zeta", Active = true, FromCompany = "ZCo", FromAddress = "Z1", AddressLine5 = "C1", AddressLine6 = "S1", AddressLine7 = "Z1" },
            new TblBulkRegion { BulkRegionId = 2, Name = "Alpha", Active = true },
            new TblBulkRegion { BulkRegionId = 3, Name = "Inactive", Active = false });
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var resp = await svc.GetRegions(Guid.NewGuid());

        Assert.True(resp.Success);
        Assert.Equal(new[] { "Alpha", "Zeta" }, resp.Regions.Select(r => r.Name).ToArray());
        var zeta = resp.Regions.Single(r => r.Name == "Zeta");
        Assert.Equal("ZCo", zeta.FromCompany);
        Assert.Equal("C1", zeta.FromCity);
    }

    // ---------------- GetZipPolygons -----------------

    [Fact]
    public async Task GetZipPolygons_FiltersNullAndEmptyAndDistinct()
    {
        var svc = NewSvc(out var seed, countryCode: "US");
        seed.ZipPolygons.AddRange(
            new ZipPolygon { ZipPolygonId = 1, Zip = "10001" },
            new ZipPolygon { ZipPolygonId = 2, Zip = "10001" }, // dup
            new ZipPolygon { ZipPolygonId = 3, Zip = "" },      // empty
            new ZipPolygon { ZipPolygonId = 4, Zip = null },    // null
            new ZipPolygon { ZipPolygonId = 5, Zip = "10002" });
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var resp = await svc.GetZipPolygons(Guid.NewGuid());

        Assert.True(resp.Success);
        Assert.Equal(new[] { "10001", "10002" }, resp.Zips.OrderBy(z => z, StringComparer.Ordinal).ToArray());
    }

    // ---------------- Geocode -----------------

    [Fact]
    public async Task Geocode_UsTenant_NoDbHitAndHereFails_ReturnsUnresolvedPlaceholder()
    {
        // Empty DB + HERE handler that returns 500 -> HereGeocodeService throws
        // per its catch handler and returns null, so the row emits an
        // unresolved placeholder (null coords, GeoType=0).
        var svc = NewSvc(out _, countryCode: "US");

        var input = new AddressDto { Address = "500 Main St", City = "NYC", ZipCode = "10001" };
        var req = new GeocodeRequest { Addresses = new List<AddressDto> { input } };

        var resp = await svc.Geocode(req);

        Assert.True(resp.Success);
        Assert.Single(resp.Addresses);
        var dto = resp.Addresses.First();
        Assert.Null(dto.Latitude);
        Assert.Null(dto.Longitude);
        Assert.Equal(0, dto.GeoType);
    }

    [Fact]
    public async Task Geocode_NzTenant_NoDbHitAndHereFails_ReturnsUnresolvedPlaceholder()
    {
        var svc = NewSvc(out _, countryCode: "NZ");
        var input = new AddressDto { Address = "12 Queen St", Suburb = "Auckland", PostCode = "1010" };
        var req = new GeocodeRequest { Addresses = new List<AddressDto> { input } };

        var resp = await svc.Geocode(req);

        Assert.True(resp.Success);
        Assert.Single(resp.Addresses);
    }

    [Fact]
    public async Task Geocode_UsTenant_BlankInputSkipped_ProducesPlaceholder()
    {
        // Blank Address -> filtered out of addressesToGeocode, but the output
        // list still preserves index alignment.
        var svc = NewSvc(out _, countryCode: "US");
        var req = new GeocodeRequest
        {
            Addresses = new List<AddressDto> { new AddressDto { Address = "", City = "NYC", ZipCode = "10001" } }
        };

        var resp = await svc.Geocode(req);

        Assert.Single(resp.Addresses);
        Assert.Null(resp.Addresses.First().Latitude);
    }

    [Fact]
    public async Task Geocode_UsTenant_MatchesFromTblBulkJobsCache()
    {
        var svc = NewSvc(out var seed, countryCode: "US");
        seed.TblBulkJobs.Add(new TblBulkJob
        {
            BulkJobId = 1,
            BookDate = DateTime.Today,
            JobNumber = "J1",
            FromAddress = "500 Main St",
            FromCompany = "Sender",
            PickupAddressLine5 = "NYC",
            PickupAddressLine6 = "NY",
            PickupAddressLine7 = "10001",
            PickUpLatitude = "40.71",
            PickUpLongitude = "-74.01",
            FromGeoType = 1,
            // ToAddress is required for the second half of the Union - fill with
            // sentinel values so the row survives the where-clause.
            ToAddress = "irrelevant",
            ToCompany = "",
            DeliveryAddressLine5 = "OtherCity",
            DeliveryAddressLine6 = "NJ",
            DeliveryAddressLine7 = "07000",
            DeliveryLatitude = "0",
            DeliveryLongitude = "0"
        });
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var input = new AddressDto { Address = "500 Main St", City = "NYC", ZipCode = "10001" };
        var req = new GeocodeRequest { Addresses = new List<AddressDto> { input } };

        var resp = await svc.Geocode(req);

        var dto = resp.Addresses.First();
        Assert.Equal("40.71", dto.Latitude);
        Assert.Equal("-74.01", dto.Longitude);
    }

    // ---------------- GetPostcodesByDepotAsync -----------------

    [Fact]
    public async Task GetPostcodesByDepotAsync_UsTenant_ReturnsEmpty()
    {
        var svc = NewSvc(out _, countryCode: "US");
        var resp = await svc.GetPostcodesByDepotAsync(Guid.NewGuid());
        Assert.True(resp.Success);
        Assert.Empty(resp.Depots);
    }

    [Fact]
    public async Task GetPostcodesByDepotAsync_NzTenant_GroupsByDepot()
    {
        var svc = NewSvc(out var seed, countryCode: "NZ");
        var depotA = new TblBulkRegion { BulkRegionId = 1, Name = "Auckland" };
        var depotB = new TblBulkRegion { BulkRegionId = 2, Name = "Wellington" };
        seed.TblBulkRegions.AddRange(depotA, depotB);
        seed.BulkZonePostcodes.AddRange(
            new BulkZonePostcode { Id = 1, PostCode = 1010, DepotId = 1, Depot = depotA, PostcodeGroupId = null },
            new BulkZonePostcode { Id = 2, PostCode = 1020, DepotId = 1, Depot = depotA, PostcodeGroupId = null },
            new BulkZonePostcode { Id = 3, PostCode = 6011, DepotId = 2, Depot = depotB, PostcodeGroupId = null },
            new BulkZonePostcode { Id = 4, PostCode = 9999, DepotId = 1, Depot = depotA, PostcodeGroupId = 42 } // grouped -> excluded
        );
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var resp = await svc.GetPostcodesByDepotAsync(Guid.NewGuid());

        Assert.True(resp.Success);
        var byName = resp.Depots.ToDictionary(d => d.Name, d => d.Postcodes.OrderBy(p => p, StringComparer.Ordinal).ToArray());
        Assert.Equal(new[] { "1010", "1020" }, byName["Auckland"]);
        Assert.Equal(new[] { "6011" }, byName["Wellington"]);
    }

    // Tester report 2026-09-22: airline depots (rating-only zone rows)
    // grabbed postcodes from the real delivery depot and showed up as
    // importable depots with no service.
    [Fact]
    public async Task GetPostcodesByDepotAsync_WithClient_ResolvesDuplicatesToScheduledDepotAndFlagsNoService()
    {
        // Staff: may name any client. A customer's clientId is scoped (see
        // BulkImportCustomerScopeTests).
        var svc = NewSvc(out var seed, countryCode: "NZ", clientTypeId: "4");
        var chc = new TblBulkRegion { BulkRegionId = 1, Name = "Christchurch", Active = true };
        var air = new TblBulkRegion { BulkRegionId = 2, Name = "Air NZ Cargo", Active = true };
        var old = new TblBulkRegion { BulkRegionId = 3, Name = "Closed Depot", Active = false };
        seed.TblBulkRegions.AddRange(chc, air, old);
        seed.BulkZonePostcodes.AddRange(
            // 8011 is claimed by both; airline row has the lower zone, so
            // only the schedule preference keeps it with Christchurch.
            new BulkZonePostcode { Id = 1, PostCode = 8011, Zone = 2, DepotId = 1, Depot = chc },
            new BulkZonePostcode { Id = 2, PostCode = 8011, Zone = 1, DepotId = 2, Depot = air },
            // 2022 is only covered by the airline depot.
            new BulkZonePostcode { Id = 3, PostCode = 2022, Zone = 1, DepotId = 2, Depot = air },
            // Inactive depot is ignored entirely.
            new BulkZonePostcode { Id = 4, PostCode = 7010, Zone = 1, DepotId = 3, Depot = old });
        seed.TblBulkRunSchedules.AddRange(
            new TblBulkRunSchedule { BulkRunScheduleId = 1, Name = "CHC", ClientId = 5, Region = 1, DayOfWeek = 1 },
            // Other client's schedule at the airline depot does not count.
            new TblBulkRunSchedule { BulkRunScheduleId = 2, Name = "AIR", ClientId = 6, Region = 2, DayOfWeek = 1 });
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var resp = await svc.GetPostcodesByDepotAsync(Guid.NewGuid(), clientId: 5);

        Assert.True(resp.Success);
        var byName = resp.Depots.ToDictionary(d => d.Name);
        Assert.Equal(new[] { "Air NZ Cargo", "Christchurch" }, byName.Keys.OrderBy(k => k, StringComparer.Ordinal).ToArray());
        Assert.Equal(new[] { "8011" }, byName["Christchurch"].Postcodes.ToArray());
        Assert.True(byName["Christchurch"].HasSchedules);
        Assert.Equal(new[] { "2022" }, byName["Air NZ Cargo"].Postcodes.ToArray());
        Assert.False(byName["Air NZ Cargo"].HasSchedules);
    }

    // #1017 (WOOP, 8083): airline depots Qantas and AZAP Christchurch carry a
    // DEFAULT schedule (ClientId NULL) and a lower zone than Christchurch,
    // where the client has its OWN schedule. A default schedule must not tie
    // with the client's own one, or the lower airline zone takes the postcode.
    [Fact]
    public async Task GetPostcodesByDepotAsync_ClientOwnScheduleBeatsDefaultScheduleAtLowerZone()
    {
        var svc = NewSvc(out var seed, countryCode: "NZ", clientTypeId: "4");
        var chc = new TblBulkRegion { BulkRegionId = 20, Name = "Christchurch", Active = true };
        var qantas = new TblBulkRegion { BulkRegionId = 34, Name = "Qantas Christchurch", Active = true };
        var azap = new TblBulkRegion { BulkRegionId = 49, Name = "AZAP Christchurch", Active = true };
        seed.TblBulkRegions.AddRange(chc, qantas, azap);
        seed.BulkZonePostcodes.AddRange(
            new BulkZonePostcode { Id = 1, PostCode = 8083, Zone = 4, DepotId = 20, Depot = chc },
            new BulkZonePostcode { Id = 2, PostCode = 8083, Zone = 3, DepotId = 34, Depot = qantas },
            new BulkZonePostcode { Id = 3, PostCode = 8083, Zone = 3, DepotId = 49, Depot = azap },
            // Only Qantas covers 8099: a default schedule still beats no schedule.
            new BulkZonePostcode { Id = 4, PostCode = 8099, Zone = 3, DepotId = 34, Depot = qantas });
        seed.TblBulkRunSchedules.AddRange(
            new TblBulkRunSchedule { BulkRunScheduleId = 1, Name = "WOOP CHC", ClientId = 5, Region = 20, DayOfWeek = 1 },
            new TblBulkRunSchedule { BulkRunScheduleId = 2, ScheduleId = 902, Name = "QF default", ClientId = null, Region = 34, DayOfWeek = 1 },
            new TblBulkRunSchedule { BulkRunScheduleId = 3, ScheduleId = 903, Name = "AZAP default", ClientId = null, Region = 49, DayOfWeek = 1 });
        // Schedules NEW day rows always hang off a header; ClientId NULL
        // alone no longer makes a row a default (bulk-import-schedule-client-links).
        DefaultHeaders(seed, 902, 903);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var resp = await svc.GetPostcodesByDepotAsync(Guid.NewGuid(), clientId: 5);

        Assert.True(resp.Success);
        var byName = resp.Depots.ToDictionary(d => d.Name);
        Assert.Equal(new[] { "8083" }, byName["Christchurch"].Postcodes.ToArray());
        Assert.Equal(new[] { "8099" }, byName["Qantas Christchurch"].Postcodes.ToArray());
        Assert.True(byName["Qantas Christchurch"].HasSchedules);
        Assert.False(byName.ContainsKey("AZAP Christchurch"));
    }

    // #1017 round 2 (report_B1 E1 fixture): ops flag the airline depots
    // ExcludeFromBulkGrouping. Called WITHOUT a client, schedule rank cannot
    // help, so only the flag keeps 8083 off the zone-3 airline depots.
    [Fact]
    public async Task GetPostcodesByDepotAsync_ExcludedDepotsNeverTakePostcodes()
    {
        var svc = NewSvc(out var seed, countryCode: "NZ", clientTypeId: "4");
        var chc = new TblBulkRegion { BulkRegionId = 20, Name = "Christchurch", Active = true };
        var qantas = new TblBulkRegion { BulkRegionId = 34, Name = "Qantas Christchurch", Active = true, ExcludeFromBulkGrouping = true };
        var azap = new TblBulkRegion { BulkRegionId = 49, Name = "AZAP Christchurch", Active = true, ExcludeFromBulkGrouping = true };
        seed.TblBulkRegions.AddRange(chc, qantas, azap);
        seed.BulkZonePostcodes.AddRange(
            new BulkZonePostcode { Id = 1, PostCode = 8083, Zone = 4, DepotId = 20, Depot = chc },
            new BulkZonePostcode { Id = 2, PostCode = 8083, Zone = 3, DepotId = 34, Depot = qantas },
            new BulkZonePostcode { Id = 3, PostCode = 8083, Zone = 3, DepotId = 49, Depot = azap },
            new BulkZonePostcode { Id = 4, PostCode = 8099, Zone = 3, DepotId = 34, Depot = qantas });
        seed.TblBulkRunSchedules.AddRange(
            new TblBulkRunSchedule { BulkRunScheduleId = 1, Name = "WOOP CHC", ClientId = 5, Region = 20, DayOfWeek = 1 },
            new TblBulkRunSchedule { BulkRunScheduleId = 2, ScheduleId = 902, Name = "QF default", ClientId = null, Region = 34, DayOfWeek = 1 },
            new TblBulkRunSchedule { BulkRunScheduleId = 3, ScheduleId = 903, Name = "AZAP default", ClientId = null, Region = 49, DayOfWeek = 1 });
        // Schedules NEW day rows always hang off a header; ClientId NULL
        // alone no longer makes a row a default (bulk-import-schedule-client-links).
        DefaultHeaders(seed, 902, 903);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        foreach (var clientId in new int?[] { null, 5 })
        {
            var resp = await svc.GetPostcodesByDepotAsync(Guid.NewGuid(), clientId: clientId);

            Assert.True(resp.Success);
            var depot = Assert.Single(resp.Depots);
            Assert.Equal("Christchurch", depot.Name);
            Assert.Equal(new[] { "8083" }, depot.Postcodes.ToArray());
        }
    }

    // #1017 round 2: every contested postcode carries the rule that decided
    // it, so the next "why did 8083 go there" is a one-line read.
    [Fact]
    public async Task GetPostcodesByDepotAsync_RecordsWhyEachContestedPostcodeWasDecided()
    {
        var svc = NewSvc(out var seed, countryCode: "NZ", clientTypeId: "4");
        var chc = new TblBulkRegion { BulkRegionId = 20, Name = "Christchurch", Active = true };
        var qantas = new TblBulkRegion { BulkRegionId = 34, Name = "Qantas Christchurch", Active = true };
        var other = new TblBulkRegion { BulkRegionId = 60, Name = "Other", Active = true };
        seed.TblBulkRegions.AddRange(chc, qantas, other);
        seed.BulkZonePostcodes.AddRange(
            new BulkZonePostcode { Id = 1, PostCode = 8083, Zone = 4, DepotId = 20, Depot = chc },
            new BulkZonePostcode { Id = 2, PostCode = 8083, Zone = 3, DepotId = 34, Depot = qantas },
            new BulkZonePostcode { Id = 3, PostCode = 7000, Zone = 2, DepotId = 34, Depot = qantas },
            new BulkZonePostcode { Id = 4, PostCode = 7000, Zone = 1, DepotId = 60, Depot = other },
            new BulkZonePostcode { Id = 5, PostCode = 7100, Zone = 1, DepotId = 60, Depot = other },
            new BulkZonePostcode { Id = 6, PostCode = 7100, Zone = 1, DepotId = 20, Depot = chc },
            // Uncontested: no decision line.
            new BulkZonePostcode { Id = 7, PostCode = 7999, Zone = 1, DepotId = 60, Depot = other });
        seed.TblBulkRunSchedules.AddRange(
            new TblBulkRunSchedule { BulkRunScheduleId = 1, Name = "Own", ClientId = 5, Region = 20, DayOfWeek = 1 },
            new TblBulkRunSchedule { BulkRunScheduleId = 2, ScheduleId = 902, Name = "Default", ClientId = null, Region = 34, DayOfWeek = 1 });
        // Schedules NEW day rows always hang off a header; ClientId NULL
        // alone no longer makes a row a default (bulk-import-schedule-client-links).
        DefaultHeaders(seed, 902);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var resp = await svc.GetPostcodesByDepotAsync(Guid.NewGuid(), clientId: 5);

        Assert.Equal(new[]
        {
            "7000 -> depot 34 Qantas Christchurch by default schedule (over 60)",
            "7100 -> depot 20 Christchurch by client schedule (over 60)",
            "8083 -> depot 20 Christchurch by client schedule (over 34)"
        }, resp.Decisions.OrderBy(d => d, StringComparer.Ordinal).ToArray());

        // No client: rank cannot decide, so zone then depot id do.
        var noClient = await svc.GetPostcodesByDepotAsync(Guid.NewGuid());
        Assert.Equal(new[]
        {
            "7000 -> depot 60 Other by zone (over 34)",
            "7100 -> depot 20 Christchurch by depot id (over 60)",
            "8083 -> depot 34 Qantas Christchurch by zone (over 20)"
        }, noClient.Decisions.OrderBy(d => d, StringComparer.Ordinal).ToArray());
    }

    // Default (ClientId NULL) schedule beats no schedule even at a higher zone.
    [Fact]
    public async Task GetPostcodesByDepotAsync_DefaultScheduleBeatsNoScheduleAtLowerZone()
    {
        var svc = NewSvc(out var seed, countryCode: "NZ", clientTypeId: "4");
        var dflt = new TblBulkRegion { BulkRegionId = 1, Name = "Default Depot", Active = true };
        var none = new TblBulkRegion { BulkRegionId = 2, Name = "No Schedule Depot", Active = true };
        seed.TblBulkRegions.AddRange(dflt, none);
        seed.BulkZonePostcodes.AddRange(
            new BulkZonePostcode { Id = 1, PostCode = 5000, Zone = 5, DepotId = 1, Depot = dflt },
            new BulkZonePostcode { Id = 2, PostCode = 5000, Zone = 1, DepotId = 2, Depot = none });
        seed.TblBulkRunSchedules.Add(
            new TblBulkRunSchedule { BulkRunScheduleId = 1, ScheduleId = 901, Name = "Default", ClientId = null, Region = 1, DayOfWeek = 1 });
        // Schedules NEW day rows always hang off a header; ClientId NULL
        // alone no longer makes a row a default (bulk-import-schedule-client-links).
        DefaultHeaders(seed, 901);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var resp = await svc.GetPostcodesByDepotAsync(Guid.NewGuid(), clientId: 5);

        var depot = Assert.Single(resp.Depots);
        Assert.Equal("Default Depot", depot.Name);
        Assert.True(depot.HasSchedules);
    }

    [Fact]
    public async Task GetPostcodesByDepotAsync_WithoutClient_DeDuplicatesByZoneThenDepotId()
    {
        var svc = NewSvc(out var seed, countryCode: "NZ");
        var a = new TblBulkRegion { BulkRegionId = 1, Name = "A" };
        var b = new TblBulkRegion { BulkRegionId = 2, Name = "B" };
        seed.TblBulkRegions.AddRange(a, b);
        seed.BulkZonePostcodes.AddRange(
            new BulkZonePostcode { Id = 1, PostCode = 1010, Zone = 3, DepotId = 1, Depot = a },
            new BulkZonePostcode { Id = 2, PostCode = 1010, Zone = 1, DepotId = 2, Depot = b },
            new BulkZonePostcode { Id = 3, PostCode = 1020, Zone = 1, DepotId = 2, Depot = b },
            new BulkZonePostcode { Id = 4, PostCode = 1020, Zone = 1, DepotId = 1, Depot = a });
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var resp = await svc.GetPostcodesByDepotAsync(Guid.NewGuid());

        // 1010 -> B (lower zone); 1020 -> A (zone tie, lower depot id).
        var byName = resp.Depots.ToDictionary(d => d.Name, d => d.Postcodes.ToArray());
        Assert.Equal(new[] { "1020" }, byName["A"]);
        Assert.Equal(new[] { "1010" }, byName["B"]);
        Assert.All(resp.Depots, d => Assert.True(d.HasSchedules));
    }

    // ---------------- GetZipCodesByLocationAsync -----------------

    [Fact]
    public async Task GetZipCodesByLocationAsync_GroupsByLocation()
    {
        var svc = NewSvc(out var seed, countryCode: "US");
        var loc1 = new TblBulkRegion { BulkRegionId = 10, Name = "Depot1" };
        var loc2 = new TblBulkRegion { BulkRegionId = 20, Name = "Depot2" };
        seed.TblBulkRegions.AddRange(loc1, loc2);
        var zn1 = new ZoneName { ZoneNameId = 1, ZoneName1 = "z1", LocationId = 10, Location = loc1 };
        var zn2 = new ZoneName { ZoneNameId = 2, ZoneName1 = "z2", LocationId = 20, Location = loc2 };
        seed.ZoneNames.AddRange(zn1, zn2);
        seed.ZoneZips.AddRange(
            new ZoneZip { ZoneZipId = 1, ZoneNameId = 1, ZoneName = zn1, Zip = "A" },
            new ZoneZip { ZoneZipId = 2, ZoneNameId = 1, ZoneName = zn1, Zip = "B" },
            new ZoneZip { ZoneZipId = 3, ZoneNameId = 2, ZoneName = zn2, Zip = "C" });
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var resp = await svc.GetZipCodesByLocationAsync(Guid.NewGuid());

        Assert.True(resp.Success);
        var d1 = resp.Locations.Single(l => l.Id == 10);
        Assert.Equal(new[] { "A", "B" }, d1.ZipCodes.OrderBy(z => z, StringComparer.Ordinal).ToArray());
        Assert.Equal(new[] { "C" }, resp.Locations.Single(l => l.Id == 20).ZipCodes.ToArray());
    }

    // ---------------- SortPostcodesByRegionAsync -----------------

    [Fact]
    public async Task SortPostcodesByRegionAsync_UsTenant_ReturnsErrorMessage()
    {
        var svc = NewSvc(out _, countryCode: "US");
        var req = new SortPostcodesByRegionRequest { Postcodes = ["1010"] };

        var resp = await svc.SortPostcodesByRegionAsync(req);

        Assert.False(resp.Success);
        Assert.Contains(resp.Messages, m => m.Message == "This endpoint is only available for NZ tenants");
    }

    [Fact]
    public async Task SortPostcodesByRegionAsync_InvalidPostcode_ReturnsError()
    {
        var svc = NewSvc(out _, countryCode: "NZ");
        var req = new SortPostcodesByRegionRequest { Postcodes = ["not-a-number"] };

        var resp = await svc.SortPostcodesByRegionAsync(req);

        Assert.Contains(resp.Messages, m => m.Message == "Invalid postcode.");
    }

    [Fact]
    public async Task SortPostcodesByRegionAsync_UnknownPostcode_BucketsAsUnassigned()
    {
        var svc = NewSvc(out _, countryCode: "NZ");
        var req = new SortPostcodesByRegionRequest { Postcodes = ["9999"] };

        var resp = await svc.SortPostcodesByRegionAsync(req);

        Assert.True(resp.Success);
        var group = resp.Depots.Single();
        Assert.Equal(0, group.Id);
        Assert.Equal("Unassigned", group.Name);
        Assert.Equal(new[] { "9999" }, group.Postcodes.ToArray());
    }

    [Fact]
    public async Task SortPostcodesByRegionAsync_GroupsByResolvedDepot()
    {
        var svc = NewSvc(out var seed, countryCode: "NZ");
        var depot = new TblBulkRegion { BulkRegionId = 1, Name = "Auckland" };
        seed.TblBulkRegions.Add(depot);
        seed.BulkZonePostcodes.Add(new BulkZonePostcode { Id = 1, PostCode = 1010, DepotId = 1, Depot = depot, PostcodeGroupId = null });
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var req = new SortPostcodesByRegionRequest { Postcodes = ["1010", "9999"] };
        var resp = await svc.SortPostcodesByRegionAsync(req);

        Assert.True(resp.Success);
        var byName = resp.Depots.ToDictionary(d => d.Name, d => d.Postcodes.ToArray());
        Assert.Equal(new[] { "1010" }, byName["Auckland"]);
        Assert.Equal(new[] { "9999" }, byName["Unassigned"]);
    }

    // ---------------- Format sanity via AddressUtility (touched inside svc) -----

    [Theory]
    [InlineData(null, null)]
    [InlineData("", null)]
    [InlineData("  ", null)]
    [InlineData("abc", null)]
    [InlineData("0", null)]
    [InlineData("42", "0042")]
    [InlineData(" 1010 ", "1010")]
    public void AddressUtility_FormatPostCode_Trivia(string input, string expected)
    {
        Assert.Equal(expected, AddressUtility.FormatPostCode(input));
    }

    private static void DefaultHeaders(DynamicDespatchDbContext seed, params int[] scheduleIds) =>
        seed.BulkRunScheduleHeaders.AddRange(scheduleIds.Select(id =>
            new BulkRunScheduleHeader { ScheduleId = id, Name = $"Default {id}", IsDefault = true, IsActive = true }));
}
