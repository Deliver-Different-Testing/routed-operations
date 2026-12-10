using System.Data;
using System.Data.Common;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using RoutedOperations.Core.Application.Dtos.RouteViewer;
using RoutedOperations.Core.Application.Services.Branches;
using RoutedOperations.Core.Application.Services.Np;
using RoutedOperations.Core.Application.Services.RouteViewer;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.RouteViewer;

/// <summary>
/// CreateEventAsync calls RVW_stpCreateBulkEvent on the raw connection with an
/// OUTPUT parameter, which InMemory cannot run. The GetCommandConnection seam
/// hands back a recording fake, so these tests cover what the service owns:
/// admin gate, bulk-row resolution, branch-scope gating (nothing is sent to the
/// proc when refused), parameter mapping and the output-id handling.
/// </summary>
[Collection(SqlTimeZoneNormalizerStatic.CollectionName)]
public class RouteViewerEventServiceCreateTests
{
    private sealed class FakeConnection : DbConnection
    {
        public List<FakeCommand> Commands { get; } = [];
        public object? OutputValue { get; set; } = 501;
        public override string ConnectionString { get; set; } = "";
        public override string Database => "fake";
        public override string DataSource => "fake";
        public override string ServerVersion => "1";
        public override ConnectionState State => ConnectionState.Open;
        public override void ChangeDatabase(string databaseName) { }
        public override void Close() { }
        public override void Open() { }
        protected override DbTransaction BeginDbTransaction(IsolationLevel isolationLevel) => throw new NotSupportedException();
        protected override DbCommand CreateDbCommand() => new FakeCommand(this);
    }

    private sealed class FakeCommand(FakeConnection conn) : DbCommand
    {
        private readonly SqlCommand _holder = new();
        public override string CommandText { get; set; } = "";
        public override int CommandTimeout { get; set; }
        public override CommandType CommandType { get; set; }
        public override bool DesignTimeVisible { get; set; }
        public override UpdateRowSource UpdatedRowSource { get; set; }
        protected override DbConnection? DbConnection { get; set; } = conn;
        protected override DbParameterCollection DbParameterCollection => _holder.Parameters;
        protected override DbTransaction? DbTransaction { get; set; }
        public override void Cancel() { }
        public override void Prepare() { }
        public override object? ExecuteScalar() => null;
        protected override DbParameter CreateDbParameter() => new SqlParameter();
        protected override DbDataReader ExecuteDbDataReader(CommandBehavior behavior) => throw new NotSupportedException();

        public override int ExecuteNonQuery()
        {
            conn.Commands.Add(this);
            var output = _holder.Parameters["@BulkEventID"];
            output.Value = conn.OutputValue;
            return 1;
        }

        public object? Param(string name) => _holder.Parameters[name].Value;
        public ParameterDirection Direction(string name) => _holder.Parameters[name].Direction;
    }

    private sealed class TestableService(
        IDbContextFactory<DynamicDespatchDbContext> factory, INpScopeResolver resolver, IBranchScopeGuard guard,
        FakeConnection conn, Microsoft.AspNetCore.Http.IHttpContextAccessor http)
        : RouteViewerEventService(factory, resolver, guard, new SqlTimeZoneNormalizer(factory), http,
            NullLogger<RouteViewerEventService>.Instance)
    {
        protected override DbConnection GetCommandConnection() => conn;
    }

    private static (TestableService Svc, FakeConnection Conn, DynamicDespatchDbContext Seed) New(
        IBranchScopeGuard guard, bool admin = true, string? tenantTimeZone = null)
    {
        var opts = RouteViewerTestHarness.NewOptions();
        var seed = RouteViewerTestHarness.Context(opts);
        var resolver = Substitute.For<INpScopeResolver>();
        resolver.ResolveAsync().Returns(admin ? new NpScope(true, null) : new NpScope(false, 42));
        var conn = new FakeConnection();
        var http = Substitute.For<Microsoft.AspNetCore.Http.IHttpContextAccessor>();
        var ctx = new Microsoft.AspNetCore.Http.DefaultHttpContext();
        if (tenantTimeZone is not null)
        {
            ctx.User = new System.Security.Claims.ClaimsPrincipal(new System.Security.Claims.ClaimsIdentity(
                [new System.Security.Claims.Claim("TimeZone", tenantTimeZone)], "test"));
        }
        http.HttpContext.Returns(ctx);
        return (new TestableService(RouteViewerTestHarness.Factory(opts), resolver, guard, conn, http), conn, seed);
    }

