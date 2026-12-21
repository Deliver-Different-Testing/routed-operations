using Amazon.S3;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging.Abstractions;
using RoutedOperations.Core.Application.Dtos.RouteViewer;
using RoutedOperations.Core.Application.Services.Branches;
using RoutedOperations.Core.Application.Services.Np;
using RoutedOperations.Core.Application.Services.RouteViewer;
using RoutedOperations.Tests.Services;

namespace RoutedOperations.Tests.Branches;

// Branch filter endpoints (card kevin-route-runs-region-filter-2026-12-19, spec test 8; cases from the independent review).
// BranchFilterTests proves the NoRows short-circuit on the run LIST, with a mocked normaliser.
// These drive the REAL BranchFilterNormaliser + a branch-limited guard through every other endpoint that
// takes branchIds, and prove two things per endpoint:
//   1. asking only for a branch outside the claim returns [] WITHOUT reaching the proc;
//   2. asking for an in-claim branch DOES reach the proc (EF InMemory throws on SqlQueryRaw), so the []
//      in (1) comes from the short-circuit, not from some other early return.
// Plus gate OFF: the same out-of-claim request is ignored (NULL) and reaches the proc, i.e. today's path.
[Collection("S3EnvVar")]
public class BranchFilterEndpointsTests
{
    private const int Sydney = 1;
    private static readonly DateTime Day = new(2026, 12, 21);

    private static IBranchScopeGuard SydneyOnly()
    {
        var g = Substitute.For<IBranchScopeGuard>();
        g.IsRestricted.Returns(true);
        g.BranchIds.Returns([Sydney]);
        return g;
    }

    private static IBranchFilterNormaliser Normaliser(bool gateOn, IBranchScopeGuard guard)
    {
        var gate = Substitute.For<IBranchFilterGate>();
        gate.IsEnabledAsync().Returns(gateOn);
        return new BranchFilterNormaliser(gate, guard);
    }

    private static INpScopeResolver Staff()
    {
        var r = Substitute.For<INpScopeResolver>();
        r.ResolveAsync().Returns(new NpScope(true, null));
        return r;
    }

    private static RouteViewerRunService RunSvc(bool gateOn)
    {
        var factory = CockpitTestHarness.Factory(CockpitTestHarness.NewInMemoryOptions());
        var accessor = Substitute.For<IHttpContextAccessor>();
        accessor.HttpContext.Returns(new DefaultHttpContext());
        var guard = SydneyOnly();
        return new RouteViewerRunService(factory, Staff(), Substitute.For<INpScopeGuard>(), guard,
            new SqlTimeZoneNormalizer(factory), accessor, NullLogger<RouteViewerRunService>.Instance, Normaliser(gateOn, guard));
    }

    private static RouteViewerJobService JobSvc(bool gateOn)
    {
        var factory = CockpitTestHarness.Factory(CockpitTestHarness.NewInMemoryOptions());
        var reader = new S3PhotoReader(Substitute.For<IAmazonS3>(), NullLogger<S3PhotoReader>.Instance);
        var guard = SydneyOnly();
        return new RouteViewerJobService(factory, Staff(), Substitute.For<INpScopeGuard>(), guard, reader,
            NullLogger<RouteViewerJobService>.Instance, Normaliser(gateOn, guard));
    }

    private static RouteViewerFilterService FilterSvc(bool gateOn)
    {
        var factory = CockpitTestHarness.Factory(CockpitTestHarness.NewInMemoryOptions());
        var accessor = Substitute.For<IHttpContextAccessor>();
        accessor.HttpContext.Returns(new DefaultHttpContext());
        var guard = SydneyOnly();
        return new RouteViewerFilterService(factory, Staff(), guard, accessor,
            NullLogger<RouteViewerFilterService>.Instance, Normaliser(gateOn, guard));
    }

    [Fact]
    public async Task RunJobs_OutOfClaimBranch_IsEmpty_InClaimReachesProc()
    {
        var svc = RunSvc(true);
        Assert.Empty(await svc.GetBulkRunJobsAsync(5, new BulkRunJobsRequest { RunDate = Day, BranchIds = "2" }));
        await Assert.ThrowsAnyAsync<Exception>(() => svc.GetBulkRunJobsAsync(5, new BulkRunJobsRequest { RunDate = Day, BranchIds = "1" }));
    }

