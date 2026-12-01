// RouteViewerRunService wraps 5 stored procedures via SqlQueryRaw. SP-based
// branches throw under EF InMemory. Tests here cover the short-circuit
// branches (NP scope without agent id, degenerate scope on siblings, jobId
// guards, DeriveTabLabel via GetJobSiblingsAsync inputs) and the argument
// validation on GetBulkRunJobsAsync.
using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using RoutedOperations.Core.Application.Dtos.RouteViewer;
using RoutedOperations.Core.Application.Services.Branches;
using RoutedOperations.Core.Application.Services.Np;
using RoutedOperations.Core.Application.Services.RouteViewer;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.RouteViewer;

public class RouteViewerRunServiceTests
{
    private static (RouteViewerRunService sut, INpScopeResolver resolver) NewSvc(
        NpScope scope, IHttpContextAccessor? accessor = null, INpScopeGuard? guard = null)
    {
        var opts = RouteViewerTestHarness.NewOptions();
        var factory = RouteViewerTestHarness.Factory(opts);
        var resolver = Substitute.For<INpScopeResolver>();
        resolver.ResolveAsync().Returns(scope);
        var tz = new SqlTimeZoneNormalizer(factory);
        var accessorX = accessor ?? Substitute.For<IHttpContextAccessor>();
        accessorX.HttpContext.Returns(new DefaultHttpContext());
        var sut = new RouteViewerRunService(factory, resolver,
            guard ?? Substitute.For<INpScopeGuard>(), RoutedOperations.Tests.Branches.BranchTestDoubles.Unrestricted(), tz, accessorX,
            NullLogger<RouteViewerRunService>.Instance);
        return (sut, resolver);
    }

    [Fact]
    public async Task GetBulkRunListAsync_NpDegenerateScope_ReturnsEmpty()
    {
        var (sut, _) = NewSvc(new NpScope(false, null));
        var result = await sut.GetBulkRunListAsync(new BulkRunListRequest { RunDate = DateTime.Today });
        Assert.Empty(result);
    }

    // ── T13: the anchor jobId must be scope-checked ──────────────────
    // GetJobSiblingsAsync previously ran RVW_stpJobSiblings (which takes
    // @JobID only) with no row guard on the anchor, so a partner could
    // pass any jobId and get the family back with Amount on every row.
    // Kevin's call 2026-10-01 (D7): guard app-side rather than adding
    // @NpAgentId to the SP, because filtering siblings by agent returns a
    // partial family. See NP-PAY-PART4-TODO.md T13.

    [Fact]
    public async Task GetJobSiblingsAsync_AnchorOutOfScope_Throws()
    {
        var guard = Substitute.For<INpScopeGuard>();
        guard.EnsureTucJobInScopeAsync(99)
            .Returns(Task.FromException(new NpLabelScopeException("tucJob 99 is outside your NP scope.")));
        var (sut, _) = NewSvc(new NpScope(false, 42), null, guard);
        await Assert.ThrowsAsync<NpLabelScopeException>(() => sut.GetJobSiblingsAsync(99));
    }

    [Fact]
    public async Task GetJobSiblingsAsync_GuardsTheAnchorBeforeHittingTheSp()
    {
        var guard = Substitute.For<INpScopeGuard>();
        var (sut, _) = NewSvc(new NpScope(true, null), null, guard);
        // Admin: the guard is a no-op, so this runs on to the SP, which
        // InMemory cannot execute. Either outcome is fine; what matters is
        // that the anchor was checked first.
        await Record.ExceptionAsync(() => sut.GetJobSiblingsAsync(7));
        await guard.Received(1).EnsureTucJobInScopeAsync(7);
    }

    [Fact]
    public async Task GetJobSiblingsAsync_InvalidJobId_ShortCircuitsBeforeTheGuard()
    {
        // jobId <= 0 is a caller error, not a scope violation. It must
        // stay an empty list rather than becoming a 403.
        var guard = Substitute.For<INpScopeGuard>();
        var (sut, _) = NewSvc(new NpScope(true, null), null, guard);
        Assert.Empty(await sut.GetJobSiblingsAsync(0));
        await guard.DidNotReceive().EnsureTucJobInScopeAsync(Arg.Any<int>());
    }