    private static IBranchScopeGuard Restricted(int[]? jobs = null, int[]? couriers = null, int[]? clients = null)
    {
        var guard = Substitute.For<IBranchScopeGuard>();
        guard.IsRestricted.Returns(true);
        guard.VisibleBulkJobIdsAsync(Arg.Any<IReadOnlyCollection<int>>())
            .Returns(c => Task.FromResult<IReadOnlySet<int>>(c.Arg<IReadOnlyCollection<int>>().Where(i => (jobs ?? []).Contains(i)).ToHashSet()));
        guard.VisibleCourierIdsAsync(Arg.Any<IReadOnlyCollection<int>>())
            .Returns(c => Task.FromResult<IReadOnlySet<int>>(c.Arg<IReadOnlyCollection<int>>().Where(i => (couriers ?? []).Contains(i)).ToHashSet()));
        guard.VisibleClientIdsAsync(Arg.Any<IReadOnlyCollection<int>>())
            .Returns(c => Task.FromResult<IReadOnlySet<int>>(c.Arg<IReadOnlyCollection<int>>().Where(i => (clients ?? []).Contains(i)).ToHashSet()));
        return guard;
    }

    private static readonly DateTime EventTime = new(2026, 11, 20, 14, 35, 12);

    // The normaliser probes SERVERPROPERTY('HostPlatform') once per process,
    // which InMemory cannot run. Pin it to a Windows SQL host (as on RDS).
    private static void PinWindowsSqlHost() =>
        typeof(SqlTimeZoneNormalizer)
            .GetField("_isLinuxSqlHost", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Static)!
            .SetValue(null, (bool?)false);

    // #1169: Kenneth (US) saw Created 21 h ahead because the proc stamped
    // GETDATE() on the NZ-clock SQL host. The tenant zone now travels to the proc.
    [Fact]
    public async Task Create_SendsTheTenantTimeZoneSoCreatedIsTenantWallClock()
    {
        PinWindowsSqlHost();
        var (svc, conn, _) = New(BranchTestDoubles(), tenantTimeZone: "America/Los_Angeles");

        await svc.CreateEventAsync(new CreateEventRequest { EventDate = EventTime });

        // Windows SQL host -> the IANA claim is mapped to the Windows id AT TIME ZONE needs.
        Assert.Equal("Pacific Standard Time", Assert.Single(conn.Commands).Param("@TenantTimeZone"));
    }

    [Fact]
    public async Task Create_NoTimeZoneClaim_SendsNullSoTheProcKeepsGetDate()
    {
        var (svc, conn, _) = New(BranchTestDoubles());

        await svc.CreateEventAsync(new CreateEventRequest { EventDate = EventTime });

        Assert.Equal(DBNull.Value, Assert.Single(conn.Commands).Param("@TenantTimeZone"));
    }

    [Fact]
    public async Task Create_Admin_CallsTheProcWithEveryFieldMappedAndReturnsTheOutputId()
    {
        var (svc, conn, _) = New(BranchTestDoubles());
        conn.OutputValue = 777;

        var id = await svc.CreateEventAsync(new CreateEventRequest
        {
            BulkJobId = 6313, CourierId = 12, Notes = "left at depot", Name = "Sam",
            Internal = true, ClientCreated = true, ClientFollowup = true, EventDate = EventTime
        });

        Assert.Equal(777, id);
        var cmd = Assert.Single(conn.Commands);
        Assert.Equal("[RVW_stpCreateBulkEvent]", cmd.CommandText);
        Assert.Equal(CommandType.StoredProcedure, cmd.CommandType);
        Assert.Equal(6313, cmd.Param("@BulkJobID"));
        Assert.Equal(12, cmd.Param("@CourierID"));
        Assert.Equal("left at depot", cmd.Param("@Notes"));
        Assert.Equal("Sam", cmd.Param("@Name"));
        Assert.Equal(true, cmd.Param("@Internal"));
        Assert.Equal(true, cmd.Param("@ClientCreated"));
        Assert.Equal(true, cmd.Param("@ClientFollowup"));
        Assert.Equal(EventTime.Date, cmd.Param("@EventDate"));
        Assert.Equal(ParameterDirection.Output, cmd.Direction("@BulkEventID"));
    }

    [Fact]
    public async Task Create_NoCourierNoNotesNoName_SendsDbNullForIdsAndEmptyStringsForText()
    {
        var (svc, conn, _) = New(BranchTestDoubles());

        await svc.CreateEventAsync(new CreateEventRequest { EventDate = EventTime });

        var cmd = Assert.Single(conn.Commands);
        Assert.Equal(DBNull.Value, cmd.Param("@BulkJobID"));
        Assert.Equal(DBNull.Value, cmd.Param("@CourierID"));
        Assert.Equal(string.Empty, cmd.Param("@Notes"));
        Assert.Equal(string.Empty, cmd.Param("@Name"));
        Assert.Equal(false, cmd.Param("@Internal"));
    }

    [Fact]
    public async Task Create_NoOutputValueFromTheProc_ReturnsZero()
    {
        var (svc, conn, _) = New(BranchTestDoubles());
        conn.OutputValue = DBNull.Value;

        Assert.Equal(0, await svc.CreateEventAsync(new CreateEventRequest { BulkJobId = 5, EventDate = EventTime }));
        Assert.Single(conn.Commands);
    }

