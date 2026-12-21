using System.Reflection;
using System.Security.Claims;
using System.Text.Json;
using DeliverDifferent.AccessControl.Authorization;
using DeliverDifferent.AccessControl.Features;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Abstractions;
using Microsoft.AspNetCore.Mvc.Controllers;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.AspNetCore.Mvc.Infrastructure;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using RoutedOperations.API.Controllers;
using RoutedOperations.Core.Application.Dtos.RouteViewer;
using RoutedOperations.Core.Application.Services.Branches;
using RoutedOperations.Core.Application.Services.Job;
using RoutedOperations.Core.Application.Services.Np;
using RoutedOperations.Core.Application.Services.RouteViewer;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;
using RoutedOperations.Tests.Controllers;
using RoutedOperations.Tests.Services;

namespace RoutedOperations.Tests.Branches;

// Route Viewer / Route Builder Branch filter (card kevin-route-runs-region-filter-2026-12-19, M2-M4 P1).
// Why these matter:
//   - The switch is per tenant and OFF by default (decision Q1): a tenant that has not opted in must get
//     exactly today's lists whatever a screen sends, or a stale client could hide runs from dispatchers.
//   - A branch-limited user may only narrow inside their own branches. Asking for someone else's branch
//     must come back empty, never widen to "no filter" (that would leak the other branch's runs).
//   - The Overview ignores the selection (Q2) but a limited user must still not see other branches' rows.
public class BranchFilterTests
{
    private const int Sydney = 1;
    private const int Melbourne = 2;
    private static readonly DateTime Day = new(2026, 12, 21);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static IBranchFilterGate Gate(bool on)
    {
        var gate = Substitute.For<IBranchFilterGate>();
        gate.IsEnabledAsync().Returns(on);
        return gate;
    }

    // ---- normaliser rules ----

    [Fact]
    public void GateOff_IgnoresWhateverWasSent()
    {
        Assert.Equal(BranchFilter.None, BranchFilterNormaliser.Normalise(false, false, [], "1,2"));
        Assert.Equal(BranchFilter.None, BranchFilterNormaliser.Normalise(false, true, [Sydney], "2"));
    }

    [Fact]
    public void Unrestricted_PassesTheRequestThrough_Cleaned()
    {
        Assert.Equal(new BranchFilter("1,2", false), BranchFilterNormaliser.Normalise(true, false, [], " 2,1,2,x,-3 "));
    }

    [Fact]
    public void EmptyRequest_IsNoNarrowing_ForEveryone()
    {
        Assert.Equal(BranchFilter.None, BranchFilterNormaliser.Normalise(true, false, [], null));
        Assert.Equal(BranchFilter.None, BranchFilterNormaliser.Normalise(true, true, [Sydney], ""));
    }

    [Fact]
    public void Restricted_IsIntersectedWithTheClaim()
    {
        Assert.Equal(new BranchFilter("1", false), BranchFilterNormaliser.Normalise(true, true, [Sydney], "1,2"));
    }

    // Plan test 8: claim [1], request [2] -> empty, not "no filter".
    [Fact]
    public void Restricted_AskingOnlyForAnotherBranch_IsNoRows()
    {
        Assert.Equal(new BranchFilter(null, true), BranchFilterNormaliser.Normalise(true, true, [Sydney], "2"));
    }

    // F5: "Select all" must mean the same as selecting nothing. Sending every branch id as @Branches would drop
    // clients with no branch (house clients), so a dispatcher ticking every box would silently lose runs.
    [Fact]
    public void Unrestricted_EveryVisibleBranchSelected_IsNoNarrowing()
    {
        Assert.Equal(BranchFilter.None, BranchFilterNormaliser.Normalise(true, false, [], "2,1", [Sydney, Melbourne]));
        Assert.Equal(new BranchFilter("1", false), BranchFilterNormaliser.Normalise(true, false, [], "1", [Sydney, Melbourne]));
        // A limited caller's "all" is their claim; the claim intersection still applies (never widened to NULL here).
        Assert.Equal(new BranchFilter("1", false), BranchFilterNormaliser.Normalise(true, true, [Sydney], "1", [Sydney, Melbourne]));
    }