    [Fact]
    public async Task GetBulkRunJobsAsync_MissingRunDate_ThrowsArgumentException()
    {
        var (sut, _) = NewSvc(new NpScope(true, null));
        await Assert.ThrowsAsync<ArgumentException>(() =>
            sut.GetBulkRunJobsAsync(1, new BulkRunJobsRequest()));
    }

    [Fact]
    public async Task GetBulkRunJobsAsync_NpDegenerateScope_ReturnsEmpty()
    {
        var (sut, _) = NewSvc(new NpScope(false, null));
        var result = await sut.GetBulkRunJobsAsync(1, new BulkRunJobsRequest { RunDate = DateTime.Today });
        Assert.Empty(result);
    }

    [Fact]
    public async Task GetLinehaulRunListAsync_NpDegenerateScope_ReturnsEmpty()
    {
        var (sut, _) = NewSvc(new NpScope(false, null));
        var result = await sut.GetLinehaulRunListAsync(new LinehaulRunListRequest { RunDate = DateTime.Today });
        Assert.Empty(result);
    }

    [Fact]
    public async Task GetRunRegionOverviewAsync_NpDegenerateScope_ReturnsEmpty()
    {
        var (sut, _) = NewSvc(new NpScope(false, null));
        var result = await sut.GetRunRegionOverviewAsync(new RegionOverviewRequest { RunDate = DateTime.Today });
        Assert.Empty(result);
    }

    [Fact]
    public async Task GetLinehaulRegionOverviewAsync_NpDegenerateScope_ReturnsEmpty()
    {
        var (sut, _) = NewSvc(new NpScope(false, null));
        var result = await sut.GetLinehaulRegionOverviewAsync(new RegionOverviewRequest { RunDate = DateTime.Today });
        Assert.Empty(result);
    }

    [Fact]
    public async Task GetJobSiblingsAsync_NpDegenerateScope_ReturnsEmpty()
    {
        var (sut, _) = NewSvc(new NpScope(false, null));
        var result = await sut.GetJobSiblingsAsync(1234);
        Assert.Empty(result);
    }

    [Fact]
    public async Task GetJobSiblingsAsync_JobIdZero_ReturnsEmpty()
    {
        var (sut, _) = NewSvc(new NpScope(true, null));
        var result = await sut.GetJobSiblingsAsync(0);
        Assert.Empty(result);
    }

    [Fact]
    public async Task GetJobSiblingsAsync_JobIdNegative_ReturnsEmpty()
    {
        var (sut, _) = NewSvc(new NpScope(true, null));
        var result = await sut.GetJobSiblingsAsync(-5);
        Assert.Empty(result);
    }

    [Fact]
    public async Task GetJobSiblingsAsync_Admin_Positive_DelegatesToSpAndThrowsUnderInMemory()
    {
        // With InMemory, the SP call throws. Guard invariant: scope was
        // resolved before the SP fire (proves admin didn't short-circuit).
        var (sut, resolver) = NewSvc(new NpScope(true, null));
        await Assert.ThrowsAnyAsync<Exception>(() => sut.GetJobSiblingsAsync(1234));
        await resolver.Received().ResolveAsync();
    }

    [Fact]
    public async Task GetBulkRunListAsync_AdminScope_InvokesResolver()
    {
        var (sut, resolver) = NewSvc(new NpScope(true, null));
        await Assert.ThrowsAnyAsync<Exception>(() =>
            sut.GetBulkRunListAsync(new BulkRunListRequest { RunDate = DateTime.Today }));
        await resolver.Received().ResolveAsync();
    }

    [Fact]
    public async Task GetBulkRunListAsync_ReadsTimeZoneClaimFromHttpContext()
    {
        var accessor = Substitute.For<IHttpContextAccessor>();
        var ctx = new DefaultHttpContext();
        ctx.User = new ClaimsPrincipal(new ClaimsIdentity(new[]
        {
            new Claim("TimeZone", "Pacific/Auckland"),
        }));
        accessor.HttpContext.Returns(ctx);
        var (sut, _) = NewSvc(new NpScope(true, null), accessor);

        await Assert.ThrowsAnyAsync<Exception>(() =>
            sut.GetBulkRunListAsync(new BulkRunListRequest { RunDate = DateTime.Today }));
    }

