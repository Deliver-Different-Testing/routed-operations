using System.Data;
using System.Data.Common;
using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.Data.Sqlite;
using RoutedOperations.Core.Application.Dtos.Run;
using RoutedOperations.Core.Application.Services.Branches;
using RoutedOperations.Core.Application.Services.Run;
using RoutedOperations.Infrastructure;

namespace RoutedOperations.Tests.Services.Run;

/// <summary>
/// RunCommitService wraps the high-risk UTL_stpJob_InsertFromRunBuilder proc.
/// The OpenConnectionAsync seam hands back a recording fake connection, so
/// these tests assert which proc calls would be made with which parameters
/// (and which would NOT be made) without any SQL Server.
/// </summary>
public class RunCommitServiceDispatchTests
{
    private const string Proc = "UTL_stpJob_InsertFromRunBuilder";

    private sealed class FakeConnection : DbConnection
    {
        public List<FakeCommand> Calls { get; } = [];
        public Func<FakeCommand, Exception?> OnExecute { get; set; } = _ => null;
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
        private readonly SqliteCommand _holder = new();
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
        protected override DbParameter CreateDbParameter() => new SqliteParameter();
        protected override DbDataReader ExecuteDbDataReader(CommandBehavior behavior) => throw new NotSupportedException();

        public override int ExecuteNonQuery()
        {
            conn.Calls.Add(this);
            var failure = conn.OnExecute(this);
            if (failure is not null)
            {
                throw failure;
            }

            return 1;
        }

        public object? Param(string name) => ((SqliteParameter)_holder.Parameters[name]).Value;
        public int BulkJobId => (int)Param("BulkJobID")!;
    }

    private sealed class TestableCommitService(
        IConnectionStringManager mgr, IHttpContextAccessor accessor, IBranchScopeGuard? guard, FakeConnection conn)
        : RunCommitService(mgr, accessor, guard)
    {
        public int Opened { get; private set; }
        protected override Task<DbConnection> OpenConnectionAsync(string connectionString)
        {
            Opened++;
            return Task.FromResult<DbConnection>(conn);
        }
    }

    private static (TestableCommitService Svc, FakeConnection Conn, IConnectionStringManager Mgr) New(IBranchScopeGuard? guard = null)
    {
        var mgr = Substitute.For<IConnectionStringManager>();
        mgr.GetConnectionStringAsync(Arg.Any<string>()).Returns("Server=fake;Database=fake");
        var accessor = Substitute.For<IHttpContextAccessor>();
        accessor.HttpContext.Returns(new DefaultHttpContext
        {
            User = new ClaimsPrincipal(new ClaimsIdentity([new Claim("CurrentTenantID", "5")]))
        });
        var conn = new FakeConnection();
        return (new TestableCommitService(mgr, accessor, guard, conn), conn, mgr);
    }

    private static IBranchScopeGuard Restricted(int[]? actionableJobs = null, int[]? usableCouriers = null)
    {
        var guard = Substitute.For<IBranchScopeGuard>();
        guard.IsRestricted.Returns(true);
        IReadOnlySet<int> jobs = new HashSet<int>(actionableJobs ?? []);
        IReadOnlySet<int> couriers = new HashSet<int>(usableCouriers ?? []);
        guard.ActionableBulkJobIdsAsync(Arg.Any<IReadOnlyCollection<int>>()).Returns(Task.FromResult(jobs));
        guard.VisibleCourierIdsAsync(Arg.Any<IReadOnlyCollection<int>>()).Returns(Task.FromResult(couriers));
        return guard;
    }

    private static InsertOrUpdateRunRequest Run(string name, int? courierId, string? percent, int? status, params int[] jobIds) => new()
    {
        Name = name,
        Courier = courierId.HasValue ? new CourierRefDto { CourierId = courierId } : null,
        CourierPercent = percent,
        Status = status,
        Jobs = [.. jobIds.Select(id => new RunJobDto { BulkJobId = id })]
    };

    // ---- DispatchAsync ----

