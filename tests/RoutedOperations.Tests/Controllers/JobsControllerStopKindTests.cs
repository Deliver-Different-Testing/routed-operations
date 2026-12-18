// Part 4 (pickups): PATCH /api/jobs/{id}/stop-kind. The right-click
// "Treat as pickup / delivery / both / auto" is the dispatcher's override
// when the coordinate rule gets a stop wrong (e.g. an EFW return the import
// did not flag). Auto must CLEAR the column, not write 1, or the job stays
// pinned as a delivery after its coordinates are fixed.

using Microsoft.AspNetCore.Mvc;
using RoutedOperations.API.Controllers;
using RoutedOperations.Core.Application.Dtos.Job;
using RoutedOperations.Core.Application.Services.Job;
using RoutedOperations.Core.Application.Services.Run;
using RoutedOperations.Core.Domain.Despatch;
using RoutedOperations.Infrastructure;

namespace RoutedOperations.Tests.Controllers;

public class JobsControllerStopKindTests
{
    private static (JobsController controller, Core.Domain.DynamicDespatchDbContext seed) NewCtl()
    {
        var opts = ControllerTestHarness.NewOptions();
        var seed = ControllerTestHarness.Context(opts);
        var factory = ControllerTestHarness.Factory(opts);
        var jobSvc = new JobService(factory, Branches.BranchTestDoubles.Unrestricted());
        var voidSvc = new VoidJobService(factory);
        var cs = Substitute.For<IConnectionStringManager>();
        cs.GetConnectionStringAsync(Arg.Any<string>()).Returns(Task.FromResult<string?>(null));
        var hdSync = new HdJobSyncService(cs, ControllerTestHarness.Accessor());
        var controller = new JobsController(jobSvc, voidSvc, hdSync,
            new RunEtaService(factory, new Core.Application.Services.Routing.HereMapService(new HttpClient(), new AppSettings()), ControllerTestHarness.Accessor()));
        ControllerTestHarness.AttachHttpContext(controller);
        return (controller, seed);
    }

    private static async Task SeedJob(Core.Domain.DynamicDespatchDbContext seed, int id, byte? stopKind = null)
    {
        seed.TblBulkJobs.Add(new TblBulkJob
        {
            BulkJobId = id, JobNumber = "J" + id, BookDate = DateTime.Today,
            BookTime = DateTime.Today, ClientId = 1, StopKind = stopKind
        });
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);
    }

    private static object? ResponseOf(IActionResult result)
    {
        var ok = Assert.IsType<OkObjectResult>(result);
        return ok.Value!.GetType().GetProperty("response")!.GetValue(ok.Value);
    }

    private static async Task<byte?> StoredStopKind(Core.Domain.DynamicDespatchDbContext seed, int id)
    {
        seed.ChangeTracker.Clear();
        var job = await seed.TblBulkJobs.FindAsync([id], TestContext.Current.CancellationToken);
        return job!.StopKind;
    }

    [Theory]
    [InlineData((byte)1)]
    [InlineData((byte)2)]
    [InlineData((byte)3)]
    public async Task UpdateStopKind_ValidKind_IsStored(byte kind)
    {
        var (ctl, seed) = NewCtl();
        await SeedJob(seed, 1);

        var result = await ctl.UpdateStopKind(1, new UpdateStopKindRequest { StopKind = kind });

        Assert.Equal("Success", ResponseOf(result));
        Assert.Equal(kind, await StoredStopKind(seed, 1));
    }

    [Fact]
    public async Task UpdateStopKind_Auto_ClearsTheColumn()
    {
        var (ctl, seed) = NewCtl();
        await SeedJob(seed, 1, stopKind: 2);

        var result = await ctl.UpdateStopKind(1, new UpdateStopKindRequest { StopKind = null });

        Assert.Equal("Success", ResponseOf(result));
        Assert.Null(await StoredStopKind(seed, 1));
    }

    [Theory]
    [InlineData((byte)0)]
    [InlineData((byte)4)]
    public async Task UpdateStopKind_OutOfRange_IsRejectedAndNotStored(byte kind)
    {
        var (ctl, seed) = NewCtl();
        await SeedJob(seed, 1, stopKind: 2);

        var result = await ctl.UpdateStopKind(1, new UpdateStopKindRequest { StopKind = kind });

        Assert.IsType<BadRequestObjectResult>(result);
        Assert.Equal((byte)2, await StoredStopKind(seed, 1));
    }

    [Fact]
    public async Task UpdateStopKind_UnknownJob_ReturnsNotFound()
    {
        // M19 nit: missing job is 404, like GET /api/jobs/{id}/detail.
        var (ctl, _) = NewCtl();

        var result = await ctl.UpdateStopKind(999, new UpdateStopKindRequest { StopKind = 2 });

        Assert.IsType<NotFoundObjectResult>(result);
    }
}
