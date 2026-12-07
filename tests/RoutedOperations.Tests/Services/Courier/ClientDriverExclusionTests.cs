// M4d (Client Driver, ClientType 7). Tenant-side pickers never offer a Client
// Driver courier (tucCourier.NpAgentId -> tucAgents.AgentKind = 'ClientDriver'),
// and writes that put a courier on tenant work refuse one. Normal and NP
// couriers stay in every list.
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging.Abstractions;
using RoutedOperations.Core.Application.Dtos.BulkImport.Bulk;
using RoutedOperations.Core.Application.Dtos.RecurringLinehaul;
using RoutedOperations.Core.Application.Dtos.RecurringRoute;
using RoutedOperations.Core.Application.Services.Courier;
using RoutedOperations.Core.Application.Services.DriverScheduling;
using RoutedOperations.Core.Application.Services.Np;
using RoutedOperations.Core.Application.Services.RecurringLinehaul;
using RoutedOperations.Core.Application.Services.RecurringRoute;
using RoutedOperations.Core.Application.Services.RouteViewer;
using RoutedOperations.Core.Application.Services.Schedule;
using RoutedOperations.Core.Application.Utilities;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;
using RoutedOperations.Tests.Services.BulkImport;
using RoutedOperations.Tests.Services.RouteViewer;
using RouteEntity = RoutedOperations.Core.Domain.Despatch.Route;
using RvAssignRequest = RoutedOperations.Core.Application.Dtos.RouteViewer.BulkAssignRequest;

namespace RoutedOperations.Tests.Services.Courier;

public class ClientDriverExclusionTests
{
    private const int ClientDriverAgent = 50;
    private const int NpAgent = 60;
    private const int Normal = 1, NpCourier = 2, ClientDriver = 3;
    private static readonly int[] Kept = [Normal, NpCourier];

    /// <summary>One normal courier, one NP courier, one Client Driver courier (code CD3).</summary>
    private static void SeedCouriers(DespatchContext c, int? regionId = null)
    {
        c.TucAgents.AddRange(
            new TucAgent { UcagId = ClientDriverAgent, UcagName = "Acme fleet", AgentKind = AgentKinds.ClientDriver },
            new TucAgent { UcagId = NpAgent, UcagName = "NP", IsNetworkPartner = true });
        c.TucCouriers.AddRange(
            new TucCourier { UccrId = Normal, Code = "1", UccrName = "Norm", UccrSurname = "Al", Active = true, RegionId = regionId },
            new TucCourier { UccrId = NpCourier, Code = "2", UccrName = "Nev", UccrSurname = "Pe", Active = true, NpAgentId = NpAgent, RegionId = regionId },
            new TucCourier { UccrId = ClientDriver, Code = "CD3", UccrName = "Cli", UccrSurname = "Dee", Active = true, NpAgentId = ClientDriverAgent, RegionId = regionId });
        c.SaveChanges();
    }

    // -------- CourierCandidateFilter --------

    [Fact]
    public async Task ExcludeClientDrivers_KeepsNormalAndNpCouriers()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await using var ctx = CockpitTestHarness.Context(opts);
        SeedCouriers(ctx);

        var ids = await ctx.TucCouriers.ExcludeClientDrivers(ctx).Select(c => c.UccrId).OrderBy(i => i).ToListAsync(TestContext.Current.CancellationToken);

