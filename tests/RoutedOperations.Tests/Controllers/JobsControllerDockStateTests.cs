// Part 5 (job status pin): POST /api/jobs/{id}/dock and
// POST /api/jobs/{id}/customer-confirmed. These two columns drive the pin
// colour every dispatcher plans the next day from, so the tests pin down:
// - unmark / clear must null the WHO as well as the WHEN, or the audit says
//   someone docked a job that is not on the dock;
// - the confirmed date is a date (no time part), because the client compares
//   it to the viewed date to choose green vs dark green;
// - a branch-limited caller cannot flip another branch's job.

using System.Security.Claims;
using Microsoft.AspNetCore.Mvc;
using RoutedOperations.API.Controllers;
using RoutedOperations.Core.Application.Dtos.Job;
using RoutedOperations.Core.Application.Services.Branches;
using RoutedOperations.Core.Application.Services.Job;
using RoutedOperations.Core.Application.Services.Run;
using RoutedOperations.Core.Domain.Despatch;
using RoutedOperations.Infrastructure;

namespace RoutedOperations.Tests.Controllers;

public class JobsControllerDockStateTests
{
    private static (JobsController controller, Core.Domain.DynamicDespatchDbContext seed) NewCtl(
        IBranchScopeGuard? guard = null)
    {
        var opts = ControllerTestHarness.NewOptions();
        var seed = ControllerTestHarness.Context(opts);
        var factory = ControllerTestHarness.Factory(opts);
        var jobSvc = new JobService(factory, guard ?? Branches.BranchTestDoubles.Unrestricted());
        var voidSvc = new VoidJobService(factory);
        var cs = Substitute.For<IConnectionStringManager>();
        cs.GetConnectionStringAsync(Arg.Any<string>()).Returns(Task.FromResult<string?>(null));
        var hdSync = new HdJobSyncService(cs, ControllerTestHarness.Accessor());
        var controller = new JobsController(jobSvc, voidSvc, hdSync,
            new RunEtaService(factory, new Core.Application.Services.Routing.HereMapService(new HttpClient(), new AppSettings()), ControllerTestHarness.Accessor()));
        ControllerTestHarness.AttachHttpContext(controller, method: "POST");
        controller.ControllerContext.HttpContext.User = new ClaimsPrincipal(new ClaimsIdentity(
        [
            new Claim("FirstName", "Dana"),
            new Claim("Surname", "Dispatcher"),
        ], "test"));
        return (controller, seed);
    }

