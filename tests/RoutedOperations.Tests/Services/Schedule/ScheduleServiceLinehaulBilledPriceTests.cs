using System.Data.Common;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging.Abstractions;
using RoutedOperations.Core.Application.Dtos.Schedule;
using RoutedOperations.Core.Application.Services.Schedule;
using RoutedOperations.Core.Application.Utilities;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.Schedule;

/// <summary>
/// Schedules NEW round 2, linehaul M2 (Kevin 2026-12-03, option C).
///
/// fncT_BulkZoneRate_WithLinehaul bills a leg from the most specific active
/// BulkLinehaulRate row on its run and only falls back to the leg's own
/// Amount / AmountPercentage when there is none. The editor used to show the
/// leg figure even where billing used a different rate row (prod schedule 99
/// run 41: leg 62.22, billed 60.00), so it now shows the price billing uses
/// in BilledAmount / BilledAmountPercentage. Amount / AmountPercentage stay
/// the leg's own stored figures, the ones a save sends back, so saving never
/// overwrites the leg with the rate figure (review round 2, F1). A leg a rate
/// row prices is locked in the editor (UC1115 Part B 2) and edited on the
/// Linehaul tab, and a leg with no row is billed from the leg itself.
/// </summary>
public class ScheduleServiceLinehaulBilledPriceTests : IDisposable
{
    private readonly List<DbConnection> _connections = [];
    private DbContextOptions<DespatchContext>? _opts;
    public void Dispose() { foreach (var c in _connections) c.Dispose(); }

    private ScheduleService NewSvc()
    {
        var (opts, connection) = CockpitTestHarness.NewSqliteOptions();
        _connections.Add(connection);
        _opts = opts;
        var accessor = new HttpContextAccessor();
        var cache = new TenantScopedCache(new MemoryCache(new MemoryCacheOptions()), accessor);
        return new ScheduleService(CockpitTestHarness.Factory(opts), NullLogger<ScheduleService>.Instance,
            cache, Substitute.For<IScheduleConverter>(), accessor);
    }

    private DynamicDespatchDbContext Db() => new(_opts!);

    private static ScheduleLinehaulUpsertRequest Leg(int? runId, decimal amount, decimal pct = 0m) => new()
    {
        Name = $"Run {runId}", Active = true, FromDepotId = 1, ToDepotId = 2,
        WeekDay = [1, 1, 1, 1, 1, 0, 0], LinehaulRunId = runId,
        Amount = amount, AmountPercentage = pct, ApplyDiscount = true, ApplyAddOnPercentage = true
    };

    private static ScheduleGroupUpsertRequest Request(params ScheduleLinehaulUpsertRequest[] legs) => new()
    {
        Name = "LH sync",
        RegionId = 1,
        DayWindows =
        [
            new DayWindowUpsertRequest { DayOfWeek = 1, StartTime = "08:00", EndTime = "17:00", CutoffDay = 1, CutoffTime = "15:00" },
            new DayWindowUpsertRequest { DayOfWeek = 2, StartTime = "08:00", EndTime = "17:00", CutoffDay = 2, CutoffTime = "15:00" }
        ],
        Zones = [new ScheduleZoneUpsertRequest { Zone = 1, Active = true }],
        Linehauls = [.. legs]
    };

    private async Task<List<BulkLinehaulRate>> ScheduleRows(int scheduleId)
    {
        await using var db = Db();
        return await db.BulkLinehaulRates.AsNoTracking()
            .Where(r => r.ScheduleId == scheduleId).OrderBy(r => r.Id).ToListAsync();
    }

    private async Task AddRate(int runId, int? scheduleId, decimal? amount, decimal? pct,
        int? speedId = null, int? clientId = null)
    {
        await using var db = Db();
        db.BulkLinehaulRates.Add(new BulkLinehaulRate
        {
            LinehaulRunId = runId, ScheduleId = scheduleId, SpeedId = speedId, ClientId = clientId,
            Amount = amount, AmountPercentage = pct, Active = true
        });
        await db.SaveChangesAsync(TestContext.Current.CancellationToken);
    }

