using System.Data.Common;
using System.Net;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.SqlClient;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Logging.Abstractions;
using RoutedOperations.API.Controllers;
using RoutedOperations.Core.Application.Dtos.RouteViewer;
using RoutedOperations.Core.Application.Services.Np;
using RoutedOperations.Core.Application.Services.RouteViewer;
using RoutedOperations.Core.Application.Services.Routing;
using RoutedOperations.Core.Application.Services.Run;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;
using RoutedOperations.Infrastructure;
using RoutedOperations.Tests.Services.Routing;

namespace RoutedOperations.Tests.Controllers;

/// <summary>
/// A service's delivery minutes can be per piece, so changing the quantity in
/// Route Viewer moves the estimates of the run the job is on, and of the runs
/// its legs are on (WS_stpBulkJob_Update copies the quantity to them).
/// EF runs on SQLite; only the proc call is answered by a fake.
/// </summary>
public sealed class RunViewerJobActionEtaRecalcTests : IDisposable
{
    private static readonly DateTime Day = new(2031, 1, 1);

    private readonly SqliteConnection _conn = new("Data Source=:memory:;Foreign Keys=False");
    private readonly FakeUpdateProc _proc = new();
    private readonly TestHttpMessageHandler _here = new();
    private readonly DbContextOptions<DespatchContext> _opts;

    public RunViewerJobActionEtaRecalcTests()
    {
        _conn.Open();
        _opts = new DbContextOptionsBuilder<DespatchContext>().UseSqlite(_conn).AddInterceptors(_proc).Options;
        using var db = new DynamicDespatchDbContext(_opts);
        db.Database.EnsureCreated();
        _proc.HereCalls = () => _here.Requests.Count;
    }

    public void Dispose() => _conn.Dispose();

    internal static RunEtaService Eta(IDbContextFactory<DynamicDespatchDbContext> factory, TestHttpMessageHandler here) =>
        new(factory, new HereMapService(new HttpClient(here), new AppSettings { HereMapsApiKey = "K" }), ControllerTestHarness.Accessor());

    [Fact]
    public async Task A_quantity_change_recalculates_the_jobs_run_and_its_legs_run_after_the_save()
    {
        await SeedAsync();
        HereAnswers();

        Assert.IsType<OkObjectResult>(await Controller().UpdateTextFields(1, new UpdateJobTextFieldsRequest { Quantity = 3 }));

        Assert.Equal(1, _proc.Calls);
        Assert.Equal(0, _proc.HereCallsWhenSaved);   // the recalc reads the new quantity, so it must come second
        Assert.Equal([1, 2], await JobsWithEstimateAsync());   // job 1 and its leg; job 3's run is not touched
    }

    [Theory]
    [InlineData(null)]
    [InlineData((short)0)]   // the proc ignores 0
    public async Task An_edit_that_leaves_the_quantity_alone_does_not_recalculate(short? quantity)
    {
        await SeedAsync();
        HereAnswers();

        Assert.IsType<OkObjectResult>(await Controller().UpdateTextFields(1, new UpdateJobTextFieldsRequest { Notes = "Ring", Quantity = quantity }));

        Assert.Equal(1, _proc.Calls);
        Assert.Empty(_here.Requests);
    }

    [Fact]
    public async Task A_quantity_the_proc_refused_does_not_recalculate()
    {
        await SeedAsync();
        HereAnswers();
        _proc.AbortMessage = "Job is complete";

        await Record.ExceptionAsync(() => Controller().UpdateTextFields(1, new UpdateJobTextFieldsRequest { Quantity = 3 }));

        Assert.Equal(1, _proc.Calls);
        Assert.Empty(_here.Requests);
    }

    [Fact]
    public async Task A_HERE_failure_does_not_fail_the_quantity_change()
    {
        await SeedAsync();
        _here.Respond(_ => true, _ => throw new HttpRequestException("HERE down"));

        Assert.IsType<OkObjectResult>(await Controller().UpdateTextFields(1, new UpdateJobTextFieldsRequest { Quantity = 3 }));
        Assert.Empty(await JobsWithEstimateAsync());
    }