    [Fact]
    public async Task LinehaulRuns_OutOfClaimBranch_IsEmpty_InClaimReachesProc()
    {
        var svc = RunSvc(true);
        Assert.Empty(await svc.GetLinehaulRunListAsync(new LinehaulRunListRequest { RunDate = Day, BranchIds = "2" }));
        await Assert.ThrowsAnyAsync<Exception>(() => svc.GetLinehaulRunListAsync(new LinehaulRunListRequest { RunDate = Day, BranchIds = "1" }));
    }

    [Fact]
    public async Task LinehaulOverview_OutOfClaimBranch_IsEmpty_InClaimReachesProc()
    {
        var svc = RunSvc(true);
        Assert.Empty(await svc.GetLinehaulRegionOverviewAsync(new RegionOverviewRequest { RunDate = Day, BranchIds = "2" }));
        await Assert.ThrowsAnyAsync<Exception>(() => svc.GetLinehaulRegionOverviewAsync(new RegionOverviewRequest { RunDate = Day, BranchIds = "1" }));
    }

    [Fact]
    public async Task LinehaulJobs_OutOfClaimBranch_IsEmpty_InClaimReachesProc()
    {
        var svc = JobSvc(true);
        Assert.Empty(await svc.GetLinehaulJobsAsync(3, "LH", new BulkRunListRequest { RunDate = Day, BranchIds = "2" }));
        await Assert.ThrowsAnyAsync<Exception>(() => svc.GetLinehaulJobsAsync(3, "LH", new BulkRunListRequest { RunDate = Day, BranchIds = "1" }));
    }

    [Fact]
    public async Task Regions_OutOfClaimBranch_IsEmpty_InClaimReachesProc()
    {
        var svc = FilterSvc(true);
        Assert.Empty(await svc.GetRegionListAsync(Day, "2"));
        await Assert.ThrowsAnyAsync<Exception>(() => svc.GetRegionListAsync(Day, "1"));
    }

    // Gate OFF (decision Q1): the same out-of-claim request is ignored, so every endpoint takes today's path
    // (reaches the proc) instead of short-circuiting to [].
    [Fact]
    public async Task GateOff_OutOfClaimBranch_IsIgnored_OnEveryEndpoint()
    {
        var run = RunSvc(false);
        await Assert.ThrowsAnyAsync<Exception>(() => run.GetBulkRunListAsync(new BulkRunListRequest { RunDate = Day, BranchIds = "2" }));
        await Assert.ThrowsAnyAsync<Exception>(() => run.GetBulkRunJobsAsync(5, new BulkRunJobsRequest { RunDate = Day, BranchIds = "2" }));
        await Assert.ThrowsAnyAsync<Exception>(() => run.GetLinehaulRunListAsync(new LinehaulRunListRequest { RunDate = Day, BranchIds = "2" }));
        await Assert.ThrowsAnyAsync<Exception>(() => run.GetLinehaulRegionOverviewAsync(new RegionOverviewRequest { RunDate = Day, BranchIds = "2" }));
        await Assert.ThrowsAnyAsync<Exception>(() => JobSvc(false).GetLinehaulJobsAsync(3, "LH", new BulkRunListRequest { RunDate = Day, BranchIds = "2" }));
        await Assert.ThrowsAnyAsync<Exception>(() => FilterSvc(false).GetRegionListAsync(Day, "2"));
    }

    // Q2: the Home Overview never takes the Branch selection, so an out-of-claim branchIds does NOT empty it
    // (the grouped-row scope guard does the narrowing instead). Reaching the proc proves it was not short-circuited.
    [Fact]
    public async Task HomeOverview_IgnoresBranchIds_EvenOutOfClaim()
    {
        var svc = RunSvc(true);
        await Assert.ThrowsAnyAsync<Exception>(() => svc.GetRunRegionOverviewAsync(new RegionOverviewRequest { RunDate = Day, BranchIds = "2" }));
    }

    // Built without a normaliser (the optional ctor arg) = switch off: the Branch endpoint reports disabled.
    [Fact]
    public async Task BranchList_NoNormaliser_IsDisabled()
    {
        var factory = CockpitTestHarness.Factory(CockpitTestHarness.NewInMemoryOptions());
        var accessor = Substitute.For<IHttpContextAccessor>();
        accessor.HttpContext.Returns(new DefaultHttpContext());
        var svc = new RouteViewerFilterService(factory, Staff(), SydneyOnly(), accessor, NullLogger<RouteViewerFilterService>.Instance);
        var (enabled, rows) = await svc.GetBranchListAsync();
        Assert.False(enabled);
        Assert.Empty(rows);
    }
}
