using System.Data;
using System.Data.Common;
using System.Net;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using RoutedOperations.Core.Application.Services.Job;
using RoutedOperations.Core.Application.Services.Routing;
using RoutedOperations.Core.Application.Services.Run;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;
using RoutedOperations.Infrastructure;
using RoutedOperations.Tests.Controllers;
using RoutedOperations.Tests.Services.Routing;

namespace RoutedOperations.Tests.Services.Run;

/// <summary>
/// The pickup and delivery minutes from dbo.RO_stpBulkJobStopMinutes must reach
/// the job detail and the run estimate on the right half. Every other test runs
/// on a provider where StopMinutesQuery.LoadAsync returns nothing, so a swap
/// between the proc result and either caller would go unseen.
///
/// Runs in CI: EF works on SQLite, and only the proc call is answered with
/// canned rows, so the real Dapper mapping and both real callers are used. The
/// proc body itself is not covered here.
/// </summary>
public sealed class StopMinutesWiringTests : IDisposable
{
    private static readonly DateTime Day = new(2031, 1, 1);

    private readonly ProcConnection _conn = new();
    private readonly DbContextOptions<DespatchContext> _opts;

    public StopMinutesWiringTests()
    {
        _conn.Open();
        _opts = new DbContextOptionsBuilder<DespatchContext>().UseSqlite(_conn).Options;
        using var db = new DynamicDespatchDbContext(_opts);
        db.Database.EnsureCreated();
    }

    public void Dispose() => _conn.Dispose();

    [Fact]
    public async Task Job_detail_shows_each_halfs_own_service_minutes()
    {
        await SeedAsync(Job(1, stopKind: 3));
        _conn.ProcRows.Rows.Add(1, DBNull.Value, DBNull.Value, 4, 9);

        await AssertDetailAsync((4, "service"), (9, "service"));
        Assert.Equal(["1"], _conn.ProcCalls);
    }

    [Fact]
    public async Task Job_detail_labels_a_blank_half_as_default_and_the_other_as_service()
    {
        await SeedAsync(Job(1, stopKind: 3));
        _conn.ProcRows.Rows.Add(1, DBNull.Value, DBNull.Value, 4, DBNull.Value);

        await AssertDetailAsync((4, "service"), (5, "default"));
    }

    [Fact]
    public async Task Job_detail_uses_the_rate_for_both_halves_when_the_proc_returns_one()
    {
        await SeedAsync(Job(1, stopKind: 3));
        _conn.ProcRows.Rows.Add(1, 77, 12, 4, 9);

        await AssertDetailAsync((12, "rate"), (12, "rate"));
    }

    [Fact]
    public async Task Job_detail_multiplies_a_per_piece_service_by_the_jobs_pieces_and_says_so()
    {
        await SeedAsync(Job(1, stopKind: 3));
        _conn.ProcRows.Rows.Add(1, DBNull.Value, DBNull.Value, 4, 20, true, 3);

        await AssertDetailAsync((4, "service"), (60, "service"), pieces: 3);
    }

    [Fact]
    public async Task Job_detail_keeps_a_flat_service_flat_whatever_the_piece_count()
    {
        await SeedAsync(Job(1, stopKind: 3));
        _conn.ProcRows.Rows.Add(1, DBNull.Value, DBNull.Value, 5, 7, false, 9);

        await AssertDetailAsync((5, "service"), (7, "service"));
    }

    private async Task AssertDetailAsync((int, string) pickup, (int, string) delivery, int? pieces = null)
    {
        using var svc = new JobService(Factory(), Branches.BranchTestDoubles.Unrestricted());
        var detail = await svc.GetJobDetailExtrasAsync(1);

        Assert.NotNull(detail);
        Assert.Equal(pickup, (detail.PickupStopMinutes, detail.PickupStopMinutesSource));
        Assert.Equal(delivery, (detail.DeliveryStopMinutes, detail.DeliveryStopMinutesSource));
        Assert.Equal(pieces, detail.DeliveryStopPieces);
    }

