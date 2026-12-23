// Review item 5 (M19): a stop-kind change, a GPS fix or a job edit moves a
// stop or changes what it is, so the run's estimates go stale. The save must
// recalc the run the job is on, and a HERE failure must never undo or fail
// the save: the dispatcher's edit is the record, the estimate is derived.
// Review nit: Move Date skips the recalc when nothing moved.

using System.Net;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using RoutedOperations.API.Controllers;
using RoutedOperations.Core.Application.Dtos.Job;
using RoutedOperations.Core.Application.Services.Job;
using RoutedOperations.Core.Application.Services.Routing;
using RoutedOperations.Core.Application.Services.Run;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;
using RoutedOperations.Infrastructure;
using RoutedOperations.Tests.Services.Routing;

namespace RoutedOperations.Tests.Controllers;

public class JobsControllerEtaRecalcTests
{
    private static readonly DateTime Day = new(2031, 1, 1);

    private static (JobsController Controller, DynamicDespatchDbContext Seed, TestHttpMessageHandler Here) NewCtl()
    {
        // Move Date opens a transaction; InMemory has none, so ignore the warning here.
        var opts = new DbContextOptionsBuilder<DespatchContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString(), b => b.EnableNullChecks(false))
            .ConfigureWarnings(w => w.Ignore(InMemoryEventId.TransactionIgnoredWarning))
            .Options;
        var seed = ControllerTestHarness.Context(opts);
        var factory = ControllerTestHarness.Factory(opts);
        var accessor = ControllerTestHarness.Accessor();
        var here = new TestHttpMessageHandler();
        var eta = new RunEtaService(factory, new HereMapService(new HttpClient(here), new AppSettings { HereMapsApiKey = "K" }), accessor);
        var cs = Substitute.For<IConnectionStringManager>();
        cs.GetConnectionStringAsync(Arg.Any<string>()).Returns(Task.FromResult<string?>(null));
        var controller = new JobsController(
            new JobService(factory, Branches.BranchTestDoubles.Unrestricted()),
            new VoidJobService(factory),
            new HdJobSyncService(cs, accessor),
            eta);
        ControllerTestHarness.AttachHttpContext(controller);
        return (controller, seed, here);
    }

    /// <summary>HERE answers one 10-minute section per leg it was asked for.</summary>
    private static void HereAnswers(TestHttpMessageHandler here) =>
        here.Respond(_ => true, r =>
        {
            var legs = r.RequestUri!.Query.Split("via=").Length;   // vias + 1
            var body = "{\"routes\":[{\"sections\":["
                + string.Join(",", Enumerable.Repeat("{\"summary\":{\"duration\":600,\"length\":100}}", legs))
                + "]}]}";
            return new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(body, System.Text.Encoding.UTF8, "application/json"),
            };
        });

    /// <summary>Run 10 with jobs 1-3 in order; job 4 is on no run.</summary>
    private static async Task SeedRun(DynamicDespatchDbContext seed)
    {
        seed.TblBulkRuns.Add(new TblBulkRun { Id = 10, PlannedStartTime = TimeSpan.FromHours(8) });
        for (var id = 1; id <= 4; id++)
        {
            seed.TblBulkJobs.Add(new TblBulkJob
            {
                BulkJobId = id, JobNumber = "J" + id, BookDate = Day, BookTime = Day.AddHours(9), ClientId = 1,
                PickUpLatitude = (32.0 + id / 10.0).ToString(System.Globalization.CultureInfo.InvariantCulture),
                PickUpLongitude = "-97.0",
                DeliveryLatitude = (33.0 + id / 10.0).ToString(System.Globalization.CultureInfo.InvariantCulture),
                DeliveryLongitude = "-97.5",
            });
        }

        for (var id = 1; id <= 3; id++)
        {
            seed.TblBulkJobRuns.Add(new TblBulkJobRun { RunId = 10, BulkJobId = id, PickRunOrder = id });
        }

        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);
    }

    private static async Task<TblBulkJob> Stored(DynamicDespatchDbContext seed, int id)
    {
        seed.ChangeTracker.Clear();
        return (await seed.TblBulkJobs.FindAsync([id], TestContext.Current.CancellationToken))!;
    }

    private static object? ResponseOf(IActionResult result)
    {
        var ok = Assert.IsType<OkObjectResult>(result);
        return ok.Value!.GetType().GetProperty("response")!.GetValue(ok.Value);
    }

    [Fact]
    public async Task Stop_kind_change_recalculates_the_jobs_run()
    {
        var (ctl, seed, here) = NewCtl();
        await SeedRun(seed);
        HereAnswers(here);

        var result = await ctl.UpdateStopKind(2, new UpdateStopKindRequest { StopKind = 3 });

        Assert.Equal("Success", ResponseOf(result));
        Assert.Single(here.Requests);
        // 08:00 start, first job's pickup as origin, 10 min per leg.
        // Stops: 1d, 2p (job 2 is now Both), 2d, 3d.
        Assert.Equal(Day.AddHours(8).AddMinutes(10), (await Stored(seed, 1)).EstArrival);
        Assert.NotNull((await Stored(seed, 3)).EstCalculatedUtc);
    }

    [Fact]
    public async Task Gps_fix_recalculates_the_jobs_run()
    {
        var (ctl, seed, here) = NewCtl();
        await SeedRun(seed);
        HereAnswers(here);

        var result = await ctl.UpdateGps(3, new UpdateGpsRequest
        {
            Address = "ToAddress", Lat = "33.9", Lng = "-97.9", PostCode = "76101",
        });

        Assert.Equal("Success", ResponseOf(result));
        Assert.Single(here.Requests);
        Assert.Contains("33.9", Uri.UnescapeDataString(here.Requests[0].RequestUri!.ToString()));
        Assert.NotNull((await Stored(seed, 3)).EstArrival);
    }

    [Fact]
    public async Task Job_edit_recalculates_the_jobs_run()
    {
        var (ctl, seed, here) = NewCtl();
        await SeedRun(seed);
        HereAnswers(here);

        var result = await ctl.UpdateDetail(1, new UpdateJobDetailRequest { Field = "DeliveryLatitude", Value = "33.95" });

        Assert.Equal("Success", ResponseOf(result));
        Assert.Single(here.Requests);
        Assert.NotNull((await Stored(seed, 1)).EstArrival);
    }

    // Review 2 should-fix 4: every HERE call costs latency and money, so only an
    // edit that moves the stop, its start or its minutes may pay for one.
    [Fact]
    public async Task Notes_edit_saves_without_asking_HERE()
    {
        var (ctl, seed, here) = NewCtl();
        await SeedRun(seed);
        HereAnswers(here);

        var result = await ctl.UpdateDetail(1, new UpdateJobDetailRequest { Field = "Notes", Value = "Ring the bell" });

        Assert.Equal("Success", ResponseOf(result));
        Assert.Equal("Ring the bell", (await Stored(seed, 1)).Notes);
        Assert.Empty(here.Requests);
    }

    // Review 3 nit: address text alone moves nothing. The recalc reads only
    // coordinates and the save does not geocode, so a text edit must not pay
    // for HERE; the GPS fix (its own endpoint) is what moves the stop.
    [Theory]
    [InlineData("ToAddress", false)]
    [InlineData("FromSuburb", false)]
    [InlineData("ToPostCode", false)]
    [InlineData("DeliveryAddressLine2", false)]
    [InlineData("PickupAddressLine1", false)]
    [InlineData("DeliveryLatitude", true)]
    [InlineData("PickUpLongitude", true)]
    [InlineData("PickupReadyDateTime", true)]
    [InlineData("BookTime", true)]
    [InlineData("BookDate", true)]
    [InlineData("Speed", true)]
    [InlineData("StopKind", true)]
    [InlineData("Notes", false)]
    [InlineData("Amount", false)]
    [InlineData("Weight", false)]
    [InlineData("Qty", true)]   // a service's delivery minutes can be per piece
    [InlineData("OkToLeave", false)]
    [InlineData("toaddress", false)]   // EF property names are case-sensitive; a miscased field fails the save anyway
    [InlineData(null, false)]
    public void Only_eta_fields_trigger_a_recalc(string? field, bool expected) =>
        Assert.Equal(expected, JobsController.AffectsEta(field));

    // Review 2 should-fix 3: an older recalc that finishes after a newer edit
    // must not overwrite estimates with ones built from the old inputs.
    // Review 3 nit: seed estimates first, so "skipped" (kept) is told apart
    // from "cleared". Review 3 should-fix 3: a Speed change (stop minutes and
    // window width) must trip the guard the same way a moved drop does.
    [Theory]
    [InlineData("DeliveryLatitude")]
    [InlineData("Speed")]
    [InlineData("Qty")]        // stop minutes of a per-piece service
    [InlineData("ClientId")]   // Review 4 nit: the client picks the speed window
    public async Task Recalc_skips_the_write_when_the_run_changed_during_the_HERE_call(string changed)
    {
        var (ctl, seed, here) = NewCtl();
        await SeedRun(seed);
        var oldEst = Day.AddHours(7);
        var oldCalc = new DateTime(2030, 12, 31, 20, 0, 0, DateTimeKind.Utc);
        for (var id = 1; id <= 3; id++)
        {
            var j = seed.TblBulkJobs.Find(id)!;
            j.EstArrival = oldEst;
            j.EstCalculatedUtc = oldCalc;
        }

        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);
        here.Respond(_ => true, r =>
        {
            // Another dispatcher edits job 3 while HERE is answering.
            var job3 = seed.TblBulkJobs.Find(3)!;
            if (changed == "Speed")
            {
                job3.Speed = 7;
            }
            else if (changed == "Qty")
            {
                job3.Qty = 3;
            }
            else if (changed == "ClientId")
            {
                job3.ClientId = 2;
            }
            else
            {
                job3.DeliveryLatitude = "34.9";
            }

            seed.SaveChanges();
            var legs = r.RequestUri!.Query.Split("via=").Length;
            var body = "{\"routes\":[{\"sections\":["
                + string.Join(",", Enumerable.Repeat("{\"summary\":{\"duration\":600,\"length\":100}}", legs))
                + "]}]}";
            return new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(body, System.Text.Encoding.UTF8, "application/json"),
            };
        });

        var result = await ctl.UpdateStopKind(2, new UpdateStopKindRequest { StopKind = 3 });

        Assert.Equal("Success", ResponseOf(result));   // the edit itself stands
        Assert.Single(here.Requests);
        Assert.Equal((byte)3, (await Stored(seed, 2)).StopKind);
        for (var id = 1; id <= 3; id++)
        {
            Assert.Equal(oldEst, (await Stored(seed, id)).EstArrival);
            Assert.Equal(oldCalc, (await Stored(seed, id)).EstCalculatedUtc);
        }
    }

    [Fact]
    public async Task HERE_failure_keeps_the_save_and_answers_success()
    {
        var (ctl, seed, here) = NewCtl();
        await SeedRun(seed);
        here.Respond(_ => true, _ => throw new HttpRequestException("HERE down"));

        var stopKind = await ctl.UpdateStopKind(1, new UpdateStopKindRequest { StopKind = 2 });
        var gps = await ctl.UpdateGps(2, new UpdateGpsRequest { Address = "ToAddress", Lat = "33.8", Lng = "-97.8" });

        Assert.Equal("Success", ResponseOf(stopKind));
        Assert.Equal("Success", ResponseOf(gps));
        Assert.Equal((byte)2, (await Stored(seed, 1)).StopKind);
        Assert.Equal("33.8", (await Stored(seed, 2)).DeliveryLatitude);
        Assert.Null((await Stored(seed, 1)).EstArrival);   // previous (none) estimate kept
    }

    [Fact]
    public async Task Job_on_no_run_saves_without_asking_HERE()
    {
        var (ctl, seed, here) = NewCtl();
        await SeedRun(seed);
        HereAnswers(here);

        Assert.Equal("Success", ResponseOf(await ctl.UpdateStopKind(4, new UpdateStopKindRequest { StopKind = 2 })));
        Assert.Empty(here.Requests);
    }

    [Fact]
    public async Task Failed_save_does_not_recalculate()
    {
        var (ctl, seed, here) = NewCtl();
        await SeedRun(seed);
        HereAnswers(here);

        Assert.Equal("Failed", ResponseOf(await ctl.UpdateGps(99, new UpdateGpsRequest { Address = "ToAddress", Lat = "1", Lng = "1" })));
        Assert.IsType<NotFoundObjectResult>(await ctl.UpdateStopKind(99, new UpdateStopKindRequest { StopKind = 2 }));
        Assert.Empty(here.Requests);
    }

    [Fact]
    public async Task Move_date_recalculates_when_a_job_moved_and_skips_when_none_did()
    {
        var (ctl, seed, here) = NewCtl();
        await SeedRun(seed);
        HereAnswers(here);

        await ctl.BulkMove(new BulkUpdateRouteDateRequest { JobIds = [998, 999], NewDate = Day.AddDays(1), RunName = "R1" });
        Assert.Empty(here.Requests);

        await ctl.BulkMove(new BulkUpdateRouteDateRequest { JobIds = [1], NewDate = Day.AddDays(1), RunName = "R1" });
        Assert.Single(here.Requests);
    }
}