    [Fact]
    public async Task Normaliser_EveryActiveBranchSelected_ReadsTheBranchTable()
    {
        var opts = ControllerTestHarness.NewOptions();
        await using (var seed = CockpitTestHarness.Context(opts))
        {
            seed.TblBranches.AddRange(
                new TblBranch { BranchId = Sydney, Name = "Sydney", IsDefault = true, Active = true },
                new TblBranch { BranchId = Melbourne, Name = "Melbourne", Active = true },
                new TblBranch { BranchId = 3, Name = "Closed", Active = false });
            await seed.SaveChangesAsync(Ct);
        }
        var n = new BranchFilterNormaliser(Gate(true), BranchTestDoubles.Unrestricted(), ControllerTestHarness.Factory(opts));

        Assert.Equal(BranchFilter.None, await n.NormaliseAsync("1,2"));             // the inactive branch is not in the list
        Assert.Equal(new BranchFilter("2", false), await n.NormaliseAsync("2"));
    }

    [Fact]
    public async Task Normaliser_ReadsGateAndClaim()
    {
        var guard = Substitute.For<IBranchScopeGuard>();
        guard.IsRestricted.Returns(true);
        guard.BranchIds.Returns([Sydney]);

        Assert.Equal(new BranchFilter(null, true), await new BranchFilterNormaliser(Gate(true), guard).NormaliseAsync("2"));
        Assert.Equal(BranchFilter.None, await new BranchFilterNormaliser(Gate(false), guard).NormaliseAsync("2"));
    }

    // Plan test 8, service level: the run list returns [] without calling the proc. Under EF InMemory any
    // SqlQueryRaw throws, so reaching the proc would fail the first assertion; the second proves it would.
    [Fact]
    public async Task RunList_RestrictedAskingForAnotherBranch_ReturnsEmptyWithoutCallingTheProc()
    {
        var factory = CockpitTestHarness.Factory(CockpitTestHarness.NewInMemoryOptions());
        var resolver = Substitute.For<INpScopeResolver>();
        resolver.ResolveAsync().Returns(new NpScope(true, null));
        var accessor = Substitute.For<IHttpContextAccessor>();
        accessor.HttpContext.Returns(new DefaultHttpContext());
        var filter = Substitute.For<IBranchFilterNormaliser>();
        var svc = new RouteViewerRunService(factory, resolver, Substitute.For<INpScopeGuard>(), BranchTestDoubles.Unrestricted(),
            new SqlTimeZoneNormalizer(factory), accessor, NullLogger<RouteViewerRunService>.Instance, filter);

        filter.NormaliseAsync("2").Returns(new BranchFilter(null, true));
        var rows = await svc.GetBulkRunListAsync(new BulkRunListRequest { RunDate = Day, BranchIds = "2" });
        Assert.Empty(rows);

        filter.NormaliseAsync("1").Returns(new BranchFilter("1", false));
        await Assert.ThrowsAnyAsync<Exception>(() => svc.GetBulkRunListAsync(new BulkRunListRequest { RunDate = Day, BranchIds = "1" }));
    }

    // ---- tenant switch ----

    [Theory]
    [InlineData("true", true, true)]
    [InlineData("TRUE", true, true)]
    [InlineData("1", true, true)]
    [InlineData("false", true, false)]
    [InlineData("true", false, false)]   // row switched off in Configurator
    public async Task Gate_IsOnOnlyForAnActiveTrueRow(string value, bool active, bool expected)
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await using (var seed = CockpitTestHarness.Context(opts))
        {
            seed.AppConfigs.Add(new AppConfig { Id = 1, ConfigKey = BranchFilterGate.ConfigKey, ConfigValue = value, IsActive = active });
            await seed.SaveChangesAsync(Ct);
        }