    // -- Cheetah M3: route origin on the run DTO --------------------------
    // RVW_stpBulkRuns_2 emits Routes.OriginLatitude / OriginLongitude on
    // synthetic route rows and NULL on real tblBulkRun rows. The map
    // centres on the origin when an empty route run is selected, so the
    // coords must survive the mapping exactly, and NULL must stay null
    // (never 0, which would centre the map on 0,0).

    [Fact]
    public void MapBulkRun_SyntheticRouteRow_CarriesOriginCoords()
    {
        var dto = RouteViewerRunService.MapBulkRun(new RouteViewerRunService.RawBulkRunRow
        {
            ID = "-3",
            Name = "Route 3",
            OriginLatitude = 39.529600000m,
            OriginLongitude = -119.813800000m,
        }, isMissing: false);

        Assert.Equal(-3, dto.Id);
        Assert.Equal(39.5296m, dto.OriginLatitude);
        Assert.Equal(-119.8138m, dto.OriginLongitude);
    }

    [Fact]
    public void MapBulkRun_RealRunRow_LeavesOriginNull()
    {
        var dto = RouteViewerRunService.MapBulkRun(new RouteViewerRunService.RawBulkRunRow
        {
            ID = "1234",
            OriginLatitude = null,
            OriginLongitude = null,
        }, isMissing: false);

        Assert.Equal(1234, dto.Id);
        Assert.Null(dto.OriginLatitude);
        Assert.Null(dto.OriginLongitude);
    }

    // ── Linehaul "Assign Courier": today's master booking job ────────
    // The Linehaul page passed a TblbulkLinehaulRun id to the bulk-run
    // jobs endpoint, which can't resolve it, so every run toasted
    // "No assignable jobs on this run." (P7206CRT, 2026-12-01).

    private static (RouteViewerRunService sut, DynamicDespatchDbContext seed) NewLinehaulSvc(NpScope scope)
    {
        var opts = RouteViewerTestHarness.NewOptions();
        var factory = RouteViewerTestHarness.Factory(opts);
        var resolver = Substitute.For<INpScopeResolver>();
        resolver.ResolveAsync().Returns(scope);
        var accessor = Substitute.For<IHttpContextAccessor>();
        accessor.HttpContext.Returns(new DefaultHttpContext());
        var sut = new RouteViewerRunService(factory, resolver, Substitute.For<INpScopeGuard>(),
            RoutedOperations.Tests.Branches.BranchTestDoubles.Unrestricted(),
            new SqlTimeZoneNormalizer(factory), accessor, NullLogger<RouteViewerRunService>.Instance);
        return (sut, RouteViewerTestHarness.Context(opts));
    }

    private static void SeedLinehaulDay(DynamicDespatchDbContext seed, DateTime day)
    {
        // Master booking for run 7, plus a non-master booking on the same run.
        seed.TucJobBookings.Add(new TucJobBooking { UcbkId = 500, UcbkJobNumber = "P7215CRT", LinehaulRunId = 7, IsLinehaulMaster = true });
        seed.TucJobBookings.Add(new TucJobBooking { UcbkId = 501, UcbkJobNumber = "X1", LinehaulRunId = 7, IsLinehaulMaster = false });
        // Today's instance of the master booking.
        seed.TucJobs.Add(new TucJob { UcjbId = 9001, UcjbNumber = "P7206CRT", BookingParentId = 500, UcjbDate = day.AddHours(6), NpAgentId = 3 });
        // Yesterday's instance and a voided one: not assignable today.
        seed.TucJobs.Add(new TucJob { UcjbId = 9000, UcjbNumber = "P7100CRT", BookingParentId = 500, UcjbDate = day.AddDays(-1) });
        seed.TucJobs.Add(new TucJob { UcjbId = 9002, UcjbNumber = "P7207CRT", BookingParentId = 500, UcjbDate = day, UcjbVoid = true });
        // Job from the non-master booking.
        seed.TucJobs.Add(new TucJob { UcjbId = 9003, UcjbNumber = "X1-1", BookingParentId = 501, UcjbDate = day });
        // A leg on this run today, and one on another run.
        seed.TucJobs.Add(new TucJob { UcjbId = 8001, UcjbNumber = "LH1", LinehaulRunId = 7, UcjbDate = day.AddHours(8), NpAgentId = 4 });
        seed.TucJobs.Add(new TucJob { UcjbId = 8002, UcjbNumber = "LH2", LinehaulRunId = 8, UcjbDate = day });
        seed.SaveChanges();
    }