    private async Task SetLegAmount(int runId, decimal amount)
    {
        await using var db = Db();
        foreach (var leg in db.TblBulkScheduleLinehauls.Where(l => l.LinehaulRunId == runId))
            leg.Amount = amount;
        await db.SaveChangesAsync(TestContext.Current.CancellationToken);
    }

    [Fact]
    public async Task The_editor_shows_the_price_billing_uses_not_a_drifted_leg_figure()
    {
        // Prod schedule 99 run 41: leg 62.22, rate row 60.00, jobs billed 60.
        var svc = NewSvc();
        var created = await svc.UpsertAsync(Request(Leg(41, 62.22m), Leg(2, 5m)));
        await AddRate(runId: 41, scheduleId: created.ScheduleId, amount: 60m, pct: null);

        var detail = await svc.GetDetailAsync(created.ScheduleId);

        var drifted = Assert.Single(detail.Linehauls, l => l.LinehaulRunId == 41);
        Assert.Equal(60m, drifted.BilledAmount);
        Assert.Equal(62.22m, drifted.Amount);
        // REVIEW4 F4-1: no rate row, no billed figure. The editor tells "priced
        // by a rate" from Billed* being set, so the leg's own figure is not repeated.
        Assert.Null(Assert.Single(detail.Linehauls, l => l.LinehaulRunId == 2).BilledAmount);
    }

    [Fact]
    public async Task The_editor_shows_the_run_default_when_the_schedule_has_no_row_of_its_own()
    {
        var svc = NewSvc();
        var created = await svc.UpsertAsync(Request(Leg(1, 3m)));
        await AddRate(runId: 1, scheduleId: null, amount: null, pct: 0.4m);

        var leg = Assert.Single((await svc.GetDetailAsync(created.ScheduleId)).Linehauls);
        Assert.Equal(0m, leg.BilledAmount);
        Assert.Equal(0.4m, leg.BilledAmountPercentage);
        Assert.Equal(3m, leg.Amount);
        Assert.Equal(0m, leg.AmountPercentage);
    }

    [Fact]
    public async Task The_schedule_row_wins_over_the_run_default()
    {
        var svc = NewSvc();
        var created = await svc.UpsertAsync(Request(Leg(1, 3m)));
        await AddRate(runId: 1, scheduleId: null, amount: 15m, pct: null);
        await AddRate(runId: 1, scheduleId: created.ScheduleId, amount: 9m, pct: null);

        Assert.Equal(9m, Assert.Single((await svc.GetDetailAsync(created.ScheduleId)).Linehauls).BilledAmount);
    }

    [Fact]
    public async Task Speed_and_client_rows_give_no_billed_figure()
    {
        // The editor shows one price per leg, the one every job pays.
        var svc = NewSvc();
        var created = await svc.UpsertAsync(Request(Leg(1, 3m)));
        await AddRate(runId: 1, scheduleId: created.ScheduleId, amount: 30m, pct: null, speedId: 112);
        await AddRate(runId: 1, scheduleId: null, amount: 8m, pct: null, clientId: 9196);

        var leg = Assert.Single((await svc.GetDetailAsync(created.ScheduleId)).Linehauls);
        Assert.Null(leg.BilledAmount);
        Assert.Null(leg.BilledAmountPercentage);
    }

    [Fact]
    public async Task A_leg_with_no_rate_row_has_no_billed_figure()
    {
        var svc = NewSvc();
        var created = await svc.UpsertAsync(Request(Leg(1, 7.25m), Leg(null, 4m)));

        var legs = (await svc.GetDetailAsync(created.ScheduleId)).Linehauls;
        var run1 = Assert.Single(legs, l => l.LinehaulRunId == 1);
        Assert.Equal(7.25m, run1.Amount);
        Assert.Null(run1.BilledAmount);
        Assert.Null(run1.BilledAmountPercentage);
        Assert.Null(Assert.Single(legs, l => l.LinehaulRunId == null).BilledAmount);
    }