    [Fact]
    public async Task Run_estimate_spends_the_pickup_minutes_at_the_pickup_and_the_delivery_minutes_at_the_delivery()
    {
        await SeedAsync(Job(1, stopKind: 3), Job(2, stopKind: 1), Job(3, stopKind: 2));
        _conn.ProcRows.Rows.Add(1, DBNull.Value, DBNull.Value, 4, 9);
        _conn.ProcRows.Rows.Add(2, DBNull.Value, DBNull.Value, 3, 15);
        _conn.ProcRows.Rows.Add(3, DBNull.Value, DBNull.Value, 7, 20);

        var here = new TestHttpMessageHandler();
        here.Respond(_ => true, TenMinutesPerLeg);
        using var svc = new RunEtaService(Factory(),
            new HereMapService(new HttpClient(here), new AppSettings { HereMapsApiKey = "K" }),
            ControllerTestHarness.Accessor());

        Assert.Equal(3, await svc.RecalculateAsync(10));
        Assert.Equal(["1,2,3"], _conn.ProcCalls);   // one call for the whole run

        await using var db = new DynamicDespatchDbContext(_opts);
        var jobs = await db.TblBulkJobs.AsNoTracking().ToDictionaryAsync(j => j.BulkJobId, TestContext.Current.CancellationToken);
        // 08:00 at job 1's pickup, 4 min there, 10 min drive: delivery 08:14, 9 min there.
        Assert.Equal((At(8, 14), At(8, 23)), (jobs[1].EstArrival, jobs[1].EstDeparture));
        // Delivery only: 15, not 3.
        Assert.Equal((At(8, 33), At(8, 48)), (jobs[2].EstArrival, jobs[2].EstDeparture));
        // Pickup only: 7, not 20.
        Assert.Equal((At(8, 58), At(9, 5)), (jobs[3].EstArrival, jobs[3].EstDeparture));
    }

    [Fact]
    public async Task Run_estimate_spends_the_per_piece_minutes_for_every_piece()
    {
        // Appliance: 20 minutes per piece. Three pieces hold the van for an hour.
        await SeedAsync(Job(1, stopKind: 1), Job(2, stopKind: 1));
        _conn.ProcRows.Rows.Add(1, DBNull.Value, DBNull.Value, DBNull.Value, 20, true, 3);
        _conn.ProcRows.Rows.Add(2, DBNull.Value, DBNull.Value, DBNull.Value, 20, true, 1);

        var here = new TestHttpMessageHandler();
        here.Respond(_ => true, TenMinutesPerLeg);
        using var svc = new RunEtaService(Factory(),
            new HereMapService(new HttpClient(here), new AppSettings { HereMapsApiKey = "K" }),
            ControllerTestHarness.Accessor());

        Assert.Equal(2, await svc.RecalculateAsync(10));

        await using var db = new DynamicDespatchDbContext(_opts);
        var jobs = await db.TblBulkJobs.AsNoTracking().ToDictionaryAsync(j => j.BulkJobId, TestContext.Current.CancellationToken);
        Assert.Equal(TimeSpan.FromMinutes(60), jobs[1].EstDeparture - jobs[1].EstArrival);
        Assert.Equal(jobs[1].EstDeparture!.Value.AddMinutes(10), jobs[2].EstArrival);
        Assert.Equal(TimeSpan.FromMinutes(20), jobs[2].EstDeparture - jobs[2].EstArrival);
    }

    private static DateTime? At(int hour, int minute) => Day.AddHours(hour).AddMinutes(minute);

    private static TblBulkJob Job(int id, byte stopKind) => new()
    {
        BulkJobId = id, JobNumber = "J" + id, BookDate = Day, BookTime = Day.AddHours(9), ClientId = 1, StopKind = stopKind,
        PickUpLatitude = $"32.{id}", PickUpLongitude = "-97.0",
        DeliveryLatitude = $"33.{id}", DeliveryLongitude = "-97.5",
    };