        Assert.Equal(expected, await new BranchFilterGate(CockpitTestHarness.Factory(opts)).IsEnabledAsync());
    }

    [Fact]
    public async Task Gate_NoRow_IsOff()
    {
        Assert.False(await new BranchFilterGate(CockpitTestHarness.Factory(CockpitTestHarness.NewInMemoryOptions())).IsEnabledAsync());
    }

    // ---- Route Builder jobs (EF, SQLite) ----

    private static TblBulkJob Job(int id, int client) => new()
    {
        BulkJobId = id, JobNumber = $"J{id}", BookDate = Day, BookTime = Day, ClientId = client, ClientCode = $"C{client}",
        Speed = 1, FromAddress = "F", ToAddress = "T"
    };

    private static async Task<DbContextOptions<DespatchContext>> SeedJobs(DbContextOptions<DespatchContext> opts)
    {
        await using var seed = CockpitTestHarness.Context(opts);
        seed.TblBranches.AddRange(
            new TblBranch { BranchId = Sydney, Name = "Sydney", IsDefault = true, Active = true },
            new TblBranch { BranchId = Melbourne, Name = "Melbourne", Active = true });
        seed.TucClients.AddRange(
            new TucClient { UcclId = 10, UcclCode = "SYD", BranchId = Sydney, ClientTypeId = 2, MaxJobsPerRun = 20 },
            new TucClient { UcclId = 20, UcclCode = "MEL", BranchId = Melbourne, ClientTypeId = 2, MaxJobsPerRun = 20 },
            new TucClient { UcclId = 30, UcclCode = "NOB", BranchId = null, ClientTypeId = 2, MaxJobsPerRun = 20 });
        seed.TblBulkJobs.AddRange(Job(1, 10), Job(2, 20), Job(3, 30));
        await seed.SaveChangesAsync(Ct);
        return opts;
    }

    private static async Task<int[]> Jobs(DbContextOptions<DespatchContext> opts, IBranchScopeGuard guard, bool gateOn, string? branchIds)
    {
        var factory = CockpitTestHarness.Factory(opts);
        var svc = new JobService(factory, guard, new BranchFilterNormaliser(Gate(gateOn), guard));
        var rows = await svc.GetBulkJobsAsync(Day, null, null, null, null, branchIds);
        return [.. rows.Select(j => j.BulkJobId).Order()];
    }

    [Fact]
    public async Task RouteBuilderJobs_BranchSelection_KeepsOnlyThatBranchesClients()
    {
        var (baseOpts, keeper) = CockpitTestHarness.NewSqliteOptions();
        await using var _k = keeper;
        var opts = await SeedJobs(baseOpts);
        var all = BranchTestDoubles.Unrestricted();

        Assert.Equal(new[] { 2 }, await Jobs(opts, all, true, "2"));          // a client with no branch is in no selection
        Assert.Equal(new[] { 1, 2 }, await Jobs(opts, all, true, "1,2"));
        Assert.Equal(new[] { 1, 2, 3 }, await Jobs(opts, all, true, null));   // nothing selected = no narrowing
        Assert.Equal(new[] { 1, 2, 3 }, await Jobs(opts, all, false, "2"));   // switch off = today's list
    }

    [Fact]
    public async Task RouteBuilderJobs_RestrictedUser_CannotWidenPastTheirClaim()
    {
        var (baseOpts, keeper) = CockpitTestHarness.NewSqliteOptions();
        await using var _k = keeper;
        var opts = await SeedJobs(baseOpts);
        var resolver = Substitute.For<IBranchScopeResolver>();
        resolver.Resolve().Returns(BranchScope.Restricted([Sydney]));
        var sydney = new BranchScopeGuard(resolver, CockpitTestHarness.Factory(opts));

        Assert.Empty(await Jobs(opts, sydney, true, "2"));
        Assert.Equal(new[] { 1 }, await Jobs(opts, sydney, true, "1,2"));
    }

    // ---- filters/branches ----

    private static async Task<JsonElement> Branches(bool gateOn, IBranchScopeGuard? guard = null, IHttpContextAccessor? accessor = null)
    {
        var opts = ControllerTestHarness.NewOptions();
        await using (var seed = CockpitTestHarness.Context(opts))
        {
            seed.TblBranches.AddRange(
                new TblBranch { BranchId = Sydney, Name = "Sydney", IsDefault = true, Active = true },
                new TblBranch { BranchId = Melbourne, Name = "Melbourne", Active = true },
                new TblBranch { BranchId = 3, Name = "Closed", Active = false });
            await seed.SaveChangesAsync(Ct);
        }
        var factory = ControllerTestHarness.Factory(opts);
        var g = guard ?? BranchTestDoubles.Unrestricted();
        var svc = new RouteViewerFilterService(factory, Substitute.For<INpScopeResolver>(), g,
            accessor ?? ControllerTestHarness.Accessor(clientTypeId: "4", contactId: "12"), NullLogger<RouteViewerFilterService>.Instance,
            new BranchFilterNormaliser(Gate(gateOn), g));
        var ok = Assert.IsType<OkObjectResult>(await new RunViewerFilterController(svc).GetBranches());
        return JsonSerializer.SerializeToElement(ok.Value);
    }

    [Fact]
    public async Task BranchesEndpoint_SwitchOff_IsDisabledWithNoRows()
    {
        var body = await Branches(false);
        Assert.False(body.GetProperty("enabled").GetBoolean());
        Assert.Equal(0, body.GetProperty("response").GetArrayLength());
    }

    [Fact]
    public async Task BranchesEndpoint_SwitchOn_ListsActiveBranchesByName()
    {
        var body = await Branches(true);
        Assert.True(body.GetProperty("enabled").GetBoolean());
        Assert.Equal(new[] { "Melbourne", "Sydney" },
            body.GetProperty("response").EnumerateArray().Select(r => r.GetProperty("label").GetString()).ToArray());
    }

    [Fact]
    public async Task BranchesEndpoint_RestrictedUser_SeesOnlyTheirBranches()
    {
        var guard = Substitute.For<IBranchScopeGuard>();
        guard.IsRestricted.Returns(true);
        guard.BranchIds.Returns([Sydney]);
        var body = await Branches(true, guard);
        Assert.Equal(new[] { Sydney },
            body.GetProperty("response").EnumerateArray().Select(r => r.GetProperty("id").GetInt32()).ToArray());
    }

    // F2: network partners are never branch limited (BranchScopeResolver), so without this they would get every
    // tenant branch name. The control is hidden for them anyway; the API must not hand out the list either.
    [Fact]
    public async Task BranchesEndpoint_NetworkPartner_IsDisabledWithNoRows()
    {
        var accessor = Substitute.For<IHttpContextAccessor>();
        accessor.HttpContext.Returns(new DefaultHttpContext
        {
            User = new ClaimsPrincipal(new ClaimsIdentity(
                [new Claim("ClientTypeId", "3"), new Claim("IsNetworkPartner", "True"), new Claim("NpAgentId", "7"), new Claim("CurrentTenantID", "1")], "test"))
        });
        var body = await Branches(true, accessor: accessor);
        Assert.False(body.GetProperty("enabled").GetBoolean());
        Assert.Equal(0, body.GetProperty("response").GetArrayLength());
    }

    // ---- feature switches on filters/branches (F3) ----
    // Route Builder shows the same Branch control, so a tenant or user with only ro-route-builder must be able to
    // read the list. The other Route Viewer filter lookups must NOT open up to Route Builder as a side effect.
    // Runs the real RequireFeature filters in MVC order (controller, then action).

    private static async Task<int> FeatureStatus(string action, params string[] visible)
    {
        var resolver = Substitute.For<IClientTypeFeatureResolver>();
        resolver.ResolveForCurrentUserAsync().Returns(new HashSet<string>(visible));
        var bypass = Substitute.For<IFeatureSwitchBypass>();
        bypass.Bypasses(Arg.Any<ClaimsPrincipal>()).Returns(false);
        var services = new ServiceCollection().AddSingleton(resolver).AddSingleton(bypass).BuildServiceProvider();
        var http = new DefaultHttpContext
        {
            RequestServices = services,
            User = new ClaimsPrincipal(new ClaimsIdentity(
                [new Claim("ClientTypeId", "4"), new Claim("IsNetworkPartner", "False"), new Claim("CurrentTenantID", "1")], "test"))
        };

        var type = typeof(RunViewerFilterController);
        var method = type.GetMethod(action)!;
        var onController = type.GetCustomAttributes<RequireFeatureAttribute>(true).Cast<IFilterMetadata>().ToList();
        var onAction = method.GetCustomAttributes<RequireFeatureAttribute>(true).Cast<IFilterMetadata>().ToList();
        var filters = onController.Concat(onAction).ToList();
        var descriptor = new ControllerActionDescriptor
        {
            MethodInfo = method,
            ControllerTypeInfo = type.GetTypeInfo(),
            FilterDescriptors =
            [
                .. onController.Select(f => new FilterDescriptor(f, FilterScope.Controller)),
                .. onAction.Select(f => new FilterDescriptor(f, FilterScope.Action)),
            ],
            EndpointMetadata = [.. filters.Cast<object>()],
        };
        var ctx = new AuthorizationFilterContext(new ActionContext(http, new RouteData(), descriptor), filters);
        foreach (var f in filters.Cast<IAsyncAuthorizationFilter>())
        {
            await f.OnAuthorizationAsync(ctx);
            if (ctx.Result != null) break;
        }

        return ctx.Result switch
        {
            null => 200,
            ForbidResult => 403,
            IStatusCodeActionResult s => s.StatusCode ?? 0,
            _ => 0,
        };
    }

    [Fact]
    public async Task BranchesEndpoint_RouteBuilderOnly_IsAllowed()
    {
        Assert.Equal(200, await FeatureStatus(nameof(RunViewerFilterController.GetBranches), "ro-route-builder"));
        Assert.Equal(200, await FeatureStatus(nameof(RunViewerFilterController.GetBranches), "ro-route-viewer-runs"));
    }

    [Fact]
    public async Task BranchesEndpoint_NeitherFeature_IsForbidden()
    {
        Assert.Equal(403, await FeatureStatus(nameof(RunViewerFilterController.GetBranches)));
        Assert.Equal(403, await FeatureStatus(nameof(RunViewerFilterController.GetBranches), "ro-bulk-import"));
    }

    [Fact]
    public async Task OtherFilterLookups_StayRouteViewerOnly()
    {
        Assert.Equal(403, await FeatureStatus(nameof(RunViewerFilterController.GetRegions), "ro-route-builder"));
        Assert.Equal(200, await FeatureStatus(nameof(RunViewerFilterController.GetRegions), "ro-linehaul"));
    }

    // ---- regions + overview rules ----

    [Fact]
    public void Regions_SelectedBranchesDepots_PlusDepotsWithNoBranch()
    {
        Assert.True(RouteViewerFilterService.DepotInBranches(Melbourne, [Melbourne]));
        Assert.True(RouteViewerFilterService.DepotInBranches(null, [Melbourne]));    // Q4: NULL-branch depot under every branch
        Assert.False(RouteViewerFilterService.DepotInBranches(Sydney, [Melbourne]));
        Assert.True(RouteViewerFilterService.DepotInBranches(Sydney, []));           // no selection
    }

    [Fact]
    public void Overview_RestrictedUser_KeepsOwnBranchRows_AndNoBranchOnlyWithDefaultBranch()
    {
        int?[] rows = [Sydney, Melbourne, null];

        Assert.Equal(new int?[] { Sydney, null }, RouteViewerRunService.OverviewRowsInScope(rows, r => r, true, [Sydney], true).ToArray());
        Assert.Equal(new int?[] { Melbourne }, RouteViewerRunService.OverviewRowsInScope(rows, r => r, true, [Melbourne], false).ToArray());
        Assert.Equal(rows, RouteViewerRunService.OverviewRowsInScope(rows, r => r, false, [], false).ToArray());
    }
}