    [Fact]
    public async Task DispatchAsync_CallsTheProcPerJob_WithRunFieldsAndPerRunOrder()
    {
        var (svc, conn, _) = New();

        var results = await svc.DispatchAsync([
            Run("Run A", 10, "12.5%", 1, 101, 102),
            Run("Run B", null, null, 0, 201)
        ]);

        Assert.All(results, r => Assert.Equal("Success", r.Result));
        Assert.Equal(3, conn.Calls.Count);
        Assert.All(conn.Calls, c => Assert.Equal(CommandType.StoredProcedure, c.CommandType));
        Assert.All(conn.Calls, c => Assert.Equal(Proc, c.CommandText));

        Assert.Equal([101, 102, 201], conn.Calls.Select(c => c.BulkJobId).ToArray());
        Assert.Equal([1, 2, 1], conn.Calls.Select(c => (int)c.Param("RunOrder")!).ToArray());   // order restarts per run
        Assert.Equal("Run A", conn.Calls[0].Param("RunName"));
        Assert.Equal(10, conn.Calls[0].Param("CourierID"));
        Assert.Equal(0.125f, Convert.ToSingle(conn.Calls[0].Param("CourierPercentage")), 3);
        Assert.Equal(1, conn.Calls[0].Param("RunStatus"));
        Assert.Equal(DBNull.Value, conn.Calls[2].Param("CourierID"));
        Assert.Equal(0f, Convert.ToSingle(conn.Calls[2].Param("CourierPercentage")));
        Assert.Equal(1, svc.Opened);
    }

    [Fact]
    public async Task DispatchAsync_PercentWithTrailingSpaceAndSign_IsParsedAsFraction()
    {
        var (svc, conn, _) = New();

        await svc.DispatchAsync([Run("R", 1, "40 %", 1, 1)]);

        Assert.Equal(0.4f, Convert.ToSingle(conn.Calls.Single().Param("CourierPercentage")), 3);
    }

    [Fact]
    public async Task DispatchAsync_UnparseablePercent_ThrowsBeforeAnyProcCall()
    {
        var (svc, conn, _) = New();

        await Assert.ThrowsAsync<FormatException>(() => svc.DispatchAsync([Run("R", 1, "abc%", 1, 1)]));

        Assert.Empty(conn.Calls);
    }

    [Fact]
    public async Task DispatchAsync_OneJobFailing_IsReportedAndTheRestStillDispatch()
    {
        var (svc, conn, _) = New();
        conn.OnExecute = c => c.BulkJobId == 2
            ? new InvalidOperationException("outer", new Exception("proc blew up on job 2"))
            : null;

        var results = await svc.DispatchAsync([Run("R", 1, null, 1, 1, 2, 3)]);

        Assert.Equal(["Success", "Failed", "Success"], results.Select(r => r.Result).ToArray());
        Assert.Equal("proc blew up on job 2", results[1].Message);   // inner message wins
        Assert.Null(results[0].Message);
        Assert.Equal(3, conn.Calls.Count);
    }

    [Fact]
    public async Task DispatchAsync_FailureWithoutInnerException_UsesTheExceptionMessage()
    {
        var (svc, conn, _) = New();
        conn.OnExecute = _ => new InvalidOperationException("deadlock victim");

        var results = await svc.DispatchAsync([Run("R", 1, null, 1, 1)]);

        Assert.Equal("deadlock victim", Assert.Single(results).Message);
    }

    [Fact]
    public async Task DispatchAsync_Restricted_NothingActionable_ReturnsNotFoundWithoutTouchingTheTenantDb()
    {
        var (svc, conn, mgr) = New(Restricted(actionableJobs: [], usableCouriers: [10]));

        var results = await svc.DispatchAsync([Run("R", 10, null, 1, 1, 2), Run("R2", 10, null, 1, 3)]);

        Assert.Equal(3, results.Count);
        Assert.All(results, r =>
        {
            Assert.Equal("Failed", r.Result);
            Assert.Equal("Job not found", r.Message);
        });
        Assert.Empty(conn.Calls);
        Assert.Equal(0, svc.Opened);
        await mgr.DidNotReceive().GetConnectionStringAsync(Arg.Any<string>());
    }

    [Fact]
    public async Task DispatchAsync_Restricted_ActionableJobsButCourierNotTheirs_ReportsCourierNotFoundWithoutConnecting()
    {
        var (svc, conn, _) = New(Restricted(actionableJobs: [1, 2], usableCouriers: []));

        var results = await svc.DispatchAsync([Run("R", 99, null, 1, 1, 2, 3)]);

        // job 3 is not actionable (Job not found); 1 and 2 fail on the courier.
        Assert.Equal(["Courier not found", "Courier not found", "Job not found"], results.Select(r => r.Message).ToArray());
        Assert.Empty(conn.Calls);
        Assert.Equal(0, svc.Opened);
    }