    private static async Task SeedJob(Core.Domain.DynamicDespatchDbContext seed, int id,
        DateTime? dockedAt = null, DateTime? confirmed = null)
    {
        seed.TblBulkJobs.Add(new TblBulkJob
        {
            BulkJobId = id, JobNumber = "J" + id, BookDate = DateTime.Today,
            BookTime = DateTime.Today, ClientId = 1,
            DockedManualAt = dockedAt, DockedManualBy = dockedAt.HasValue ? "Someone" : null,
            CustomerConfirmedDate = confirmed,
            CustomerConfirmedAt = confirmed.HasValue ? DateTime.Today : null,
            CustomerConfirmedBy = confirmed.HasValue ? "Someone" : null,
        });
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);
    }

    private static object? ResponseOf(IActionResult result)
    {
        var ok = Assert.IsType<OkObjectResult>(result);
        return ok.Value!.GetType().GetProperty("response")!.GetValue(ok.Value);
    }

    private static async Task<TblBulkJob> Stored(Core.Domain.DynamicDespatchDbContext seed, int id)
    {
        seed.ChangeTracker.Clear();
        return (await seed.TblBulkJobs.FindAsync([id], TestContext.Current.CancellationToken))!;
    }

    [Fact]
    public async Task MarkOnDock_StampsTimeAndStaffName()
    {
        var (ctl, seed) = NewCtl();
        await SeedJob(seed, 1);

        var result = await ctl.SetDocked(1, new SetDockedRequest { Docked = true });

        Assert.Equal("Success", ResponseOf(result));
        var job = await Stored(seed, 1);
        Assert.NotNull(job.DockedManualAt);
        Assert.Equal("Dana Dispatcher", job.DockedManualBy);
    }

    [Fact]
    public async Task MarkNotOnDock_ClearsTimeAndWho()
    {
        var (ctl, seed) = NewCtl();
        await SeedJob(seed, 1, dockedAt: DateTime.Today);

        var result = await ctl.SetDocked(1, new SetDockedRequest { Docked = false });

        Assert.Equal("Success", ResponseOf(result));
        var job = await Stored(seed, 1);
        Assert.Null(job.DockedManualAt);
        Assert.Null(job.DockedManualBy);
    }

    [Fact]
    public async Task SetConfirmed_StoresTheDateOnlyAndWho()
    {
        var (ctl, seed) = NewCtl();
        await SeedJob(seed, 1);

        var result = await ctl.SetCustomerConfirmed(1, new SetCustomerConfirmedRequest { Date = "2026-12-22" });

        Assert.Equal("Success", ResponseOf(result));
        var job = await Stored(seed, 1);
        Assert.Equal(new DateTime(2026, 12, 22), job.CustomerConfirmedDate);
        Assert.Equal(TimeSpan.Zero, job.CustomerConfirmedDate!.Value.TimeOfDay);
        Assert.NotNull(job.CustomerConfirmedAt);
        Assert.Equal("Dana Dispatcher", job.CustomerConfirmedBy);
    }

    [Fact]
    public async Task ClearConfirmed_NullsDateAtAndBy()
    {
        var (ctl, seed) = NewCtl();
        await SeedJob(seed, 1, confirmed: new DateTime(2026, 12, 22));

        var result = await ctl.SetCustomerConfirmed(1, new SetCustomerConfirmedRequest { Date = null });

        Assert.Equal("Success", ResponseOf(result));
        var job = await Stored(seed, 1);
        Assert.Null(job.CustomerConfirmedDate);
        Assert.Null(job.CustomerConfirmedAt);
        Assert.Null(job.CustomerConfirmedBy);
    }

    [Theory]
    [InlineData("22/12/2026")]
    [InlineData("2026-12-22T10:00:00")]
    [InlineData("not a date")]
    public async Task SetConfirmed_BadDate_IsRejectedAndNotStored(string bad)
    {
        var (ctl, seed) = NewCtl();
        await SeedJob(seed, 1, confirmed: new DateTime(2026, 12, 20));

        var result = await ctl.SetCustomerConfirmed(1, new SetCustomerConfirmedRequest { Date = bad });

        Assert.IsType<BadRequestObjectResult>(result);
        Assert.Equal(new DateTime(2026, 12, 20), (await Stored(seed, 1)).CustomerConfirmedDate);
    }

    [Fact]
    public async Task MissingJob_ReturnsNotFound()
    {
        // M19 nit: missing job is 404, like GET /api/jobs/{id}/detail.
        var (ctl, _) = NewCtl();

        Assert.IsType<NotFoundObjectResult>(await ctl.SetDocked(99, new SetDockedRequest { Docked = true }));
        Assert.IsType<NotFoundObjectResult>(await ctl.SetCustomerConfirmed(99,
            new SetCustomerConfirmedRequest { Date = "2026-12-22" }));
    }

    [Fact]
    public async Task BranchLimitedCaller_CannotChangeAnotherBranchesJob()
    {
        var guard = Substitute.For<IBranchScopeGuard>();
        guard.IsRestricted.Returns(true);
        guard.VisibleBulkJobIdsAsync(Arg.Any<IReadOnlyCollection<int>>())
            .Returns(Task.FromResult<IReadOnlySet<int>>(new HashSet<int>()));
        var (ctl, seed) = NewCtl(guard);
        await SeedJob(seed, 1);

        // Another branch's job reads as not found (Branches B2).
        Assert.IsType<NotFoundObjectResult>(await ctl.SetDocked(1, new SetDockedRequest { Docked = true }));
        Assert.IsType<NotFoundObjectResult>(await ctl.SetCustomerConfirmed(1,
            new SetCustomerConfirmedRequest { Date = "2026-12-22" }));
        var job = await Stored(seed, 1);
        Assert.Null(job.DockedManualAt);
        Assert.Null(job.CustomerConfirmedDate);
    }
}