    private RunViewerJobActionController Controller()
    {
        var factory = Substitute.For<IDbContextFactory<DynamicDespatchDbContext>>();
        factory.CreateDbContext().Returns(_ => new DynamicDespatchDbContext(_opts));
        var actions = new RouteViewerJobActionService(factory, Substitute.For<INpScopeResolver>(), Substitute.For<INpScopeGuard>(),
            ControllerTestHarness.Accessor(), NullLogger<RouteViewerJobActionService>.Instance);
        var controller = new RunViewerJobActionController(actions, Eta(factory, _here));
        ControllerTestHarness.AttachHttpContext(controller);
        return controller;
    }

    /// <summary>Job 1 on run 10, its delivery leg 2 on run 20, unrelated job 3 on run 30.</summary>
    private async Task SeedAsync()
    {
        await using var db = new DynamicDespatchDbContext(_opts);
        for (var id = 1; id <= 3; id++)
        {
            db.TblBulkRuns.Add(new TblBulkRun { Id = id * 10, PlannedStartTime = TimeSpan.FromHours(8) });
            db.TblBulkJobs.Add(new TblBulkJob
            {
                BulkJobId = id, ParentId = id == 2 ? 1 : null, JobNumber = id == 2 ? "J1DEL" : "J" + id,
                BookDate = Day, BookTime = Day.AddHours(9), ClientId = 1, StopKind = 1,
                PickUpLatitude = $"32.{id}", PickUpLongitude = "-97.0", DeliveryLatitude = $"33.{id}", DeliveryLongitude = "-97.5",
            });
            db.TblBulkJobRuns.Add(new TblBulkJobRun { RunId = id * 10, BulkJobId = id, PickRunOrder = 1 });
        }

        await db.SaveChangesAsync(TestContext.Current.CancellationToken);
    }

    private async Task<List<int>> JobsWithEstimateAsync()
    {
        await using var db = new DynamicDespatchDbContext(_opts);
        return await db.TblBulkJobs.AsNoTracking().Where(j => j.EstArrival != null).Select(j => j.BulkJobId).OrderBy(i => i)
            .ToListAsync(TestContext.Current.CancellationToken);
    }

    private void HereAnswers() => _here.Respond(_ => true, r =>
    {
        var legs = r.RequestUri!.Query.Split("via=").Length;   // vias + 1
        var sections = string.Join(",", Enumerable.Repeat("{\"summary\":{\"duration\":600,\"length\":100}}", legs));
        return new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent("{\"routes\":[{\"sections\":[" + sections + "]}]}", System.Text.Encoding.UTF8, "application/json"),
        };
    });

    /// <summary>
    /// Answers EXEC WS_stpBulkJob_Update. The service passes SqlParameters, which
    /// a SQLite command refuses, so the command is swapped for a SqlCommand that
    /// never runs.
    /// </summary>
    private sealed class FakeUpdateProc : DbCommandInterceptor
    {
        public int Calls { get; private set; }
        public int HereCallsWhenSaved { get; private set; } = -1;
        public Func<int> HereCalls { get; set; } = () => 0;
        public string? AbortMessage { get; set; }

        public override InterceptionResult<DbCommand> CommandCreating(CommandCorrelatedEventData eventData, InterceptionResult<DbCommand> result) =>
            eventData.CommandSource == CommandSource.ExecuteSqlRaw ? InterceptionResult<DbCommand>.SuppressWithResult(new SqlCommand()) : result;

        public override ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (command is not SqlCommand)
            {
                return ValueTask.FromResult(result);
            }

            Assert.Contains("WS_stpBulkJob_Update", command.CommandText);
            Calls++;
            HereCallsWhenSaved = HereCalls();
            command.Parameters["@Message"].Value = AbortMessage;
            return ValueTask.FromResult(InterceptionResult<int>.SuppressWithResult(1));
        }
    }
}