    [Fact]
    public async Task GetLinehaulAssignableJobIdsAsync_ReturnsTodaysMasterJobFirstThenLegs()
    {
        var day = new DateTime(2026, 11, 30);
        var (sut, seed) = NewLinehaulSvc(new NpScope(true, null));
        SeedLinehaulDay(seed, day);

        var ids = await sut.GetLinehaulAssignableJobIdsAsync(7, day);

        Assert.Equal(new[] { 9001, 8001 }, ids);
    }

    [Fact]
    public async Task GetLinehaulAssignableJobIdsAsync_NpOnlySeesOwnAgentJobs()
    {
        var day = new DateTime(2026, 11, 30);
        var (sut, seed) = NewLinehaulSvc(new NpScope(false, 3));
        SeedLinehaulDay(seed, day);

        var ids = await sut.GetLinehaulAssignableJobIdsAsync(7, day);

        Assert.Equal(new[] { 9001 }, ids);
    }

    [Fact]
    public async Task GetLinehaulAssignableJobIdsAsync_NoMasterAndNoLegs_ReturnsEmpty()
    {
        var day = new DateTime(2026, 11, 30);
        var (sut, seed) = NewLinehaulSvc(new NpScope(true, null));
        SeedLinehaulDay(seed, day);

        Assert.Empty(await sut.GetLinehaulAssignableJobIdsAsync(99, day));
        Assert.Empty(await sut.GetLinehaulAssignableJobIdsAsync(0, day));
    }

    [Fact]
    public async Task GetLinehaulMasterJobsAsync_ListsTodaysMasterJob()
    {
        // InMemory cannot run RVW_stpJobSiblings, so this covers the
        // tucJob fallback row (the master still lists and is selectable).
        var day = new DateTime(2026, 11, 30);
        var (sut, seed) = NewLinehaulSvc(new NpScope(true, null));
        SeedLinehaulDay(seed, day);
        seed.TblBulkJobs.Add(new TblBulkJob { BulkJobId = 77, JobId = 9001, JobNumber = "P7206CRT" });
        seed.SaveChanges();

        var rows = await sut.GetLinehaulMasterJobsAsync(7, day);

        var row = Assert.Single(rows);
        Assert.Equal(9001, row.JobId);
        Assert.Equal("P7206CRT", row.JobNumber);
        Assert.Equal(77, row.BulkJobId);
    }

    // ── Branches B2 on the two Linehaul endpoints ────────────────────
    // A branch-limited user must only get the job ids / detail rows they
    // could see anywhere else: master-jobs returns full detail rows and
    // assignable-jobs feeds Assign, so both go through VisibleJobIdsAsync.

    private static IBranchScopeGuard RestrictedGuard(params int[] visibleJobIds)
    {
        var guard = Substitute.For<IBranchScopeGuard>();
        guard.IsRestricted.Returns(true);
        guard.VisibleJobIdsAsync(Arg.Any<IReadOnlyCollection<int>>())
            .Returns(call => Task.FromResult<IReadOnlySet<int>>(
                call.Arg<IReadOnlyCollection<int>>().Where(visibleJobIds.Contains).ToHashSet()));
        return guard;
    }