    [Fact]
    public async Task DispatchAsync_Restricted_SkipsForeignJobsAndDoesNotConsumeTheirRunOrder()
    {
        var (svc, conn, _) = New(Restricted(actionableJobs: [1, 3], usableCouriers: [10]));

        var results = await svc.DispatchAsync([Run("R", 10, null, 1, 1, 2, 3)]);

        Assert.Equal(["Success", "Job not found", "Success"], results.Select(r => r.Message ?? r.Result).ToArray());
        Assert.Equal([1, 3], conn.Calls.Select(c => c.BulkJobId).ToArray());
        Assert.Equal([1, 2], conn.Calls.Select(c => (int)c.Param("RunOrder")!).ToArray());
    }

    [Fact]
    public async Task DispatchAsync_Restricted_MixedRuns_OnlyTheRunWithUsableCourierDispatches()
    {
        var (svc, conn, _) = New(Restricted(actionableJobs: [1, 2], usableCouriers: [10]));

        var results = await svc.DispatchAsync([Run("Theirs", 10, null, 1, 1), Run("Foreign courier", 99, null, 1, 2)]);

        Assert.Equal(["Success", "Courier not found"], results.Select(r => r.Message ?? r.Result).ToArray());
        Assert.Equal(1, Assert.Single(conn.Calls).BulkJobId);
    }

    [Fact]
    public async Task DispatchAsync_Restricted_RunWithNoCourier_IsAllowed()
    {
        var (svc, conn, _) = New(Restricted(actionableJobs: [1], usableCouriers: []));

        var results = await svc.DispatchAsync([Run("No courier yet", null, null, 0, 1)]);

        Assert.Equal("Success", Assert.Single(results).Result);
        Assert.Single(conn.Calls);
    }

    [Fact]
    public async Task DispatchAsync_Unrestricted_NeverAsksTheGuardForAnything()
    {
        var guard = Substitute.For<IBranchScopeGuard>();
        guard.IsRestricted.Returns(false);
        var (svc, conn, _) = New(guard);

        await svc.DispatchAsync([Run("R", 1, null, 1, 1)]);

        Assert.Single(conn.Calls);
        await guard.DidNotReceive().ActionableBulkJobIdsAsync(Arg.Any<IReadOnlyCollection<int>>());
        await guard.DidNotReceive().VisibleCourierIdsAsync(Arg.Any<IReadOnlyCollection<int>>());
    }

    [Fact]
    public async Task DispatchAsync_EmptyRuns_ConnectsButMakesNoProcCalls()
    {
        var (svc, conn, _) = New();

        var results = await svc.DispatchAsync([]);

        Assert.Empty(results);
        Assert.Empty(conn.Calls);
    }

    [Fact]
    public async Task DispatchAsync_FallsBackToTheLegacyConnectionKey()
    {
        var (svc, conn, mgr) = New();
        mgr.GetConnectionStringAsync(Arg.Any<string>()).Returns(
            (string?)null, "Server=legacy;Database=fake");

        await svc.DispatchAsync([Run("R", 1, null, 1, 1)]);

        Assert.Single(conn.Calls);
        await mgr.Received(2).GetConnectionStringAsync(Arg.Any<string>());
    }

    // ---- DispatchJobsAsync ----

    [Fact]
    public async Task DispatchJobsAsync_CallsTheProcPerJob_WithDefaultRunNameAndSequentialOrder()
    {
        var (svc, conn, _) = New();

        var results = await svc.DispatchJobsAsync(new DispatchJobsRequest
        {
            JobIds = [7, 8, 9],
            CourierId = 3,
            Status = 1,
            CourierPercent = "25%"
        });

        Assert.All(results, r => Assert.Equal("Success", r.Result));
        Assert.Equal([7, 8, 9], conn.Calls.Select(c => c.BulkJobId).ToArray());
        Assert.Equal([1, 2, 3], conn.Calls.Select(c => (int)c.Param("RunOrder")!).ToArray());
        Assert.All(conn.Calls, c =>
        {
            Assert.Equal(Proc, c.CommandText);
            Assert.Equal(CommandType.StoredProcedure, c.CommandType);
            Assert.Equal("Selected Jobs", c.Param("RunName"));
            Assert.Equal(3, c.Param("CourierID"));
            Assert.Equal(1, c.Param("RunStatus"));
            Assert.Equal(0.25f, Convert.ToSingle(c.Param("CourierPercentage")), 3);
        });
    }

    [Fact]
    public async Task DispatchJobsAsync_UsesSuppliedRunNameAndZeroPercentWhenNoneGiven()
    {
        var (svc, conn, _) = New();

        await svc.DispatchJobsAsync(new DispatchJobsRequest { JobIds = [1], RunName = "Evening sweep" });

        var call = conn.Calls.Single();
        Assert.Equal("Evening sweep", call.Param("RunName"));
        Assert.Equal(0f, Convert.ToSingle(call.Param("CourierPercentage")));
        Assert.Equal(DBNull.Value, call.Param("CourierID"));
        Assert.Equal(DBNull.Value, call.Param("RunStatus"));
    }

