using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.Linehaul;
using RoutedOperations.Core.Application.Services.Linehaul;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.Linehaul;

/// <summary>
/// Linehaul run prices (spec 12.2, milestone M9).
///
/// The thing worth testing here is resolution order, because getting it wrong
/// does not fail: it quietly charges the wrong amount. A price resolves most
/// specific first (the schedule's own, then the run's for that speed, then its
/// any-speed) and a client row beats the default at every level. The seeded
/// data on Urgent is 1,401 rows, every one keyed to a schedule, so the
/// schedule level is the one that actually carries production money.
/// </summary>
public class LinehaulRateServiceTests
{
    private static DbContextOptions<DespatchContext> NewOptions() =>
        new DbContextOptionsBuilder<DespatchContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString(), b => b.EnableNullChecks(false))
            .Options;

    private static LinehaulRateService Svc(DbContextOptions<DespatchContext> opts)
    {
        var factory = Substitute.For<IDbContextFactory<DynamicDespatchDbContext>>();
        factory.CreateDbContext().Returns(_ => new DynamicDespatchDbContext(opts));
        factory.CreateDbContextAsync(Arg.Any<CancellationToken>())
            .Returns(_ => Task.FromResult(new DynamicDespatchDbContext(opts)));
        return new LinehaulRateService(factory);
    }

    /// <summary>Two runs out of Auckland, one speed, one client, one schedule.</summary>
    private static DbContextOptions<DespatchContext> Seed()
    {
        var opts = NewOptions();
        using var db = new DynamicDespatchDbContext(opts);
        db.TblBulkRegions.AddRange(
            new TblBulkRegion { BulkRegionId = 8, Name = "Auckland", Active = true },
            new TblBulkRegion { BulkRegionId = 4, Name = "Hamilton", Active = true },
            new TblBulkRegion { BulkRegionId = 3, Name = "Tauranga", Active = true });
        db.TblbulkLinehaulRuns.AddRange(
            new TblbulkLinehaulRun
            {
                Id = 1, RunName = "AKL to HAM 5am", FromDepotId = 8, ToDepotId = 4,
                StartTime = new TimeOnly(5, 0), DespatchTime = new TimeOnly(7, 30)
            },
            new TblbulkLinehaulRun
            {
                Id = 2, RunName = "AKL to TNG 6am", FromDepotId = 8, ToDepotId = 3,
                StartTime = new TimeOnly(6, 0)
            });
        db.TucJobTypes.AddRange(
            new TucJobType { UcjtId = 112, UcjtName = "Regional Home Delivery" },
            new TucJobType { UcjtId = 120, UcjtName = "Overnight" });
        db.TucClients.Add(new TucClient { UcclId = 9196, UcclCode = "CRECA", UcclName = "Credit Card" });
        db.BulkRunScheduleHeaders.Add(new BulkRunScheduleHeader
        { ScheduleId = 694, Name = "BOP Regional Home Delivery 11am", CreatedBy = "seed" });
        db.SaveChanges();
        return opts;
    }

    [Fact]
    public async Task Depot_filters_narrow_to_the_runs_that_actually_go_that_way()
    {
        var opts = Seed();
        var svc = Svc(opts);

        Assert.Equal(2, (await svc.GetRunsAsync(fromDepotId: 8)).Count);
        var toTauranga = Assert.Single(await svc.GetRunsAsync(fromDepotId: 8, toDepotId: 3));
        Assert.Equal("AKL to TNG 6am", toTauranga.RunName);
        Assert.Empty(await svc.GetRunsAsync(fromDepotId: 4, toDepotId: 3));
    }

    [Fact]
    public async Task The_run_row_carries_its_depots_and_times_so_a_run_can_be_identified()
    {
        var opts = Seed();
        var run = (await Svc(opts).GetRunsAsync()).Single(r => r.RunId == 1);
        Assert.Equal("Auckland", run.FromDepotName);
        Assert.Equal("Hamilton", run.ToDepotName);
        Assert.Equal("05:00", run.StartTime);
        Assert.Equal("07:30", run.DespatchTime);
    }

    [Fact]
    public async Task A_client_price_beats_the_default_at_the_same_speed()
    {
        // Both rows exist and both are valid; the client's is the one that
        // applies, and showing the default instead would under or over charge
        // without anything on screen looking wrong.
        var opts = Seed();
        await using (var pre = new DynamicDespatchDbContext(opts))
        {
            pre.BulkLinehaulRates.AddRange(
                new BulkLinehaulRate { Id = 1, LinehaulRunId = 1, Amount = 18.00m, Active = true },
                new BulkLinehaulRate { Id = 2, LinehaulRunId = 1, ClientId = 9196, Amount = 14.50m, Active = true });
            await pre.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        var asDefault = (await Svc(opts).GetRunsAsync()).Single(r => r.RunId == 1);
        Assert.Equal(18.00m, asDefault.AnySpeed.Amount);

        var asClient = (await Svc(opts).GetRunsAsync(clientId: 9196)).Single(r => r.RunId == 1);
        Assert.Equal(14.50m, asClient.AnySpeed.Amount);
    }

    [Fact]
    public async Task Another_clients_price_is_never_shown()
    {
        var opts = Seed();
        await using (var pre = new DynamicDespatchDbContext(opts))
        {
            pre.TucClients.Add(new TucClient { UcclId = 9673, UcclCode = "ASURE", UcclName = "Asure" });
            pre.BulkLinehaulRates.Add(
                new BulkLinehaulRate { Id = 1, LinehaulRunId = 1, ClientId = 9673, Amount = 99.00m, Active = true });
            await pre.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        var run = (await Svc(opts).GetRunsAsync(clientId: 9196)).Single(r => r.RunId == 1);
        Assert.Null(run.AnySpeed.Amount);
    }

    [Fact]
    public async Task Schedule_prices_are_summarised_on_the_row_and_not_folded_into_a_speed_cell()
    {
        // The 15 Oct mock had one price per run and speed. Real data has many
        // per run, one per schedule, so the row reports the count and range
        // and the cell stays the run-level price rather than picking one.
        var opts = Seed();
        await using (var pre = new DynamicDespatchDbContext(opts))
        {
            pre.BulkRunScheduleHeaders.Add(new BulkRunScheduleHeader
            { ScheduleId = 697, Name = "BOP Regional Home Delivery 5am", CreatedBy = "seed" });
            pre.BulkLinehaulRates.AddRange(
                new BulkLinehaulRate { Id = 1, LinehaulRunId = 1, Amount = 18.00m, Active = true },
                new BulkLinehaulRate { Id = 2, LinehaulRunId = 1, ScheduleId = 694, Amount = 37.7044m, Active = true },
                new BulkLinehaulRate { Id = 3, LinehaulRunId = 1, ScheduleId = 697, Amount = 17.0201m, Active = true });
            await pre.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        var run = (await Svc(opts).GetRunsAsync()).Single(r => r.RunId == 1);
        Assert.Equal(18.00m, run.AnySpeed.Amount);
        Assert.Equal(2, run.ScheduleRateCount);
        Assert.Equal(17.0201m, run.ScheduleMinAmount);
        Assert.Equal(37.7044m, run.ScheduleMaxAmount);
        // Both priced schedules are customs with no client linked (Nisa 11 Dec:
        // Used by counts clients, not schedule names).
        Assert.Empty(run.UsedByClients);
        Assert.Equal(0, run.UsedByAllClientCount);
        Assert.Equal(2, run.UsedByNoClientCount);

        var rows = await Svc(opts).GetScheduleRatesAsync(1);
        Assert.Equal(2, rows.Count);
        // Spec A3: a SpeedId NULL row is the run's default price, and "Any
        // speed" read as if every speed paid it, which is only true where no
        // speed has its own price.
        Assert.All(rows, x => Assert.Equal("Default price", x.SpeedName));
        Assert.Equal("Default price", run.AnySpeed.SpeedName);
    }

    [Fact]
    public async Task Upserting_a_price_that_has_no_row_yet_creates_one()
    {
        var opts = Seed();
        var cell = await Svc(opts).UpsertAsync(new LinehaulRateUpsertRequest
        { LinehaulRunId = 1, SpeedId = 112, Amount = 21.50m });

        Assert.Equal(21.50m, cell.Amount);

        await using var db = new DynamicDespatchDbContext(opts);
        var row = await db.BulkLinehaulRates.SingleAsync(TestContext.Current.CancellationToken);
        Assert.Equal(1, row.LinehaulRunId);
        Assert.Equal(112, row.SpeedId);
        Assert.Null(row.ScheduleId);
        Assert.Null(row.ClientId);
        Assert.True(row.Active);
    }

    [Fact]
    public async Task A_price_change_does_not_replace_who_last_changed_the_schedule()
    {
        // UpdatedBy is there to show who switched a schedule off. A price typed
        // on the Linehaul tab must not put another name over it.
        var opts = Seed();
        var switchedOff = new DateTime(2026, 12, 1, 3, 0, 0, DateTimeKind.Utc);
        await using (var seed = new DynamicDespatchDbContext(opts))
        {
            var header = await seed.BulkRunScheduleHeaders.SingleAsync(
                h => h.ScheduleId == 694, TestContext.Current.CancellationToken);
            header.UpdatedBy = "ann@urgent.co.nz";
            header.UpdatedUtc = switchedOff;
            await seed.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        await Svc(opts).UpsertAsync(new LinehaulRateUpsertRequest { LinehaulRunId = 1, ScheduleId = 694, Amount = 21.50m });

        await using var db = new DynamicDespatchDbContext(opts);
        var after = await db.BulkRunScheduleHeaders.AsNoTracking().SingleAsync(
            h => h.ScheduleId == 694, TestContext.Current.CancellationToken);
        Assert.Equal("ann@urgent.co.nz", after.UpdatedBy);
        Assert.Equal(switchedOff, after.UpdatedUtc);
    }

    [Fact]
    public async Task Clearing_a_price_deactivates_the_row_rather_than_leaving_a_zero()
    {
        // A zero is a real price, and a run that costs nothing is a different
        // statement from a run with no price of its own.
        var opts = Seed();
        var svc = Svc(opts);
        await svc.UpsertAsync(new LinehaulRateUpsertRequest
        { LinehaulRunId = 1, Amount = 18.00m });
        var cleared = await svc.UpsertAsync(new LinehaulRateUpsertRequest
        { LinehaulRunId = 1, Amount = null });

        Assert.Null(cleared.Amount);

        await using var db = new DynamicDespatchDbContext(opts);
        var row = await db.BulkLinehaulRates.SingleAsync(TestContext.Current.CancellationToken);
        Assert.False(row.Active);
        var run = (await Svc(opts).GetRunsAsync()).Single(r => r.RunId == 1);
        Assert.Null(run.AnySpeed.Amount);
    }

    [Theory]
    [InlineData(18.00, null)]
    [InlineData(null, 0.25)]
    public async Task A_cleared_row_still_holds_one_figure_so_CK_BulkLinehaulRate_OneOf_accepts_it(
        double? amount, double? pct)
    {
        // The table requires exactly one of Amount / AmountPercentage on every
        // row, active or not. Clearing used to null both, and SQL Server
        // refused the UPDATE (the in-memory provider has no CHECK, so only
        // the shape is asserted here). Retiring the row is what clears it.
        var opts = Seed();
        var svc = Svc(opts);
        await svc.UpsertAsync(new LinehaulRateUpsertRequest
        {
            LinehaulRunId = 1, ScheduleId = 694,
            Amount = (decimal?)amount, AmountPercentage = (decimal?)pct
        });
        await svc.UpsertAsync(new LinehaulRateUpsertRequest { LinehaulRunId = 1, ScheduleId = 694 });

        await using var db = new DynamicDespatchDbContext(opts);
        var row = await db.BulkLinehaulRates.SingleAsync(TestContext.Current.CancellationToken);
        Assert.False(row.Active);
        Assert.True((row.Amount != null) ^ (row.AmountPercentage != null));
    }

    [Fact]
    public async Task A_price_typed_where_an_active_and_a_retired_row_share_a_key_updates_the_active_one()
    {
        // UX_BulkLinehaulRate is filtered on Active = 1, so a retired row can
        // share a key with the active one. Keeping the retired row would put
        // two active rows on the key for one SaveChanges (review N-a).
        var opts = Seed();
        await using (var seed = new DynamicDespatchDbContext(opts))
        {
            seed.BulkLinehaulRates.AddRange(
                new BulkLinehaulRate { Id = 501, LinehaulRunId = 1, ScheduleId = 694, Amount = 5m, Active = false },
                new BulkLinehaulRate { Id = 502, LinehaulRunId = 1, ScheduleId = 694, Amount = 7m, Active = true });
            await seed.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        await Svc(opts).UpsertAsync(new LinehaulRateUpsertRequest
        { LinehaulRunId = 1, ScheduleId = 694, Amount = 9m });

        await using var db = new DynamicDespatchDbContext(opts);
        var rows = await db.BulkLinehaulRates.OrderBy(r => r.Id).ToListAsync(TestContext.Current.CancellationToken);
        Assert.False(rows[0].Active);
        Assert.Equal(5m, rows[0].Amount);
        Assert.True(rows[1].Active);
        Assert.Equal(9m, rows[1].Amount);
    }

    [Fact]
    public async Task A_cleared_schedule_price_shows_no_figure_in_the_schedule_list()
    {
        var opts = Seed();
        var svc = Svc(opts);
        await svc.UpsertAsync(new LinehaulRateUpsertRequest
        { LinehaulRunId = 1, ScheduleId = 694, Amount = 8.25m });
        await svc.UpsertAsync(new LinehaulRateUpsertRequest { LinehaulRunId = 1, ScheduleId = 694 });

        var row = Assert.Single(await svc.GetScheduleRatesAsync(1));
        Assert.False(row.Active);
        Assert.Null(row.Amount);
        Assert.Null(row.AmountPercentage);
    }

    [Fact]
    public async Task Typing_a_price_into_a_cleared_row_brings_it_back_with_the_new_figure()
    {
        var opts = Seed();
        var svc = Svc(opts);
        await svc.UpsertAsync(new LinehaulRateUpsertRequest
        { LinehaulRunId = 1, ScheduleId = 694, Amount = 8.25m });
        await svc.UpsertAsync(new LinehaulRateUpsertRequest { LinehaulRunId = 1, ScheduleId = 694 });
        var back = await svc.UpsertAsync(new LinehaulRateUpsertRequest
        { LinehaulRunId = 1, ScheduleId = 694, AmountPercentage = 0.1m });

        Assert.Null(back.Amount);
        Assert.Equal(0.1m, back.AmountPercentage);
        await using var db = new DynamicDespatchDbContext(opts);
        var row = await db.BulkLinehaulRates.SingleAsync(TestContext.Current.CancellationToken);
        Assert.True(row.Active);
        Assert.Null(row.Amount);
        Assert.Equal(0.1m, row.AmountPercentage);
    }

    [Fact]
    public async Task A_dollar_amount_and_a_percentage_together_are_refused()
    {
        // The table's CK_BulkLinehaulRate_OneOf would reject it anyway, but as
        // a 500 with no wording the operator can act on.
        var opts = Seed();
        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            Svc(opts).UpsertAsync(new LinehaulRateUpsertRequest
            { LinehaulRunId = 1, Amount = 18m, AmountPercentage = 10m }));
        Assert.Contains("not both", ex.Message);

        await using var db = new DynamicDespatchDbContext(opts);
        Assert.Equal(0, await db.BulkLinehaulRates.CountAsync(TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task A_negative_price_is_refused()
    {
        var opts = Seed();
        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            Svc(opts).UpsertAsync(new LinehaulRateUpsertRequest
            { LinehaulRunId = 1, Amount = -5m }));
        Assert.Contains("negative", ex.Message);
    }

    [Fact]
    public async Task An_unknown_run_speed_or_client_is_refused_by_name()
    {
        var opts = Seed();
        var svc = Svc(opts);

        var run = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            svc.UpsertAsync(new LinehaulRateUpsertRequest { LinehaulRunId = 999, Amount = 1m }));
        Assert.Contains("999", run.Message);

        var speed = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            svc.UpsertAsync(new LinehaulRateUpsertRequest
            { LinehaulRunId = 1, SpeedId = 888, Amount = 1m }));
        Assert.Contains("888", speed.Message);

        var client = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            svc.UpsertAsync(new LinehaulRateUpsertRequest
            { LinehaulRunId = 1, ClientId = 777, Amount = 1m }));
        Assert.Contains("777", client.Message);
    }

    [Fact]
    public async Task Adding_a_speed_column_seeds_it_from_the_any_speed_price()
    {
        // Marcus's missing control. Starting the column empty makes the
        // operator retype what is already on the row; starting it at zero
        // would be a real price of nothing.
        var opts = Seed();
        var svc = Svc(opts);
        await svc.UpsertAsync(new LinehaulRateUpsertRequest { LinehaulRunId = 1, Amount = 18.00m });

        var cell = await svc.AddSpeedColumnAsync(1, 112);
        Assert.Equal(18.00m, cell.Amount);

        var run = (await svc.GetRunsAsync()).Single(r => r.RunId == 1);
        var column = Assert.Single(run.SpeedCells);
        Assert.Equal(112, column.SpeedId);
        Assert.Equal("Regional Home Delivery", column.SpeedName);
        Assert.Equal(18.00m, column.Amount);
    }

    [Fact]
    public async Task Adding_a_speed_column_with_no_any_speed_price_starts_empty()
    {
        var opts = Seed();
        var cell = await Svc(opts).AddSpeedColumnAsync(1, 112);
        Assert.Null(cell.Amount);

        await using var db = new DynamicDespatchDbContext(opts);
        // Nothing to seed from means nothing is written, rather than a row
        // claiming the run is free on that speed.
        Assert.Equal(0, await db.BulkLinehaulRates.CountAsync(TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task A_duplicate_row_is_retired_so_the_grid_and_the_rating_agree()
    {
        // Two active rows for one tuple means the grid shows whichever it read
        // first while the rating function resolves whichever it read first,
        // and the two need not match.
        var opts = Seed();
        await using (var pre = new DynamicDespatchDbContext(opts))
        {
            pre.BulkLinehaulRates.AddRange(
                new BulkLinehaulRate { Id = 1, LinehaulRunId = 1, Amount = 18.00m, Active = true },
                new BulkLinehaulRate { Id = 2, LinehaulRunId = 1, Amount = 25.00m, Active = true });
            await pre.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        await Svc(opts).UpsertAsync(new LinehaulRateUpsertRequest
        { LinehaulRunId = 1, Amount = 20.00m });

        await using var db = new DynamicDespatchDbContext(opts);
        var active = await db.BulkLinehaulRates.Where(x => x.Active).ToListAsync(TestContext.Current.CancellationToken);
        var row = Assert.Single(active);
        Assert.Equal(20.00m, row.Amount);
    }

    [Fact]
    public async Task Adding_a_speed_column_that_has_nothing_to_seed_never_retires_the_price_already_there()
    {
        // Spec A1. With no default price to seed from, the old code sent an
        // upsert with neither figure, which is a CLEAR, so picking a speed
        // that already had a price switched that price off.
        var opts = Seed();
        var svc = Svc(opts);
        await svc.UpsertAsync(new LinehaulRateUpsertRequest
        { LinehaulRunId = 1, SpeedId = 112, Amount = 21.50m });

        var cell = await svc.AddSpeedColumnAsync(1, 112);

        Assert.Equal(21.50m, cell.Amount);
        Assert.NotNull(cell.RateId);
        await using var db = new DynamicDespatchDbContext(opts);
        var row = await db.BulkLinehaulRates.SingleAsync(TestContext.Current.CancellationToken);
        Assert.True(row.Active);
        Assert.Equal(21.50m, row.Amount);
    }

    [Fact]
    public async Task Adding_a_speed_column_for_a_client_seeds_from_the_default_price_they_are_charged()
    {
        // With a client picked the old code looked only for that client's own
        // default row, found none, and started the column empty, although
        // the client is charged the all-client default today.
        var opts = Seed();
        var svc = Svc(opts);
        await svc.UpsertAsync(new LinehaulRateUpsertRequest { LinehaulRunId = 1, Amount = 18.00m });

        var cell = await svc.AddSpeedColumnAsync(1, 112, 9196);

        Assert.Equal(18.00m, cell.Amount);
        await using var db = new DynamicDespatchDbContext(opts);
        var row = await db.BulkLinehaulRates.SingleAsync(
            x => x.SpeedId == 112, TestContext.Current.CancellationToken);
        Assert.Equal(9196, row.ClientId);
        Assert.Equal(18.00m, row.Amount);
    }

    private static BulkRunScheduleHeader Header(
        int id, string name, bool isDefault = true, bool isActive = true, DateTime? retired = null) =>
        new()
        {
            ScheduleId = id, Name = name, IsDefault = isDefault, IsActive = isActive,
            RetiredUtc = retired, CreatedBy = "seed"
        };

    private static TblBulkRunSchedule Day(
        int rowId, int scheduleId, int? speedId, int region = 4, int? pickupDepotId = 8, short day = 1) =>
        new()
        {
            BulkRunScheduleId = rowId, ScheduleId = scheduleId, Name = "day", SpeedId = speedId,
            Region = region, PickupDepotId = pickupDepotId, DayOfWeek = day
        };

    private static TblBulkScheduleLinehaul Leg(
        int id, int dayRowId, int runId = 1, int? legSpeedId = null, decimal? amount = null) =>
        new()
        {
            Id = id, BulkRunScheduleId = dayRowId, LinehaulRunId = runId, Active = true,
            SpeedId = legSpeedId, Amount = amount
        };

    private static ScheduleClient Link(int scheduleId, int clientId) =>
        new() { ScheduleId = scheduleId, ClientId = clientId, CreatedUtc = DateTime.UtcNow, CreatedBy = "seed" };

    [Fact]
    public async Task A_runs_speeds_are_the_speeds_its_schedules_book_at_not_the_legs_own_speed()
    {
        // A rate row is matched on the JOB's speed, i.e. the schedule's
        // (fncT_BulkZoneRate_WithLinehaul @SpeedId; LinehaulLegPricing
        // .FindRunRate called with job.Speed). Urgent prod has 24 legs set to
        // Regional Link on schedules booked at other speeds: a column built
        // from the leg speed would take a price that never bills.
        var opts = Seed();
        await using (var pre = new DynamicDespatchDbContext(opts))
        {
            pre.BulkRunScheduleHeaders.Add(Header(800, "BOP 11am"));
            pre.TblBulkRunSchedules.Add(Day(1800, 800, 112));
            pre.TblBulkScheduleLinehauls.Add(Leg(1, 1800, legSpeedId: 120));
            await pre.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        var run = (await Svc(opts).GetRunsAsync()).Single(r => r.RunId == 1);

        Assert.Equal(new[] { 112 }, run.RunSpeeds.Select(s => s.SpeedId).ToArray());
        Assert.Equal("Regional Home Delivery", run.RunSpeeds[0].Name);
    }

    [Fact]
    public async Task An_opened_run_lists_every_schedule_on_it_with_its_id_and_what_it_is_charged()
    {
        // Spec A4 (no client) / A5 / D5. A retired schedule is hidden even
        // when it still holds a price (#1270); a switched-off one is not.
        var opts = Seed();
        await using (var pre = new DynamicDespatchDbContext(opts))
        {
            pre.BulkRunScheduleHeaders.AddRange(
                Header(800, "BOP 11am"),
                Header(801, "BOP 11am"),
                Header(802, "Old BOP", retired: DateTime.UtcNow),
                Header(803, "TNG leg only"),
                Header(804, "Off BOP", isActive: false));
            pre.TblBulkRunSchedules.AddRange(
                Day(1800, 800, 112), Day(1801, 800, 112, day: 2), Day(1810, 801, 112),
                Day(1820, 803, 112));
            pre.TblBulkScheduleLinehauls.AddRange(
                Leg(1, 1800), Leg(2, 1801), Leg(3, 1810, amount: 9m), Leg(4, 1820, runId: 2, amount: 9m));
            pre.BulkLinehaulRates.AddRange(
                new BulkLinehaulRate { Id = 1, LinehaulRunId = 1, Amount = 18.00m, Active = true },
                new BulkLinehaulRate { Id = 2, LinehaulRunId = 1, ScheduleId = 800, Amount = 37.70m, Active = true },
                new BulkLinehaulRate { Id = 3, LinehaulRunId = 1, ScheduleId = 802, Amount = 12m, Active = true },
                new BulkLinehaulRate { Id = 4, LinehaulRunId = 1, ScheduleId = 804, Amount = 14m, Active = true });
            await pre.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        var svc = Svc(opts);
        var list = await svc.GetRunSchedulesAsync(1);

        Assert.Equal(new[] { 800, 801, 804 }, list.Select(x => x.ScheduleId).OrderBy(x => x).ToArray());
        var own = list.Single(x => x.ScheduleId == 800);
        Assert.Equal(37.70m, own.OwnAmount);
        Assert.Equal(new[] { 1800, 1801 }, own.BulkRunScheduleIds.ToArray());
        Assert.Equal("Regional Home Delivery", own.SpeedName);

        // The run's default beats the leg's own 9.00: the leg figure is used
        // only when no rate row matches.
        var inherits = list.Single(x => x.ScheduleId == 801);
        Assert.Null(inherits.OwnAmount);
        Assert.Equal(18.00m, inherits.InheritedAmount);
        Assert.Equal("runDefault", inherits.InheritedFrom);

        Assert.False(list.Single(x => x.ScheduleId == 804).IsActive);

        var legOnly = Assert.Single(await svc.GetRunSchedulesAsync(2));
        Assert.Equal(9m, legOnly.InheritedAmount);
        Assert.Equal("leg", legOnly.InheritedFrom);
    }

    /// <summary>Client 9196 books 112 with schedules, not 120.</summary>
    private static DbContextOptions<DespatchContext> SeedClientRun(bool ownSpeeds = true)
    {
        var opts = Seed();
        using var db = new DynamicDespatchDbContext(opts);
        if (ownSpeeds)
        {
            db.TblClientAvailableSpeeds.AddRange(
                new TblClientAvailableSpeed { Id = 1, ClientId = 9196, SpeedId = 112, Active = true, UseSchedules = true },
                new TblClientAvailableSpeed { Id = 2, ClientId = 9196, SpeedId = 120, Active = true, UseSchedules = false });
        }
        else
        {
            // UTL_fncJob_GetClientAvailableSpeed: a client with no active
            // rows of its own books at the 'API - Web Integration' template.
            db.TblClientDefaultAvailableSpeeds.AddRange(
                new TblClientDefaultAvailableSpeed { Id = 1, Name = "API - Web Integration", SpeedId = 112, Active = true, UseSchedules = true },
                new TblClientDefaultAvailableSpeed { Id = 2, Name = "Some other template", SpeedId = 120, Active = true, UseSchedules = true });
        }

        db.BulkRunScheduleHeaders.AddRange(
            Header(810, "HAM default"),
            Header(811, "CRECA HAM", isDefault: false),
            Header(812, "TNG default"),
            Header(813, "HAM overnight default"),
            Header(814, "Someone else's HAM", isDefault: false),
            Header(815, "CRECA HAM switched off", isDefault: false));
        db.TblBulkRunSchedules.AddRange(
            Day(1830, 810, 112),
            Day(1831, 811, 112),
            Day(1832, 812, 112, region: 3),
            Day(1833, 813, 120),
            Day(1834, 814, 112),
            Day(1835, 815, 112, region: 3));
        db.TblBulkScheduleLinehauls.AddRange(
            Leg(1, 1830), Leg(2, 1831), Leg(3, 1832), Leg(4, 1833), Leg(5, 1834), Leg(6, 1835));
        db.ScheduleClients.AddRange(Link(811, 9196), Link(815, 9196));
        db.BulkRunScheduleOverrides.Add(new BulkRunScheduleOverride
        {
            OverrideId = 1, ScheduleId = 815, ClientId = 9196,
            Scope = BulkRunScheduleOverride.ScopeSchedule, IsActive = false, CreatedBy = "seed"
        });
        db.BulkLinehaulRates.AddRange(
            new BulkLinehaulRate { Id = 1, LinehaulRunId = 1, ScheduleId = 812, Amount = 20m, Active = true },
            new BulkLinehaulRate { Id = 2, LinehaulRunId = 1, ScheduleId = 811, ClientId = 9196, Amount = 14m, Active = true });
        db.SaveChanges();
        return opts;
    }

    [Fact]
    public async Task With_a_client_picked_only_the_schedules_they_could_book_are_listed()
    {
        // Spec A4, Marcus 9 Dec, lifted from UTL_fncJob_GetClientAvailableBulkRunScheduleAt:
        //   810 default, replaced by their own 811 on the same lane and speed -> out
        //   811 their own custom -> in, with their own price
        //   812 default on another lane at a speed they book -> in, inherits 20
        //   813 default at a speed they cannot book with schedules -> out
        //   814 someone else's custom -> out
        //   815 their custom, switched off for them by an override -> out
        var list = await Svc(SeedClientRun()).GetRunSchedulesAsync(1, 9196);

        Assert.Equal(new[] { 811, 812 }, list.Select(x => x.ScheduleId).OrderBy(x => x).ToArray());
        Assert.Equal(14m, list.Single(x => x.ScheduleId == 811).OwnAmount);

        var inherited = list.Single(x => x.ScheduleId == 812);
        Assert.Null(inherited.OwnAmount);
        Assert.Equal(20m, inherited.InheritedAmount);
        Assert.Equal("schedule", inherited.InheritedFrom);
    }

    [Fact]
    public async Task Schedule_prices_for_a_client_count_only_the_schedules_they_could_book()
    {
        // The run row must agree with the run opened for the same client
        // (see the test above for why each schedule is in or out).
        var opts = SeedClientRun();
        await using (var pre = new DynamicDespatchDbContext(opts))
        {
            pre.BulkLinehaulRates.AddRange(
                new BulkLinehaulRate { Id = 3, LinehaulRunId = 1, ScheduleId = 810, Amount = 5m, Active = true },
                new BulkLinehaulRate { Id = 4, LinehaulRunId = 1, ScheduleId = 813, Amount = 60m, Active = true },
                new BulkLinehaulRate { Id = 5, LinehaulRunId = 1, ScheduleId = 814, Amount = 99m, Active = true },
                new BulkLinehaulRate
                { Id = 6, LinehaulRunId = 1, ScheduleId = 815, ClientId = 9196, Amount = 1m, Active = true },
                // Bookable on run 1, but no leg on run 2: opening run 2 does not list it.
                new BulkLinehaulRate { Id = 7, LinehaulRunId = 2, ScheduleId = 812, Amount = 77m, Active = true });
            await pre.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        var svc = Svc(opts);
        var asClient = (await svc.GetRunsAsync(clientId: 9196)).ToDictionary(r => r.RunId);
        Assert.Equal(2, asClient[1].ScheduleRateCount);   // 811 and 812
        Assert.Equal(14m, asClient[1].ScheduleMinAmount);
        Assert.Equal(20m, asClient[1].ScheduleMaxAmount);
        Assert.Equal(0, asClient[2].ScheduleRateCount);
        Assert.Null(asClient[2].ScheduleMinAmount);
        Assert.Null(asClient[2].ScheduleMaxAmount);
        Assert.Empty(await svc.GetRunSchedulesAsync(2, 9196));
    }

    [Theory]
    [InlineData(false, 2, 90)]
    [InlineData(true, 1, 14)]
    public async Task A_clients_price_on_a_retired_schedule_is_not_counted(bool retired, int count, int max)
    {
        // 816 is this client's own schedule, bookable in every other way.
        var opts = SeedClientRun();
        await using (var pre = new DynamicDespatchDbContext(opts))
        {
            pre.BulkRunScheduleHeaders.Add(Header(816, "CRECA HAM two", isDefault: false,
                retired: retired ? new DateTime(2026, 12, 1) : null));
            pre.TblBulkRunSchedules.Add(Day(1836, 816, 112));
            pre.TblBulkScheduleLinehauls.Add(Leg(7, 1836));
            pre.ScheduleClients.Add(Link(816, 9196));
            pre.BulkLinehaulRates.Add(new BulkLinehaulRate
            { Id = 3, LinehaulRunId = 1, ScheduleId = 816, ClientId = 9196, Amount = 90m, Active = true });
            // Leaves only the client's own prices on the run.
            pre.BulkLinehaulRates.Remove(await pre.BulkLinehaulRates.SingleAsync(
                r => r.Id == 1, TestContext.Current.CancellationToken));
            await pre.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        var svc = Svc(opts);
        var run = (await svc.GetRunsAsync(clientId: 9196)).Single(r => r.RunId == 1);
        Assert.Equal(count, run.ScheduleRateCount);
        Assert.Equal(max, run.ScheduleMaxAmount);
        Assert.Equal(!retired, (await svc.GetRunSchedulesAsync(1, 9196)).Any(s => s.ScheduleId == 816));
    }

    [Fact]
    public async Task Schedule_prices_with_no_client_picked_still_count_every_all_client_price()
    {
        var opts = SeedClientRun();
        await using (var pre = new DynamicDespatchDbContext(opts))
        {
            pre.BulkLinehaulRates.AddRange(
                new BulkLinehaulRate { Id = 3, LinehaulRunId = 1, ScheduleId = 810, Amount = 5m, Active = true },
                new BulkLinehaulRate { Id = 5, LinehaulRunId = 1, ScheduleId = 814, Amount = 99m, Active = true });
            await pre.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        var run = (await Svc(opts).GetRunsAsync()).Single(r => r.RunId == 1);
        Assert.Equal(3, run.ScheduleRateCount);   // 810, 812, 814
        Assert.Equal(5m, run.ScheduleMinAmount);
        Assert.Equal(99m, run.ScheduleMaxAmount);
    }

    [Fact]
    public async Task A_client_with_no_speeds_of_their_own_is_listed_at_the_web_template_speeds()
    {
        var list = await Svc(SeedClientRun(ownSpeeds: false)).GetRunSchedulesAsync(1, 9196);

        // 810 is still replaced by 811; 813 (120) is on a different template.
        Assert.Equal(new[] { 811, 812 }, list.Select(x => x.ScheduleId).OrderBy(x => x).ToArray());
    }

    /// <summary>
    /// Every origin shape the availability function's standard arm offers
    /// (20261210120100 :484-518), plus its zone gate (:520-535). Client 9196
    /// books 112 and the zone-rated 130 with schedules.
    /// </summary>
    private static DbContextOptions<DespatchContext> SeedOriginShapes()
    {
        var opts = Seed();
        using var db = new DynamicDespatchDbContext(opts);
        db.TucJobTypes.Add(new TucJobType { UcjtId = 130, UcjtName = "Zone Rated", ZoneRated = true });
        db.TblClientAvailableSpeeds.AddRange(
            new TblClientAvailableSpeed { Id = 1, ClientId = 9196, SpeedId = 112, Active = true, UseSchedules = true },
            new TblClientAvailableSpeed { Id = 2, ClientId = 9196, SpeedId = 130, Active = true, UseSchedules = true });

        var clientOrigin = Header(821, "CRECA from their own branch", isDefault: false);
        clientOrigin.OriginType = "client";
        clientOrigin.OriginRegionId = 8;
        var clientOriginNoBranch = Header(824, "CRECA client origin, no branch", isDefault: false);
        clientOriginNoBranch.OriginType = "client";
        var direct = Header(822, "TNG direct default");
        direct.OriginType = "direct";
        // OriginType is char(6), so a stored 'depot' reads back as "depot ".
        var paddedDepot = Header(829, "TNG padded depot origin, pickup depot 0");
        paddedDepot.OriginType = "depot ";

        db.BulkRunScheduleHeaders.AddRange(
            Header(820, "CRECA HAM same region", isDefault: false),
            clientOrigin,
            direct,
            Header(823, "TNG depot origin, pickup depot 0"),
            clientOriginNoBranch,
            Header(825, "TNG zone rated, no zones"),
            Header(826, "TNG zone rated, active zone"),
            Header(827, "TNG zone rated, bound postcode"),
            Header(828, "CRECA HAM cross region", isDefault: false),
            paddedDepot);
        db.TblBulkRunSchedules.AddRange(
            Day(1840, 820, 112, region: 4, pickupDepotId: 4),
            Day(1841, 821, 112, region: 4, pickupDepotId: null),
            Day(1842, 822, 112, region: 3, pickupDepotId: null),
            Day(1843, 823, 112, region: 3, pickupDepotId: 0),
            Day(1844, 824, 112, region: 4, pickupDepotId: null),
            Day(1845, 825, 130, region: 3),
            Day(1846, 826, 130, region: 3),
            Day(1847, 827, 130, region: 3),
            Day(1848, 828, 112, region: 4, pickupDepotId: 8),
            Day(1849, 829, 112, region: 3, pickupDepotId: 0));
        db.TblBulkScheduleLinehauls.AddRange(
            Leg(1, 1840), Leg(2, 1841), Leg(3, 1842), Leg(4, 1843), Leg(5, 1844),
            Leg(6, 1845), Leg(7, 1846), Leg(8, 1847), Leg(9, 1848), Leg(10, 1849));
        db.ScheduleClients.AddRange(Link(820, 9196), Link(821, 9196), Link(824, 9196), Link(828, 9196));
        db.BulkZoneSchedules.AddRange(
            new BulkZoneSchedule { Id = 1, ScheduleId = 1846, Zone = 2, Active = true },
            // An inactive zone does not count (zs.Active = 1, :283).
            new BulkZoneSchedule { Id = 2, ScheduleId = 1845, Zone = 2, Active = false });
        db.SchedulePostcodes.Add(new SchedulePostcode
        {
            ScheduleId = 827, ScheduleName = "TNG zone rated, bound postcode", PostCode = 3110,
            CreatedUtc = DateTime.UtcNow, CreatedBy = "seed"
        });
        db.SaveChanges();
        return opts;
    }

    [Fact]
    public async Task A_client_sees_every_origin_shape_the_booking_function_offers()
    {
        // Review F2: the tab mirrored only the function's cross-region arm, so
        // a same-region, client-origin or direct schedule was hidden from the
        // client while the booking page offered it. The function takes a row
        // on EITHER arm; its standard arm (20261210120100 :484-518) has the
        // cross arm's lane joins without fr <> tr, PickupDepotId IS NOT NULL
        // or BookPickup = 1, so with no postcode the union is that arm:
        //   820 same region (pickup depot = delivery depot)  -> in
        //   821 client origin with a branch                  -> in
        //   822 direct origin (dispatched from its Region)   -> in
        //   823 depot origin, PickupDepotId 0 (:486)         -> in
        //   824 client origin, no OriginRegionId (:497)      -> out, matches no origin
        //   825 zone-rated speed, no active zone (:526-528)  -> out for every postcode
        //   826 zone-rated, active zone                      -> in
        //   827 zone-rated, bound postcode (:296-305)        -> in
        //   828 cross region, the shape that already worked  -> in
        //   829 as 823 but OriginType "depot " (char(6) pad) -> in
        var list = await Svc(SeedOriginShapes()).GetRunSchedulesAsync(1, 9196);

        Assert.Equal(
            new[] { 820, 821, 822, 823, 826, 827, 828, 829 },
            list.Select(x => x.ScheduleId).OrderBy(x => x).ToArray());
    }

    [Fact]
    public async Task A_same_region_custom_replaces_the_default_on_its_own_lane_only()
    {
        // The keeper (:618-644) compares lanes by the resolved origin, the
        // BlockDefaults resolution (:575-577): depot origin with no pickup
        // depot is the schedule's own Region. 830 (default, same region HAM)
        // shares 820's lane and speed, so 820 replaces it. 831 (default,
        // TNG to HAM) is a lane no custom of theirs holds, so it stays.
        var opts = SeedOriginShapes();
        await using (var db = new DynamicDespatchDbContext(opts))
        {
            db.BulkRunScheduleHeaders.AddRange(Header(830, "HAM same region default"), Header(831, "TNG HAM default"));
            db.TblBulkRunSchedules.AddRange(
                Day(1850, 830, 112, region: 4, pickupDepotId: null),
                Day(1851, 831, 112, region: 4, pickupDepotId: 3));
            db.TblBulkScheduleLinehauls.AddRange(Leg(20, 1850), Leg(21, 1851));
            await db.SaveChangesAsync();
        }

        var ids = (await Svc(opts).GetRunSchedulesAsync(1, 9196)).Select(x => x.ScheduleId).ToHashSet();

        Assert.Contains(820, ids);
        Assert.DoesNotContain(830, ids);
        Assert.Contains(831, ids);
    }

    /// <summary>
    /// A default (840) and the client's customs (841, 842) on one lane, HAM
    /// to TNG (region 3, pickup depot 8), at one speed. Zones are active
    /// BulkZoneSchedule rows on the day rows; postcodes are tblSchedulePostcode
    /// rows on the custom's header.
    /// </summary>
    private static async Task<HashSet<int>> KeeperListAsync(
        int speedId, int[] defaultZones, int[][] customZones, int? customPostcode = null)
    {
        var opts = SeedOriginShapes();
        await using (var db = new DynamicDespatchDbContext(opts))
        {
            db.BulkRunScheduleHeaders.Add(Header(840, "TNG HAM default"));
            db.TblBulkRunSchedules.Add(Day(1860, 840, speedId, region: 3));
            db.TblBulkScheduleLinehauls.Add(Leg(30, 1860));
            var zoneId = 100;
            foreach (var z in defaultZones)
            {
                db.BulkZoneSchedules.Add(new BulkZoneSchedule { Id = zoneId++, ScheduleId = 1860, Zone = z, Active = true });
            }

            for (var i = 0; i < customZones.Length; i++)
            {
                int header = 841 + i, row = 1861 + i;
                db.BulkRunScheduleHeaders.Add(Header(header, $"CRECA TNG HAM {i}", isDefault: false));
                db.TblBulkRunSchedules.Add(Day(row, header, speedId, region: 3));
                db.TblBulkScheduleLinehauls.Add(Leg(31 + i, row));
                db.ScheduleClients.Add(Link(header, 9196));
                foreach (var z in customZones[i])
                {
                    db.BulkZoneSchedules.Add(new BulkZoneSchedule { Id = zoneId++, ScheduleId = row, Zone = z, Active = true });
                }
            }

            if (customPostcode is { } pc)
            {
                db.SchedulePostcodes.Add(new SchedulePostcode
                {
                    ScheduleId = 841, ScheduleName = "CRECA TNG HAM 0", PostCode = pc,
                    CreatedUtc = DateTime.UtcNow, CreatedBy = "seed"
                });
            }

            await db.SaveChangesAsync();
        }

        return (await Svc(opts).GetRunSchedulesAsync(1, 9196)).Select(x => x.ScheduleId).ToHashSet();
    }

    [Fact]
    public async Task A_default_stays_listed_for_the_zones_the_clients_custom_does_not_cover()
    {
        // REVIEW2 (local NZ run 1, client 1088: defaults 430/433 on zones
        // 1,2,3, customs 421/422/425 on zones 1,2). The function's keeper
        // (20261210120100 :612-644) runs per postcode pair, so for a zone 3
        // postcode the custom is not a candidate (:277-284, :526-528) and the
        // default is still offered there. Hiding it hides a price the
        // booking page charges.
        var ids = await KeeperListAsync(130, defaultZones: [1, 2, 3], customZones: [[1, 2]]);

        Assert.Contains(840, ids);
        Assert.Contains(841, ids);
    }

    [Fact]
    public async Task A_default_is_replaced_when_the_clients_customs_cover_every_zone_it_serves()
    {
        // One custom on 1,2,3, or two customs on 1,2 and 3 together: every
        // postcode the default can serve has a same-speed custom candidate,
        // so the keeper drops the default everywhere.
        Assert.DoesNotContain(840, await KeeperListAsync(130, defaultZones: [1, 2, 3], customZones: [[1, 2, 3]]));
        Assert.DoesNotContain(840, await KeeperListAsync(130, defaultZones: [1, 2, 3], customZones: [[1, 2], [3]]));
    }

    [Fact]
    public async Task A_zone_unlimited_custom_replaces_the_default_on_every_postcode()
    {
        // 112 is not zone rated. A custom with no active zone and no bound
        // postcode is in @ZoneUnlimitedSchedules (:328-337) and passes the
        // gate for every postcode on its lane (:531-533).
        var ids = await KeeperListAsync(112, defaultZones: [1, 2, 3], customZones: [[]]);

        Assert.DoesNotContain(840, ids);
        Assert.Contains(841, ids);
    }

    [Fact]
    public async Task A_custom_bound_to_postcodes_only_does_not_replace_a_zoned_default()
    {
        // A bound postcode admits the custom for that postcode only
        // (:301-306); for every other postcode on the default's zones the
        // default is still offered.
        var ids = await KeeperListAsync(130, defaultZones: [1, 2, 3], customZones: [[]], customPostcode: 3110);

        Assert.Contains(840, ids);
        Assert.Contains(841, ids);
    }

    [Fact]
    public async Task An_unlimited_default_is_not_replaced_by_a_zoned_custom()
    {
        // The unlimited default (no zone, no bound postcode, 112 not zone
        // rated) is in @ZoneUnlimitedSchedules (:328-337) and offered for
        // every postcode on the lane; the custom only for zones 1,2
        // (:277-284). Guards the !Unlimited term in Replaced().
        var ids = await KeeperListAsync(112, defaultZones: [], customZones: [[1, 2]]);

        Assert.Contains(840, ids);
        Assert.Contains(841, ids);
    }

    [Fact]
    public async Task An_unlimited_default_is_replaced_by_an_unlimited_custom()
    {
        var ids = await KeeperListAsync(112, defaultZones: [], customZones: [[]]);

        Assert.DoesNotContain(840, ids);
        Assert.Contains(841, ids);
    }

    [Fact]
    public async Task A_default_bound_postcode_the_custom_does_not_share_keeps_the_default()
    {
        // Default on zone 1 plus bound postcode 3110, custom on zone 1 only.
        // The bound postcode admits the default there whatever its zone
        // (:301-306), so it stays listed. Guards the postcode clause in
        // Replaced().
        var opts = SeedOriginShapes();
        await using (var db = new DynamicDespatchDbContext(opts))
        {
            db.BulkRunScheduleHeaders.Add(Header(840, "TNG HAM default"));
            db.BulkRunScheduleHeaders.Add(Header(841, "CRECA TNG HAM 0", isDefault: false));
            db.TblBulkRunSchedules.Add(Day(1860, 840, 130, region: 3));
            db.TblBulkRunSchedules.Add(Day(1861, 841, 130, region: 3));
            db.TblBulkScheduleLinehauls.Add(Leg(30, 1860));
            db.TblBulkScheduleLinehauls.Add(Leg(31, 1861));
            db.ScheduleClients.Add(Link(841, 9196));
            db.BulkZoneSchedules.Add(new BulkZoneSchedule { Id = 100, ScheduleId = 1860, Zone = 1, Active = true });
            db.BulkZoneSchedules.Add(new BulkZoneSchedule { Id = 101, ScheduleId = 1861, Zone = 1, Active = true });
            db.SchedulePostcodes.Add(new SchedulePostcode
            {
                ScheduleId = 840, ScheduleName = "TNG HAM default", PostCode = 3110,
                CreatedUtc = DateTime.UtcNow, CreatedBy = "seed"
            });
            await db.SaveChangesAsync();
        }

        var ids = (await Svc(opts).GetRunSchedulesAsync(1, 9196)).Select(x => x.ScheduleId).ToHashSet();

        Assert.Contains(840, ids);
        Assert.Contains(841, ids);
    }

    [Fact]
    public async Task The_bootstrap_lists_only_depots_that_carry_a_run()
    {
        // Offering every depot would let an operator pick a pair with nothing
        // behind it and read the empty grid as missing data.
        var opts = Seed();
        var boot = await Svc(opts).GetBootstrapAsync();

        Assert.Equal(new[] { "Auckland" }, boot.FromDepots.Select(d => d.Name).ToArray());
        Assert.Equal(new[] { "Hamilton", "Tauranga" }, boot.ToDepots.Select(d => d.Name).ToArray());
        Assert.Equal(2, boot.Speeds.Count);
    }

    // ─── Nisa 11 Dec: whose schedule is it (L2), who uses the run (L3) ───

    /// <summary>
    /// Run 1 carries: 900 default (with a stray client link), 901 custom for
    /// Credit Card, 902 custom for three clients (one with a blank name, so its
    /// code shows), 903 custom for a client with neither name nor code, 904
    /// custom with no client, and 905 custom with no leg on the run but an
    /// all-client price on it. 906 is a custom for Zeta with only a
    /// client-specific price on run 1, which the no-client drill-down does not
    /// list. Run 2 has one default schedule only.
    /// </summary>
    private static DbContextOptions<DespatchContext> SeedOwners()
    {
        var opts = Seed();
        using var db = new DynamicDespatchDbContext(opts);
        db.TucClients.AddRange(
            new TucClient { UcclId = 501, UcclCode = "ZETA", UcclName = "Zeta Medical" },
            new TucClient { UcclId = 502, UcclCode = "ALPHA", UcclName = "  " },
            new TucClient { UcclId = 503 });
        db.BulkRunScheduleHeaders.AddRange(
            Header(900, "AKL > HAM all clients"),
            Header(901, "AKL > HAM Pre 10am Medical", isDefault: false),
            Header(902, "AKL > HAM Pre 10am Medical", isDefault: false),
            Header(903, "AKL > HAM Pre 8am Medical", isDefault: false),
            Header(904, "AKL > HAM orphan", isDefault: false),
            Header(905, "AKL > HAM priced only", isDefault: false),
            Header(906, "AKL > HAM Zeta price only", isDefault: false),
            Header(910, "AKL > TNG all clients"));
        db.TblBulkRunSchedules.AddRange(
            Day(1900, 900, 112), Day(1901, 901, 112), Day(1902, 902, 112),
            Day(1903, 903, 112), Day(1904, 904, 112), Day(1910, 910, 112, region: 3));
        db.TblBulkScheduleLinehauls.AddRange(
            Leg(90, 1900), Leg(91, 1901), Leg(92, 1902), Leg(93, 1903), Leg(94, 1904),
            Leg(95, 1910, runId: 2));
        db.ScheduleClients.AddRange(
            Link(900, 501),
            Link(901, 9196),
            Link(902, 501), Link(902, 502), Link(902, 9196),
            Link(903, 503),
            Link(905, 501),
            Link(906, 501));
        db.BulkLinehaulRates.AddRange(
            new BulkLinehaulRate { Id = 1, LinehaulRunId = 1, ScheduleId = 905, Amount = 20m, Active = true },
            new BulkLinehaulRate { Id = 2, LinehaulRunId = 1, ScheduleId = 901, Amount = 30m, Active = true },
            new BulkLinehaulRate
            { Id = 3, LinehaulRunId = 1, ScheduleId = 906, ClientId = 501, Amount = 40m, Active = true });
        db.SaveChanges();
        return opts;
    }

    [Fact]
    public async Task A_custom_schedule_in_an_opened_run_names_its_clients_and_a_default_names_none()
    {
        // Customs are named alike across clients on purpose ("AKL > CHCH Pre
        // 10am Medical" for every medical client), so the name alone does not
        // say whose it is. A default is everyone's, so it names nobody, even
        // when a stray link row exists.
        var opts = SeedOwners();
        var list = (await Svc(opts).GetRunSchedulesAsync(1)).ToDictionary(x => x.ScheduleId);

        Assert.Empty(list[900].Clients);
        Assert.Equal(new[] { "Credit Card" }, list[901].Clients.Select(c => c.Name).ToArray());
        Assert.Equal(9196, list[901].Clients[0].ClientId);
        // Sorted by name; a blank name falls back to the code.
        Assert.Equal(
            new[] { "ALPHA", "Credit Card", "Zeta Medical" },
            list[902].Clients.Select(c => c.Name).ToArray());
        // Neither name nor code: the id, so the row is never blank.
        Assert.Equal(new[] { "#503" }, list[903].Clients.Select(c => c.Name).ToArray());
        Assert.Empty(list[904].Clients);
    }

    [Fact]
    public async Task Used_by_lists_the_clients_of_the_customs_and_counts_the_defaults_on_the_run()
    {
        var opts = SeedOwners();
        var runs = (await Svc(opts).GetRunsAsync()).ToDictionary(r => r.RunId);

        // Zeta is on 902 and 905: named once. 906 is not on the run (only a
        // client price), so it adds nothing. 900's stray link is ignored.
        // #503 (no name, no code) sorts after every real name.
        Assert.Equal(
            new[] { "ALPHA", "Credit Card", "Zeta Medical", "#503" },
            runs[1].UsedByClients.ToArray());
        Assert.Equal(1, runs[1].UsedByAllClientCount);
        Assert.Equal(1, runs[1].UsedByNoClientCount);

        Assert.Empty(runs[2].UsedByClients);
        Assert.Equal(1, runs[2].UsedByAllClientCount);
        Assert.Equal(0, runs[2].UsedByNoClientCount);
    }

    [Fact]
    public async Task Used_by_is_the_same_set_the_opened_run_lists_and_leaves_the_price_summary_alone()
    {
        // On live schedules the row and its drill-down must agree, whichever
        // client is being viewed: Used by describes the run, not the viewed
        // client's prices. (Retired / off ones: see the live-only test.)
        var opts = SeedOwners();
        var svc = Svc(opts);
        var listed = await svc.GetRunSchedulesAsync(1);

        foreach (var clientId in new int?[] { null, 9196 })
        {
            var run = (await svc.GetRunsAsync(clientId: clientId)).Single(r => r.RunId == 1);
            Assert.Equal(
                listed.Where(x => !x.IsDefault).SelectMany(x => x.Clients)
                    .DistinctBy(c => c.ClientId)
                    .OrderBy(c => c.Name == $"#{c.ClientId}")
                    .ThenBy(c => c.Name, StringComparer.OrdinalIgnoreCase)
                    .Select(c => c.Name).ToArray(),
                run.UsedByClients.ToArray());
            Assert.Equal(listed.Count(x => x.IsDefault), run.UsedByAllClientCount);
            Assert.Equal(listed.Count(x => !x.IsDefault && x.Clients.Count == 0), run.UsedByNoClientCount);
        }

        // ScheduleRateCount and the range are still the schedule price rows,
        // untouched by who uses the run. Zeta books no speed with schedules
        // here, so the opened run lists none for them and none is counted.
        var asDefault = (await svc.GetRunsAsync()).Single(r => r.RunId == 1);
        Assert.Equal(2, asDefault.ScheduleRateCount);
        Assert.Equal(20m, asDefault.ScheduleMinAmount);
        Assert.Equal(30m, asDefault.ScheduleMaxAmount);
        var asZeta = (await svc.GetRunsAsync(clientId: 501)).Single(r => r.RunId == 1);
        Assert.Empty(await svc.GetRunSchedulesAsync(1, 501));
        Assert.Equal(0, asZeta.ScheduleRateCount);
        Assert.Null(asZeta.ScheduleMaxAmount);
    }

    [Fact]
    public async Task A_run_nothing_uses_has_no_clients_and_no_counts()
    {
        var opts = Seed();
        var run = (await Svc(opts).GetRunsAsync()).Single(r => r.RunId == 2);
        Assert.Empty(run.UsedByClients);
        Assert.Equal(0, run.UsedByAllClientCount);
        Assert.Equal(0, run.UsedByNoClientCount);
    }

    [Fact]
    public async Task Used_by_counts_only_live_schedules_while_the_opened_run_still_lists_off_ones()
    {
        // Kevin 11 Dec (review R1): Used by answers "who uses this run", so a
        // client whose only schedule on the run is retired or switched off is
        // not a user, and a retired default is not an all-client user. The
        // drill-down keeps listing the off ones, tagged, and hides the retired
        // ones (#1270).
        var opts = SeedOwners();
        using (var db = new DynamicDespatchDbContext(opts))
        {
            db.TucClients.AddRange(
                new TucClient { UcclId = 504, UcclCode = "GONE", UcclName = "Retired Only Client" },
                new TucClient { UcclId = 505, UcclCode = "OFF", UcclName = "Switched Off Client" },
                new TucClient { UcclId = 506, UcclCode = "NOHDR", UcclName = "Headerless Client" });
            var retired = new DateTime(2026, 1, 1);
            db.BulkRunScheduleHeaders.AddRange(
                Header(920, "AKL > HAM retired custom", isDefault: false, retired: retired),
                Header(921, "AKL > HAM off custom", isDefault: false, isActive: false),
                Header(922, "AKL > HAM retired default", retired: retired),
                Header(923, "AKL > HAM off default", isActive: false),
                Header(924, "AKL > HAM retired custom, no client", isDefault: false, retired: retired));
            // 925 has a day row and a leg but no header row at all.
            db.TblBulkRunSchedules.AddRange(
                Day(1920, 920, 112), Day(1921, 921, 112), Day(1922, 922, 112),
                Day(1923, 923, 112), Day(1924, 924, 112), Day(1925, 925, 112));
            db.TblBulkScheduleLinehauls.AddRange(
                Leg(120, 1920), Leg(121, 1921), Leg(122, 1922), Leg(123, 1923), Leg(124, 1924), Leg(125, 1925));
            db.ScheduleClients.AddRange(
                Link(920, 504), Link(921, 505),
                // Credit Card is also on live 901: still named through it.
                Link(920, 9196),
                Link(925, 506));
            db.SaveChanges();
        }

        var run = (await Svc(opts).GetRunsAsync()).Single(r => r.RunId == 1);
        // A schedule with no header row is not known to be retired or off,
        // so it counts as a live custom, as before this change.
        Assert.Equal(
            new[] { "ALPHA", "Credit Card", "Headerless Client", "Zeta Medical", "#503" },
            run.UsedByClients.ToArray());
        Assert.Equal(1, run.UsedByAllClientCount);   // 900 only, not 922 / 923
        Assert.Equal(1, run.UsedByNoClientCount);    // 904 only, not 924

        // The drill-down lists and names the off ones, never the retired.
        var list = (await Svc(opts).GetRunSchedulesAsync(1)).ToDictionary(x => x.ScheduleId);
        Assert.DoesNotContain(920, list.Keys);
        Assert.False(list[921].IsActive);
        Assert.Equal(new[] { "Switched Off Client" }, list[921].Clients.Select(c => c.Name).ToArray());
        Assert.DoesNotContain(922, list.Keys);
        Assert.False(list[923].IsActive);
        Assert.DoesNotContain(924, list.Keys);
    }

    [Fact]
    public async Task Schedule_prices_leave_out_retired_schedules_but_keep_off_and_headerless_ones()
    {
        // #1270: with no client picked, the count and range match what the
        // opened run lists.
        var opts = SeedOwners();
        using (var db = new DynamicDespatchDbContext(opts))
        {
            var retired = new DateTime(2026, 1, 1);
            db.BulkRunScheduleHeaders.AddRange(
                Header(930, "retired, priced", isDefault: false, retired: retired),
                Header(931, "off, priced", isDefault: false, isActive: false));
            db.BulkLinehaulRates.AddRange(
                new BulkLinehaulRate { Id = 10, LinehaulRunId = 1, ScheduleId = 930, Amount = 1m, Active = true },
                new BulkLinehaulRate { Id = 11, LinehaulRunId = 1, ScheduleId = 931, Amount = 50m, Active = true },
                // 933 has no header row.
                new BulkLinehaulRate { Id = 12, LinehaulRunId = 1, ScheduleId = 933, Amount = 10m, Active = true },
                // Run 2's only schedule price is on a retired schedule.
                new BulkLinehaulRate { Id = 14, LinehaulRunId = 2, ScheduleId = 930, Amount = 87.64m, Active = true });
            db.SaveChanges();
        }

        // Seeded: 905 at 20, 901 at 30, and 906 at 40 for client 501 only.
        var runs = (await Svc(opts).GetRunsAsync()).ToDictionary(r => r.RunId);
        Assert.Equal(4, runs[1].ScheduleRateCount);
        Assert.Equal(10m, runs[1].ScheduleMinAmount);
        Assert.Equal(50m, runs[1].ScheduleMaxAmount);
        Assert.Equal(0, runs[2].ScheduleRateCount);
        Assert.Null(runs[2].ScheduleMinAmount);
        Assert.Null(runs[2].ScheduleMaxAmount);
    }

    [Fact]
    public async Task A_client_with_no_name_and_no_code_sorts_after_every_real_name()
    {
        // "#36834" sorts before "Acme" as plain text, which put an anonymous
        // id first in Used by on local run 4. A code fallback is a real name.
        var opts = SeedOwners();
        using (var db = new DynamicDespatchDbContext(opts))
        {
            db.TucClients.Add(new TucClient { UcclId = 507, UcclCode = "ACM", UcclName = "Acme" });
            db.BulkRunScheduleHeaders.Add(Header(913, "AKL > TNG Medical", isDefault: false));
            db.TblBulkRunSchedules.Add(Day(1913, 913, 112, region: 3));
            db.TblBulkScheduleLinehauls.Add(Leg(96, 1913, runId: 2));
            // 99999 has no tucClient row at all; 503 has neither name nor code.
            db.ScheduleClients.AddRange(
                Link(913, 99999), Link(913, 503), Link(913, 507), Link(913, 502), Link(913, 9196));
            db.SaveChanges();
        }

        var expected = new[] { "Acme", "ALPHA", "Credit Card", "#503", "#99999" };
        var list = (await Svc(opts).GetRunSchedulesAsync(2)).Single(x => x.ScheduleId == 913);
        Assert.Equal(expected, list.Clients.Select(c => c.Name).ToArray());
        var run = (await Svc(opts).GetRunsAsync()).Single(r => r.RunId == 2);
        Assert.Equal(expected, run.UsedByClients.ToArray());
    }
}