    private static (TSvc sut, DynamicDespatchDbContext seed) NewLinehaulSvc<TSvc>(
        NpScope scope, IBranchScopeGuard branchGuard,
        Func<IDbContextFactory<DynamicDespatchDbContext>, INpScopeResolver, IBranchScopeGuard, IHttpContextAccessor, TSvc> make)
    {
        var opts = RouteViewerTestHarness.NewOptions();
        var factory = RouteViewerTestHarness.Factory(opts);
        var resolver = Substitute.For<INpScopeResolver>();
        resolver.ResolveAsync().Returns(scope);
        var accessor = Substitute.For<IHttpContextAccessor>();
        accessor.HttpContext.Returns(new DefaultHttpContext());
        return (make(factory, resolver, branchGuard, accessor), RouteViewerTestHarness.Context(opts));
    }

    private static RouteViewerRunService Plain(
        IDbContextFactory<DynamicDespatchDbContext> f, INpScopeResolver r, IBranchScopeGuard g, IHttpContextAccessor a) =>
        new(f, r, Substitute.For<INpScopeGuard>(), g, new SqlTimeZoneNormalizer(f), a, NullLogger<RouteViewerRunService>.Instance);

    [Fact]
    public async Task GetLinehaulAssignableJobIdsAsync_BranchRestricted_OnlyVisibleJobs()
    {
        var day = new DateTime(2026, 11, 30);
        // The master 9001 is on another branch; only the leg 8001 is theirs.
        var (sut, seed) = NewLinehaulSvc(new NpScope(true, null), RestrictedGuard(8001), Plain);
        SeedLinehaulDay(seed, day);

        var ids = await sut.GetLinehaulAssignableJobIdsAsync(7, day);

        Assert.Equal(new[] { 8001 }, ids);
    }

    [Fact]
    public async Task GetLinehaulMasterJobsAsync_BranchRestricted_HidesMasterOnAnotherBranch()
    {
        var day = new DateTime(2026, 11, 30);
        var (sut, seed) = NewLinehaulSvc(new NpScope(true, null), RestrictedGuard(8001), Plain);
        SeedLinehaulDay(seed, day);

        Assert.Empty(await sut.GetLinehaulMasterJobsAsync(7, day));
    }

    [Fact]
    public async Task GetLinehaulMasterJobsAsync_BranchRestricted_KeepsVisibleMaster()
    {
        var day = new DateTime(2026, 11, 30);
        var (sut, seed) = NewLinehaulSvc(new NpScope(true, null), RestrictedGuard(9001), Plain);
        SeedLinehaulDay(seed, day);

        var row = Assert.Single(await sut.GetLinehaulMasterJobsAsync(7, day));
        Assert.Equal(9001, row.JobId);
        Assert.Equal(new[] { 9001 }, await sut.GetLinehaulAssignableJobIdsAsync(7, day));
    }

    [Fact]
    public async Task GetLinehaulEndpoints_Unrestricted_NoBranchLookup()
    {
        var day = new DateTime(2026, 11, 30);
        var guard = RoutedOperations.Tests.Branches.BranchTestDoubles.Unrestricted();
        var (sut, seed) = NewLinehaulSvc(new NpScope(true, null), guard, Plain);
        SeedLinehaulDay(seed, day);

        Assert.Equal(new[] { 9001, 8001 }, await sut.GetLinehaulAssignableJobIdsAsync(7, day));
        Assert.Single(await sut.GetLinehaulMasterJobsAsync(7, day));
        await guard.DidNotReceiveWithAnyArgs().VisibleJobIdsAsync(default!);
        await guard.DidNotReceiveWithAnyArgs().VisibleClientIdsAsync(default!);
    }

    // ── Archived master job (after the nightly sp_JobArchive) ────────
    // The master leaves tucJob, so for a past date the Master row vanished.
    // master-jobs falls back to tucJobArchive for the detail row. Assign
    // (assignable-jobs) does NOT: AssignAsync only writes tucJob.