        Assert.Equal(Kept, ids);
    }

    [Fact]
    public async Task RefusedCourierCodes_TenantClientRefused_OwnTypeSevenClientAllowed_SharedCodeNotRefused()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await using var ctx = CockpitTestHarness.Context(opts);
        SeedCouriers(ctx);
        ctx.TucClients.AddRange(
            new TucClient { UcclId = 5, UcclCode = "T", UcclName = "Tenant client", ClientTypeId = 2 },
            new TucClient { UcclId = 7, UcclCode = "A", UcclName = "Acme", ClientTypeId = 7, NpAgentId = ClientDriverAgent },
            new TucClient { UcclId = 8, UcclCode = "B", UcclName = "Other CD", ClientTypeId = 7, NpAgentId = 999 });
        await ctx.SaveChangesAsync(TestContext.Current.CancellationToken);

        Assert.Equal(["CD3"], await ctx.RefusedCourierCodesAsync(5, ["cd3 ", "1", "2"], TestContext.Current.CancellationToken));
        Assert.Empty(await ctx.RefusedCourierCodesAsync(7, ["CD3"], TestContext.Current.CancellationToken));
        Assert.Equal(["CD3"], await ctx.RefusedCourierCodesAsync(8, ["CD3"], TestContext.Current.CancellationToken));

        ctx.TucCouriers.Add(new TucCourier { UccrId = 4, Code = "CD3", UccrName = "Same code", Active = true });
        await ctx.SaveChangesAsync(TestContext.Current.CancellationToken);
        Assert.Empty(await ctx.RefusedCourierCodesAsync(5, ["CD3"], TestContext.Current.CancellationToken));
        Assert.True(await ctx.IsRefusedForClientAsync(5, ClientDriver, TestContext.Current.CancellationToken));
        Assert.False(await ctx.IsRefusedForClientAsync(7, ClientDriver, TestContext.Current.CancellationToken));
        Assert.False(await ctx.IsRefusedForClientAsync(5, NpCourier, TestContext.Current.CancellationToken));
    }

    // -------- RouteViewerAssignmentService --------

    private static RouteViewerAssignmentService NewAssignmentSvc(out DbContextOptions<DespatchContext> opts)
    {
        opts = RouteViewerTestHarness.NewOptions();
        var resolver = Substitute.For<INpScopeResolver>();
        resolver.ResolveAsync().Returns(new NpScope(true, null));
        return new RouteViewerAssignmentService(RouteViewerTestHarness.Factory(opts), resolver, Substitute.For<INpScopeGuard>(),
            Branches.BranchTestDoubles.Unrestricted(), NullLogger<RouteViewerAssignmentService>.Instance);
    }

    [Fact]
    public async Task RouteViewer_AssignableTargetsAndSearch_ExcludeClientDriver()
    {
        var sut = NewAssignmentSvc(out var opts);
        using (var seed = RouteViewerTestHarness.Context(opts)) SeedCouriers(seed);

        var targets = await sut.GetAssignableTargetsAsync(100);
        var search = await sut.SearchCouriersAsync(100, null, 50);

        Assert.Equal(Kept, targets.Couriers.Select(c => c.Id).OrderBy(i => i));
        Assert.Equal(Kept, search.Select(c => c.Id).OrderBy(i => i));
    }

    [Fact]
    public async Task RouteViewer_AssignToClientDriver_RefusedBeforeAnyWrite()
    {
        var sut = NewAssignmentSvc(out var opts);
        using (var seed = RouteViewerTestHarness.Context(opts))
        {
            SeedCouriers(seed);
            seed.TucJobs.Add(new TucJob { UcjbId = 10, UcjbNumber = "J10" });
            seed.SaveChanges();
        }

        var result = await sut.AssignAsync(new RvAssignRequest { JobIds = [10], TargetType = "Courier", TargetId = ClientDriver });

        Assert.Equal(1, result.Failed);
        Assert.Equal(0, result.Succeeded);
        Assert.Contains(result.Errors, e => e.Contains(CourierCandidateFilter.RefusalMessage));
        using var verify = RouteViewerTestHarness.Context(opts);
        Assert.Null((await verify.TucJobs.SingleAsync(j => j.UcjbId == 10, TestContext.Current.CancellationToken)).UcjbCourierId);
    }

    // -------- RouteViewerCourierService (SP post-filter) --------

    private sealed class FakeCourierSps(IDbContextFactory<DynamicDespatchDbContext> f, INpScopeResolver r)
        : RouteViewerCourierService(f, r, Branches.BranchTestDoubles.Unrestricted(), NullLogger<RouteViewerCourierService>.Instance)
    {
        private static readonly int[] All = [Normal, NpCourier, ClientDriver];
        protected override Task<List<RawCourierSearchRow>> RunCourierSearchSpAsync(string? searchTerm) =>
            Task.FromResult(All.Select(id => new RawCourierSearchRow { ID = id, Text = $"#{id}" }).ToList());
        protected override Task<List<RawCourierRow>> RunActiveCouriersSpAsync(DateTime? runDate) =>
            Task.FromResult(All.Select(id => new RawCourierRow { courierID = id, courierName = $"#{id}" }).ToList());
    }

    [Fact]
    public async Task RouteViewerCourierService_ActiveAndSearch_DropClientDriverRows()
    {
        var opts = RouteViewerTestHarness.NewOptions();
        using (var seed = RouteViewerTestHarness.Context(opts)) SeedCouriers(seed);
        var resolver = Substitute.For<INpScopeResolver>();
        resolver.ResolveAsync().Returns(new NpScope(true, null));
        var sut = new FakeCourierSps(RouteViewerTestHarness.Factory(opts), resolver);

        Assert.Equal(Kept, (await sut.GetActiveCouriersAsync(null)).Select(c => c.CourierId).OrderBy(i => i));
        Assert.Equal(Kept, (await sut.SearchActiveCouriersAsync("x")).Select(c => c.CourierId).OrderBy(i => i));
    }

    // -------- CourierService (cached couriers:active) --------

    [Fact]
    public async Task CourierService_ActiveList_ExcludesClientDriver()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        using (var seed = CockpitTestHarness.Context(opts)) SeedCouriers(seed);
        var http = Substitute.For<IHttpContextAccessor>();
        http.HttpContext.Returns(new DefaultHttpContext());
        var sut = new CourierService(CockpitTestHarness.Factory(opts), new TenantScopedCache(new MemoryCache(new MemoryCacheOptions()), http),
            Branches.BranchTestDoubles.Unrestricted());

        Assert.Equal(Kept, (await sut.GetActiveAsync()).Select(c => c.CourierId).OrderBy(i => i));
    }

    // -------- RecurringRouteService --------

    private static RecurringRouteService NewRouteSvc(out DbContextOptions<DespatchContext> opts)
    {
        opts = CockpitTestHarness.NewInMemoryOptions();
        var accessor = Substitute.For<IHttpContextAccessor>();
        accessor.HttpContext.Returns(new DefaultHttpContext());
        return new RecurringRouteService(CockpitTestHarness.Factory(opts), accessor);
    }

    [Fact]
    public async Task RecurringRoute_AssignableTargets_ExcludeClientDriver()
    {
        var sut = NewRouteSvc(out var opts);
        using (var seed = CockpitTestHarness.Context(opts)) SeedCouriers(seed);

        var targets = await sut.GetAssignableTargetsAsync();

        Assert.Equal(Kept, targets.Couriers.Select(c => c.Id).OrderBy(i => i));
    }

    [Fact]
    public async Task RecurringRoute_Writes_RefuseClientDriver_AllowNormal()
    {
        var sut = NewRouteSvc(out var opts);
        using (var seed = CockpitTestHarness.Context(opts))
        {
            SeedCouriers(seed);
            seed.Routes.Add(new RouteEntity
            {
                RouteId = 20, Name = "Legacy CD", Area = "", DefaultTargetType = 1, DefaultCourierId = ClientDriver,
                Active = true, CreatedAt = DateTime.UtcNow, CreatedBy = "sys"
            });
            seed.SaveChanges();
        }

        var create = await Assert.ThrowsAsync<InvalidOperationException>(() => sut.CreateAsync(Req(ClientDriver)));
        Assert.Contains(CourierCandidateFilter.RefusalMessage, create.Message);
        await Assert.ThrowsAsync<InvalidOperationException>(() => sut.UpdateAsync(20, Req(ClientDriver)));
        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            sut.AddRosterAsync(20, new UpsertRouteRosterRequest(1, ClientDriver, null, 1)));
        // Copy inherits the source's default, so a Client Driver default cannot spread.
        await Assert.ThrowsAsync<InvalidOperationException>(() => sut.CopyAsync(20, new CopyRouteRequest("Copy", null, null, null, false)));

        var ok = await sut.CreateAsync(Req(NpCourier));
        Assert.NotNull(ok);
        Assert.NotNull(await sut.AddRosterAsync(ok.RouteId, new UpsertRouteRosterRequest(1, Normal, null, 1)));
        return;

        UpsertRouteRequest Req(int courierId) => new("R", "", 1, courierId, [], true, []);
    }

    // -------- RecurringLinehaulService --------

    private static RecurringLinehaulService NewLinehaulSvc(out DbContextOptions<DespatchContext> opts)
    {
        opts = CockpitTestHarness.NewInMemoryOptions();
        using var seed = CockpitTestHarness.Context(opts);
        SeedCouriers(seed);
        seed.TblBulkRegions.AddRange(
            new TblBulkRegion { BulkRegionId = 1, Name = "A", Active = true },
            new TblBulkRegion { BulkRegionId = 2, Name = "B", Active = true });
        seed.TblbulkLinehaulRuns.Add(new TblbulkLinehaulRun { Id = 30, RunName = "CD run", FromDepotId = 1, ToDepotId = 2, Mode = 1, DefaultTargetType = 1, CourierId = ClientDriver });
        seed.SaveChanges();
        return new RecurringLinehaulService(CockpitTestHarness.Factory(opts));
    }

    [Fact]
    public async Task RecurringLinehaul_Lookups_ExcludeClientDriver()
    {
        var sut = NewLinehaulSvc(out _);

        var lookups = await sut.GetLookupsAsync();

        Assert.Equal(Kept, lookups.Couriers.Select(c => c.Id).OrderBy(i => i));
    }

    [Fact]
    public async Task RecurringLinehaul_Writes_RefuseClientDriver()
    {
        var sut = NewLinehaulSvc(out _);

        var create = await sut.CreateAsync(Dto("New", ClientDriver));
        Assert.Equal(CourierCandidateFilter.RefusalMessage + ".", create.ValidationError);
        Assert.Equal(CourierCandidateFilter.RefusalMessage + ".", (await sut.UpdateAsync(30, Dto("CD run", ClientDriver))).ValidationError);
        Assert.Equal(CourierCandidateFilter.RefusalMessage + ".", (await sut.CopyAsync(30)).ValidationError);
        Assert.Null(await sut.UpsertRosterCellAsync(new LinehaulRosterUpsertDto { LinehaulRunId = 30, DayOfWeek = 1, TargetType = "Courier", TargetId = ClientDriver }));

        Assert.Null((await sut.CreateAsync(Dto("Fine", Normal))).ValidationError);
        Assert.NotNull(await sut.UpsertRosterCellAsync(new LinehaulRosterUpsertDto { LinehaulRunId = 30, DayOfWeek = 1, TargetType = "Courier", TargetId = NpCourier }));
        return;

        RecurringLinehaulRunUpsertDto Dto(string name, int courierId) => new()
        {
            RunName = name, FromDepotId = 1, ToDepotId = 2, DefaultTargetType = "Courier", DefaultTargetId = courierId
        };
    }

    // -------- ScheduleService / DriverSchedulingService --------

    [Fact]
    public async Task ScheduleService_Lookups_ExcludeClientDriver()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        using (var seed = CockpitTestHarness.Context(opts)) SeedCouriers(seed);
        var accessor = new HttpContextAccessor();
        var sut = new ScheduleService(CockpitTestHarness.Factory(opts), NullLogger<ScheduleService>.Instance,
            new TenantScopedCache(new MemoryCache(new MemoryCacheOptions()), accessor), Substitute.For<IScheduleConverter>(), accessor);

        var lookups = await sut.GetLookupsAsync();

        Assert.Equal(Kept, lookups.Couriers.Select(c => c.Id).OrderBy(i => i));
    }

    [Fact]
    public async Task DriverScheduling_CouriersBySchedule_ExcludeClientDriver()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        long scheduleId;
        using (var seed = CockpitTestHarness.Context(opts))
        {
            seed.TblBulkRegions.Add(new TblBulkRegion { BulkRegionId = 1, Name = "Auckland" });
            SeedCouriers(seed, regionId: 1);
            var s = new CourierSchedule
            {
                Created = DateTime.UtcNow, BookDate = DateTime.Today.AddDays(1), Name = "Morning", LocationId = 1,
                StartTime = new TimeOnly(8, 0), EndTime = new TimeOnly(17, 0), Wanted = 3, NotificationSent = DateTime.UtcNow
            };
            seed.CourierSchedules.Add(s);
            seed.SaveChanges();
            scheduleId = s.Id;
        }
        var http = Substitute.For<IHttpContextAccessor>();
        var ctx = new DefaultHttpContext
        {
            User = new System.Security.Claims.ClaimsPrincipal(new System.Security.Claims.ClaimsIdentity(
            [
                new System.Security.Claims.Claim("CountryCode", "NZ"),
                new System.Security.Claims.Claim("TimeZone", "Pacific/Auckland")
            ], "test"))
        };
        http.HttpContext.Returns(ctx);
        var sut = new DriverSchedulingService(CockpitTestHarness.Factory(opts), http, new PhoneNormaliser(http), new HubUrlProvider(http));

        var rows = await sut.GetCouriersByScheduleAsync(scheduleId);

        Assert.Equal(Kept, rows.Select(r => r.Courier.Id).OrderBy(i => i));
    }

    // -------- Bulk import courier codes --------

    [Fact]
    public async Task BulkImport_OnDemandRowWithClientDriverCode_RefusedWithRowError()
    {
        var svc = BulkImportServiceV2CoreTests.NewSvc(out var seed, out _, countryCode: "US", clientTypeId: "4", timeZone: "UTC");
        SeedCouriers(seed);
        BulkImportServiceV2JobFactoryTests.SeedMinimalClient(seed, 5, speedId: 1);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var resp = await svc.Import(contactId: 1, new BulkImportRequest
        {
            ClientId = 5, SpeedId = 1, BookDate = DateTime.UtcNow.AddDays(10), JobType = "ondemand",
            Jobs = [new() { JobNumber = "J1", ToAddress = "T", ToContact = "C", CourierCode = "CD3" }]
        });

        Assert.False(resp.Success);
        Assert.Contains(resp.Messages, m => m.Message == $"Job J1: {CourierCandidateFilter.RefusalMessage}");
    }

    [Fact]
    public async Task BulkComplete_ClientDriverCode_RefusedOnTenantClient_AllowedOnOwnTypeSevenClient()
    {
        var svc = BulkImportServiceV2CoreTests.NewSvc(out var seed, out _);
        SeedCouriers(seed);
        seed.TucClients.AddRange(
            new TucClient { UcclId = 5, UcclCode = "T", UcclName = "Tenant client", UcclActive = true, ClientTypeId = 2 },
            new TucClient { UcclId = 7, UcclCode = "A", UcclName = "Acme", UcclActive = true, ClientTypeId = 7, NpAgentId = ClientDriverAgent });
        seed.TucJobs.AddRange(
            new TucJob { UcjbId = 10, UcjbNumber = "N10", UcjbClientId = 5 },
            new TucJob { UcjbId = 11, UcjbNumber = "N11", UcjbClientId = 7 });
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var refused = await svc.BulkCompleteJobs(contactId: 1, Req(5, 10));
        var allowed = await svc.BulkCompleteJobs(contactId: 1, Req(7, 11));

        Assert.False(refused.Success);
        Assert.Contains(refused.Messages, m => m.Message?.Contains($"N10: {CourierCandidateFilter.RefusalMessage}") == true);
        Assert.True(allowed.Success);
        seed.ChangeTracker.Clear();
        Assert.False((await seed.TucJobs.SingleAsync(j => j.UcjbId == 10, TestContext.Current.CancellationToken)).UcjbJobDone);
        var own = await seed.TucJobs.SingleAsync(j => j.UcjbId == 11, TestContext.Current.CancellationToken);
        Assert.True(own.UcjbJobDone);
        Assert.Equal(ClientDriver, own.UcjbCourierId);
        return;

        BulkJobCompleteRequest Req(int clientId, int jobId) => new()
        {
            ClientId = clientId, JobType = "ondemand",
            Jobs = [new() { JobId = jobId, JobNumber = $"N{jobId}", CourierCode = "CD3" }]
        };
    }
}