    private async Task SeedAsync(params TblBulkJob[] jobs)
    {
        await using var db = new DynamicDespatchDbContext(_opts);
        db.TblBulkRuns.Add(new TblBulkRun { Id = 10, PlannedStartTime = TimeSpan.FromHours(8) });
        db.TblBulkJobs.AddRange(jobs);
        db.TblBulkJobRuns.AddRange(jobs.Select(j => new TblBulkJobRun { RunId = 10, BulkJobId = j.BulkJobId, PickRunOrder = j.BulkJobId }));
        await db.SaveChangesAsync(TestContext.Current.CancellationToken);
    }

    private IDbContextFactory<DynamicDespatchDbContext> Factory()
    {
        var factory = Substitute.For<IDbContextFactory<DynamicDespatchDbContext>>();
        factory.CreateDbContext().Returns(_ => new SqlServerNamedContext(_opts));
        return factory;
    }

    private static HttpResponseMessage TenMinutesPerLeg(HttpRequestMessage request)
    {
        var legs = request.RequestUri!.Query.Split("via=").Length;   // vias + 1
        var sections = string.Join(",", Enumerable.Repeat("{\"summary\":{\"duration\":600,\"length\":100}}", legs));
        return new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent("{\"routes\":[{\"sections\":[" + sections + "]}]}", System.Text.Encoding.UTF8, "application/json"),
        };
    }

    /// <summary>SQLite underneath, but passes LoadAsync's "is this SQL Server" check.</summary>
    private sealed class SqlServerNamedContext(DbContextOptions<DespatchContext> options) : DynamicDespatchDbContext(options)
    {
        private DatabaseFacade? _database;
        public override DatabaseFacade Database => _database ??= new Facade(this);

        private sealed class Facade(DbContext context) : DatabaseFacade(context)
        {
            public override string ProviderName => "Test.SqlServer";
        }
    }

    /// <summary>
    /// In-memory SQLite that answers RO_stpBulkJobStopMinutes with ProcRows. One
    /// pinned connection (unlike CockpitTestHarness) so the proc call can be caught;
    /// safe because these services query one at a time.
    /// </summary>
    private sealed class ProcConnection() : SqliteConnection("Data Source=:memory:;Foreign Keys=False")
    {
        /// <summary>Same column names and order as the proc's final SELECT.</summary>
        public DataTable ProcRows { get; } = new()
        {
            Columns =
            {
                { "BulkJobID", typeof(int) }, { "ExtraChargeID", typeof(int) }, { "WaitTimeIncluded", typeof(int) },
                { "PickupStopMinutes", typeof(int) }, { "DeliveryStopMinutes", typeof(int) },
                { "DeliveryStopPerPiece", typeof(bool) }, { "Quantity", typeof(short) },
            },
        };

        /// <summary>The @BulkJobIDs of each call.</summary>
        public List<string?> ProcCalls { get; } = [];

        protected override DbCommand CreateDbCommand() => new ProcCommand(this) { Connection = this, Transaction = Transaction };
    }

    private sealed class ProcCommand(ProcConnection owner) : SqliteCommand
    {
        private bool _isProc;

        // SqliteCommand refuses StoredProcedure, so keep it here.
        public override CommandType CommandType
        {
            get => _isProc ? CommandType.StoredProcedure : base.CommandType;
            set
            {
                _isProc = value == CommandType.StoredProcedure;
                if (!_isProc)
                {
                    base.CommandType = value;
                }
            }
        }

        protected override DbDataReader ExecuteDbDataReader(CommandBehavior behavior)
        {
            if (!_isProc)
            {
                return base.ExecuteDbDataReader(behavior);
            }

            Assert.Equal("dbo.RO_stpBulkJobStopMinutes", CommandText);
            owner.ProcCalls.Add(Parameters["BulkJobIDs"].Value as string);
            return owner.ProcRows.CreateDataReader();
        }

        protected override Task<DbDataReader> ExecuteDbDataReaderAsync(CommandBehavior behavior, CancellationToken cancellationToken) =>
            _isProc ? Task.FromResult(ExecuteDbDataReader(behavior)) : base.ExecuteDbDataReaderAsync(behavior, cancellationToken);
    }
}