    // REVIEW4 F4-1: a rate equal to the leg's own figure still prices the leg.
    [Fact]
    public async Task A_rate_equal_to_the_leg_figure_is_still_sent_as_billed()
    {
        var svc = NewSvc();
        var created = await svc.UpsertAsync(Request(Leg(1, 45m)));
        await AddRate(runId: 1, scheduleId: created.ScheduleId, amount: 45m, pct: null);

        var leg = Assert.Single((await svc.GetDetailAsync(created.ScheduleId)).Linehauls);
        Assert.Equal(45m, leg.BilledAmount);
        Assert.Equal(0m, leg.BilledAmountPercentage);
    }

    [Fact]
    public async Task The_list_shows_the_same_billed_price_as_the_detail()
    {
        var svc = NewSvc();
        var created = await svc.UpsertAsync(Request(Leg(41, 62.22m)));
        await AddRate(runId: 41, scheduleId: created.ScheduleId, amount: 60m, pct: null);

        var groups = await svc.GetAsync(null);

        var group = Assert.Single(groups, g => g.ScheduleId == created.ScheduleId);
        var leg = Assert.Single(group.Linehauls);
        Assert.Equal(60m, leg.BilledAmount);
        Assert.Equal(62.22m, leg.Amount);
    }

    [Fact]
    public async Task Saving_a_schedule_writes_no_rate_rows()
    {
        // Option C: a new schedule's legs price themselves. A row here would
        // lock the leg in the editor straight after its first save.
        var svc = NewSvc();
        var created = await svc.UpsertAsync(Request(Leg(1, 10m), Leg(2, 0m, 0.5m)));

        Assert.Empty(await ScheduleRows(created.ScheduleId));
    }

    [Fact]
    public async Task Resaving_leaves_an_existing_schedule_row_as_the_Linehaul_tab_set_it()
    {
        var svc = NewSvc();
        var created = await svc.UpsertAsync(Request(Leg(1, 10m)));
        await AddRate(runId: 1, scheduleId: created.ScheduleId, amount: 60m, pct: null);

        var resave = Request(Leg(1, 12.5m));
        resave.ScheduleId = created.ScheduleId;
        await svc.UpsertAsync(resave);

        var row = Assert.Single(await ScheduleRows(created.ScheduleId));
        Assert.True(row.Active);
        Assert.Equal(60m, row.Amount);
    }

    [Theory]
    [InlineData(true)]   // run default
    [InlineData(false)]  // the schedule's own row
    public async Task Saving_what_the_editor_loaded_keeps_the_legs_own_figure(bool runDefault)
    {
        // Review round 2, F1: the editor sends back the leg it loaded. If the
        // loaded Amount were the billed figure, the save would overwrite the
        // leg's own 62.22 with 60, and clearing the rate row later would bill
        // 60 instead of 62.22.
        var svc = NewSvc();
        var created = await svc.UpsertAsync(Request(Leg(41, 62.22m, 0.25m)));
        await AddRate(runId: 41, scheduleId: runDefault ? null : created.ScheduleId, amount: 60m, pct: null);

        var loaded = Assert.Single((await svc.GetDetailAsync(created.ScheduleId)).Linehauls);
        var resave = Request(Leg(41, loaded.Amount!.Value, loaded.AmountPercentage!.Value));
        resave.ScheduleId = created.ScheduleId;
        await svc.UpsertAsync(resave);

        // One leg per day row (the request has two days).
        await using var db = Db();
        var stored = await db.TblBulkScheduleLinehauls.AsNoTracking()
            .Where(l => l.LinehaulRunId == 41).ToListAsync(TestContext.Current.CancellationToken);
        Assert.NotEmpty(stored);
        Assert.All(stored, l => Assert.Equal((62.22m, 0.25m), (l.Amount, l.AmountPercentage)));
    }
}