    [Fact]
    public async Task Create_Np_ReturnsZeroAndNeverTouchesTheConnection()
    {
        var (svc, conn, _) = New(BranchTestDoubles(), admin: false);

        Assert.Equal(0, await svc.CreateEventAsync(new CreateEventRequest { BulkJobId = 5, EventDate = EventTime }));
        Assert.Empty(conn.Commands);
    }

    [Fact]
    public async Task Create_SyntheticRouteRow_ResolvesTheBulkJobIdFromTheTucJobIdBeforeCallingTheProc()
    {
        var (svc, conn, seed) = New(BranchTestDoubles());
        seed.TblBulkJobs.Add(new TblBulkJob { BulkJobId = 6313, JobId = 20857 });
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        await svc.CreateEventAsync(new CreateEventRequest { BulkJobId = 0, JobId = 20857, EventDate = EventTime });

        Assert.Equal(6313, Assert.Single(conn.Commands).Param("@BulkJobID"));
    }

    [Fact]
    public async Task Create_JobWithNoBulkRow_ThrowsAndNeverCallsTheProc()
    {
        var (svc, conn, _) = New(BranchTestDoubles());

        await Assert.ThrowsAsync<EventTargetNotFoundException>(() =>
            svc.CreateEventAsync(new CreateEventRequest { BulkJobId = 0, JobId = 999, EventDate = EventTime }));
        Assert.Empty(conn.Commands);
    }

    [Fact]
    public async Task Create_Restricted_NothingAttached_IsRefused()
    {
        var (svc, conn, _) = New(Restricted());

        Assert.Equal(0, await svc.CreateEventAsync(new CreateEventRequest { EventDate = EventTime }));
        Assert.Empty(conn.Commands);
    }

    [Fact]
    public async Task Create_Restricted_JobOutsideTheirBranches_IsRefused()
    {
        var (svc, conn, _) = New(Restricted(jobs: [1]));

        Assert.Equal(0, await svc.CreateEventAsync(new CreateEventRequest { BulkJobId = 2, EventDate = EventTime }));
        Assert.Empty(conn.Commands);
    }

    [Fact]
    public async Task Create_Restricted_CourierOutsideTheirBranches_IsRefusedEvenWhenTheJobIsTheirs()
    {
        var (svc, conn, _) = New(Restricted(jobs: [2], couriers: [10]));

        Assert.Equal(0, await svc.CreateEventAsync(new CreateEventRequest { BulkJobId = 2, CourierId = 11, EventDate = EventTime }));
        Assert.Empty(conn.Commands);
    }

    [Fact]
    public async Task Create_Restricted_ClientOutsideTheirBranches_IsRefused()
    {
        var (svc, conn, _) = New(Restricted(jobs: [2], clients: [30]));

        Assert.Equal(0, await svc.CreateEventAsync(new CreateEventRequest { BulkJobId = 2, ClientId = 31, EventDate = EventTime }));
        Assert.Empty(conn.Commands);
    }

    [Fact]
    public async Task Create_Restricted_EverythingTheirs_CallsTheProc()
    {
        var (svc, conn, _) = New(Restricted(jobs: [2], couriers: [10], clients: [30]));

        var id = await svc.CreateEventAsync(new CreateEventRequest
        {
            BulkJobId = 2, CourierId = 10, ClientId = 30, EventDate = EventTime
        });

        Assert.Equal(501, id);
        Assert.Single(conn.Commands);
    }

    [Fact]
    public async Task Create_Restricted_CourierOnlyEvent_IsAllowedWhenTheCourierIsTheirs()
    {
        var (svc, conn, _) = New(Restricted(couriers: [10]));

        Assert.Equal(501, await svc.CreateEventAsync(new CreateEventRequest { CourierId = 10, EventDate = EventTime }));
        Assert.Equal(DBNull.Value, Assert.Single(conn.Commands).Param("@BulkJobID"));
    }

    [Fact]
    public async Task Create_Restricted_TucJobOnlyRequest_IsJudgedByTheResolvedBulkId()
    {
        var (svc, conn, seed) = New(Restricted(jobs: [6313]));
        seed.TblBulkJobs.Add(new TblBulkJob { BulkJobId = 6313, JobId = 20857 });
        seed.TblBulkJobs.Add(new TblBulkJob { BulkJobId = 7000, JobId = 20900 });
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        Assert.Equal(501, await svc.CreateEventAsync(new CreateEventRequest { JobId = 20857, EventDate = EventTime }));
        Assert.Equal(0, await svc.CreateEventAsync(new CreateEventRequest { JobId = 20900, EventDate = EventTime }));
        Assert.Equal(6313, Assert.Single(conn.Commands).Param("@BulkJobID"));
    }

    // Unrestricted guard double shared with the other RouteViewer tests.
    private static IBranchScopeGuard BranchTestDoubles() => Branches.BranchTestDoubles.Unrestricted();
}