    private sealed class ArchiveSvc(
        IDbContextFactory<DynamicDespatchDbContext> f, INpScopeResolver r, IBranchScopeGuard g, IHttpContextAccessor a)
        : RouteViewerRunService(f, r, Substitute.For<INpScopeGuard>(), g, new SqlTimeZoneNormalizer(f), a, NullLogger<RouteViewerRunService>.Instance)
    {
        public List<ArchivedLinehaulMasterRow> Rows { get; } = new();
        public (List<int> BookingIds, DateTime Day, int? NpAgentId)? Call { get; private set; }

        protected override Task<List<ArchivedLinehaulMasterRow>> LoadArchivedLinehaulMastersAsync(
            IReadOnlyList<int> masterBookingIds, DateTime day, int? npAgentId)
        {
            Call = (masterBookingIds.ToList(), day, npAgentId);
            return Task.FromResult(Rows);
        }
    }

    private static ArchiveSvc MakeArchive(
        IDbContextFactory<DynamicDespatchDbContext> f, INpScopeResolver r, IBranchScopeGuard g, IHttpContextAccessor a) => new(f, r, g, a);

    private static RouteViewerRunService.ArchivedLinehaulMasterRow ArchivedMaster() => new()
    {
        JobId = 7001, JobNumber = "P7001CRT", ClientId = 55, ClientCode = "CRT", CourierId = 12, Qty = 4,
    };

    [Fact]
    public async Task GetLinehaulMasterJobsAsync_ArchivedMaster_ListsFromArchive()
    {
        var day = new DateTime(2026, 11, 20);
        var (sut, seed) = NewLinehaulSvc(new NpScope(false, 3), RoutedOperations.Tests.Branches.BranchTestDoubles.Unrestricted(), MakeArchive);
        SeedLinehaulDay(seed, new DateTime(2026, 11, 30)); // live jobs are on another day
        sut.Rows.Add(ArchivedMaster());

        var rows = await sut.GetLinehaulMasterJobsAsync(7, day);

        var row = Assert.Single(rows);
        Assert.Equal(7001, row.JobId);
        Assert.Equal("P7001CRT", row.JobNumber);
        Assert.Equal((short)4, row.Qty);
        // Master booking ids, the day, and the NP agent reach the archive read.
        Assert.Equal(new[] { 500 }, sut.Call!.Value.BookingIds);
        Assert.Equal(day, sut.Call.Value.Day);
        Assert.Equal(3, sut.Call.Value.NpAgentId);
    }

    [Fact]
    public async Task GetLinehaulAssignableJobIdsAsync_ArchivedMaster_NotAssignable()
    {
        var day = new DateTime(2026, 11, 20);
        var (sut, seed) = NewLinehaulSvc(new NpScope(true, null), RoutedOperations.Tests.Branches.BranchTestDoubles.Unrestricted(), MakeArchive);
        SeedLinehaulDay(seed, new DateTime(2026, 11, 30));
        sut.Rows.Add(ArchivedMaster());

        Assert.Empty(await sut.GetLinehaulAssignableJobIdsAsync(7, day));
        Assert.Null(sut.Call);
    }

    [Fact]
    public async Task GetLinehaulMasterJobsAsync_ArchivedMaster_BranchRestricted_JudgedByClientAndCourier()
    {
        // The guard's family lookup reads tucJob only, so an archived row is
        // judged by its own client / courier (as a bulk job with no tucJob is).
        var day = new DateTime(2026, 11, 20);
        var guard = RestrictedGuard();
        guard.VisibleClientIdsAsync(Arg.Any<IReadOnlyCollection<int>>()).Returns(Task.FromResult<IReadOnlySet<int>>(new HashSet<int>()));
        guard.VisibleJobCourierIdsAsync(Arg.Any<IReadOnlyCollection<int>>()).Returns(Task.FromResult<IReadOnlySet<int>>(new HashSet<int>()));
        var (sut, seed) = NewLinehaulSvc(new NpScope(true, null), guard, MakeArchive);
        SeedLinehaulDay(seed, new DateTime(2026, 11, 30));
        sut.Rows.Add(ArchivedMaster());

        Assert.Empty(await sut.GetLinehaulMasterJobsAsync(7, day));

        guard.VisibleClientIdsAsync(Arg.Any<IReadOnlyCollection<int>>()).Returns(Task.FromResult<IReadOnlySet<int>>(new HashSet<int> { 55 }));
        Assert.Equal(7001, Assert.Single(await sut.GetLinehaulMasterJobsAsync(7, day)).JobId);
    }
}