    [Fact]
    public async Task DispatchJobsAsync_UnparseablePercent_ThrowsBeforeConnecting()
    {
        var (svc, conn, _) = New();

        await Assert.ThrowsAsync<FormatException>(() =>
            svc.DispatchJobsAsync(new DispatchJobsRequest { JobIds = [1], CourierPercent = "x" }));

        Assert.Empty(conn.Calls);
        Assert.Equal(0, svc.Opened);
    }

    [Fact]
    public async Task DispatchJobsAsync_OneJobFailing_IsReportedAndTheRestStillDispatch()
    {
        var (svc, conn, _) = New();
        conn.OnExecute = c => c.BulkJobId == 8 ? new Exception("outer", new Exception("bad job 8")) : null;

        var results = await svc.DispatchJobsAsync(new DispatchJobsRequest { JobIds = [7, 8, 9] });

        Assert.Equal(["Success", "Failed", "Success"], results.Select(r => r.Result).ToArray());
        Assert.Equal("bad job 8", results[1].Message);
        Assert.Equal(3, conn.Calls.Count);
    }

    [Fact]
    public async Task DispatchJobsAsync_FailureWithoutInnerException_UsesTheExceptionMessage()
    {
        var (svc, conn, _) = New();
        conn.OnExecute = _ => new Exception("timeout");

        var results = await svc.DispatchJobsAsync(new DispatchJobsRequest { JobIds = [1] });

        Assert.Equal("timeout", Assert.Single(results).Message);
    }

    [Fact]
    public async Task DispatchJobsAsync_EmptyJobList_ConnectsButMakesNoProcCalls()
    {
        var (svc, conn, _) = New();

        var results = await svc.DispatchJobsAsync(new DispatchJobsRequest());

        Assert.Empty(results);
        Assert.Empty(conn.Calls);
    }

    [Fact]
    public async Task DispatchJobsAsync_Restricted_NothingActionable_ReturnsNotFoundWithoutTouchingTheTenantDb()
    {
        var (svc, conn, mgr) = New(Restricted(actionableJobs: [], usableCouriers: [3]));

        var results = await svc.DispatchJobsAsync(new DispatchJobsRequest { JobIds = [1, 2], CourierId = 3 });

        Assert.Equal(["Job not found", "Job not found"], results.Select(r => r.Message).ToArray());
        Assert.Empty(conn.Calls);
        await mgr.DidNotReceive().GetConnectionStringAsync(Arg.Any<string>());
    }

    [Fact]
    public async Task DispatchJobsAsync_Restricted_CourierNotTheirs_ReturnsCourierNotFoundForEveryJob()
    {
        var (svc, conn, mgr) = New(Restricted(actionableJobs: [1, 2], usableCouriers: []));

        var results = await svc.DispatchJobsAsync(new DispatchJobsRequest { JobIds = [1, 2], CourierId = 99 });

        Assert.Equal(["Courier not found", "Courier not found"], results.Select(r => r.Message).ToArray());
        Assert.Empty(conn.Calls);
        await mgr.DidNotReceive().GetConnectionStringAsync(Arg.Any<string>());
    }

    [Fact]
    public async Task DispatchJobsAsync_Restricted_SkipsForeignJobsAndDoesNotConsumeTheirRunOrder()
    {
        var (svc, conn, _) = New(Restricted(actionableJobs: [1, 3], usableCouriers: [10]));

        var results = await svc.DispatchJobsAsync(new DispatchJobsRequest { JobIds = [1, 2, 3], CourierId = 10 });

        Assert.Equal(["Success", "Job not found", "Success"], results.Select(r => r.Message ?? r.Result).ToArray());
        Assert.Equal([1, 3], conn.Calls.Select(c => c.BulkJobId).ToArray());
        Assert.Equal([1, 2], conn.Calls.Select(c => (int)c.Param("RunOrder")!).ToArray());
    }

    [Fact]
    public async Task DispatchJobsAsync_Restricted_NoCourierSupplied_IsAllowed()
    {
        var (svc, conn, _) = New(Restricted(actionableJobs: [1]));

        var results = await svc.DispatchJobsAsync(new DispatchJobsRequest { JobIds = [1] });

        Assert.Equal("Success", Assert.Single(results).Result);
        Assert.Single(conn.Calls);
    }
}
