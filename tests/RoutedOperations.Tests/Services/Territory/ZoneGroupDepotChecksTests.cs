using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.Territory;
using RoutedOperations.Core.Application.Services.Territory;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.Territory;

/// <summary>
/// The read-only checks of UC #1152 / #1153: the depot-change preview (K1),
/// the delivery-leg check (K4) and the zone group health list (K5).
///
/// Each one exists so a user sees a stranded row BEFORE a booking fails or
/// a quote comes out wrong. A preview that under-counts, a leg check that
/// calls an unpriced zone priced, or a health list that misses a broken group
/// would each hide exactly the fault these screens are there to show.
/// </summary>
public class ZoneGroupDepotChecksTests
{
    private const int Akl = 8, Ham = 4, Wlg = 9, Speed = 136;

    private static DbContextOptions<DespatchContext> NewOptions() =>
        new DbContextOptionsBuilder<DespatchContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString(), b => b.EnableNullChecks(false))
            .Options;

    private static IDbContextFactory<DynamicDespatchDbContext> Factory(DbContextOptions<DespatchContext> opts)
    {
        var factory = Substitute.For<IDbContextFactory<DynamicDespatchDbContext>>();
        factory.CreateDbContext().Returns(_ => new DynamicDespatchDbContext(opts));
        factory.CreateDbContextAsync(Arg.Any<CancellationToken>())
            .Returns(_ => Task.FromResult(new DynamicDespatchDbContext(opts)));
        return factory;
    }

    private static TerritoryService Territory(DbContextOptions<DespatchContext> opts)
    {
        var accessor = Substitute.For<IHttpContextAccessor>();
        accessor.HttpContext.Returns(new DefaultHttpContext
        {
            User = new ClaimsPrincipal(new ClaimsIdentity(new List<Claim>
            {
                new("CountryCode", "NZ"),
                new(ClaimTypes.Email, "kevin@urgent.co.nz")
            }))
        });
        return new TerritoryService(Factory(opts), accessor);
    }

    private static ZoneGroupHealthService Health(DbContextOptions<DespatchContext> opts) => new(Factory(opts));

    /// <summary>
    /// Depots 8 Auckland, 4 Hamilton, 9 Wellington. Group 27 on Auckland with
    /// 600 (zone 1) and 610 (zone 2), group 62 on Auckland with 1010 (zone 1).
    /// Every row sits on its group's depot, so the health list starts empty.
    /// </summary>
    private static DbContextOptions<DespatchContext> Seed(Action<DynamicDespatchDbContext> more = null)
    {
        var opts = NewOptions();
        using var db = new DynamicDespatchDbContext(opts);
        db.TblBulkRegions.AddRange(
            new TblBulkRegion { BulkRegionId = Akl, Name = "Auckland", Active = true },
            new TblBulkRegion { BulkRegionId = Ham, Name = "Hamilton", Active = true },
            new TblBulkRegion { BulkRegionId = Wlg, Name = "Wellington", Active = true });
        db.BulkZonePostcodeGroups.AddRange(
            new BulkZonePostcodeGroup { Id = 27, Name = "Chilled Zones", DepotId = Akl },
            new BulkZonePostcodeGroup { Id = 62, Name = "Auckland AH Zones", DepotId = Akl });
        db.BulkZonePostcodes.AddRange(
            new BulkZonePostcode { Id = 1, PostcodeGroupId = 27, Zone = 1, PostCode = 600, Name = "Blockhouse Bay", DepotId = Akl },
            new BulkZonePostcode { Id = 2, PostcodeGroupId = 27, Zone = 2, PostCode = 610, Name = "Avondale", DepotId = Akl },
            new BulkZonePostcode { Id = 3, PostcodeGroupId = 62, Zone = 1, PostCode = 1010, Name = "CBD", DepotId = Akl });
        db.BulkZoneRates.AddRange(
            new BulkZoneRate { Id = 2381, DepotId = Akl, Zone = 1, SpeedId = Speed, Amount = 15.63m, Active = true },
            new BulkZoneRate { Id = 5000, DepotId = Akl, PostcodeGroupId = 27, Zone = 2, SpeedId = Speed, Amount = 55.55m, Active = true },
            new BulkZoneRate { Id = 5001, DepotId = Akl, PostcodeGroupId = 27, Zone = 2, SpeedId = Speed, Amount = 50.00m, Active = false });
        more?.Invoke(db);
        db.SaveChanges();
        return opts;
    }

    private static TblBulkRunSchedule Day(int dayRowId, int scheduleId, string name, int region, int groupId) => new()
    {
        BulkRunScheduleId = dayRowId, ScheduleId = scheduleId, Name = name, DayOfWeek = 1,
        Region = region, PostcodeGroupId = groupId, SpeedId = Speed,
        StartTime = TimeSpan.Parse("08:00"), EndTime = TimeSpan.Parse("17:00"), MaxJobs = 10,
    };

    // ─── K1 preview ────────────────────────────────────────────────────────

    [Fact]
    public async Task The_depot_change_preview_counts_exactly_the_rows_the_move_then_changes()
    {
        // Schedule 100 delivers from Auckland, 101 already from Hamilton, 102
        // from Wellington but only through its detail row (every day masked,
        // so the view hides it). Moving the group to Hamilton leaves 100 and
        // 102 delivering from another depot; the dialog must name both.
        var opts = Seed(db =>
        {
            db.TblBulkRunSchedules.AddRange(
                Day(1, 100, "AKL chilled", Akl, 27),
                Day(2, 101, "HAM chilled", Ham, 27));
            db.BulkRunScheduleHeaders.Add(new BulkRunScheduleHeader { ScheduleId = 102, Name = "WLG chilled" });
            db.BulkRunScheduleDetails.Add(new BulkRunScheduleDetail { ScheduleId = 102, Region = Wlg, PostcodeGroupId = 27, WeekDays = "0000000" });
        });

        var preview = await Territory(opts).GetDepotChangePreviewAsync(27, Ham);

        Assert.Equal(2, preview.PostcodeRows);
        Assert.Equal(2, preview.RateRows); // active and retired group rows; the depot-wide 2381 never moves
        Assert.Equal(
            new[] { (100, "AKL chilled", "Auckland"), (102, "WLG chilled", "Wellington") },
            preview.Schedules.OrderBy(s => s.ScheduleId).Select(s => (s.ScheduleId, s.Name, s.RegionName)));

        await Territory(opts).UpdatePostcodeGroupAsync(27, new PostcodeGroupUpsertRequest { Name = "Chilled Zones", DepotId = Ham });
        await using var after = new DynamicDespatchDbContext(opts);
        Assert.Equal(preview.PostcodeRows, await after.BulkZonePostcodes.CountAsync(p => p.PostcodeGroupId == 27 && p.DepotId == Ham, TestContext.Current.CancellationToken));
        Assert.Equal(preview.RateRows, await after.BulkZoneRates.CountAsync(r => r.PostcodeGroupId == 27 && r.DepotId == Ham, TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task A_preview_or_leg_check_without_a_depot_is_refused_rather_than_answered_for_depot_zero()
    {
        var opts = Seed();
        var preview = await Assert.ThrowsAsync<InvalidOperationException>(() => Territory(opts).GetDepotChangePreviewAsync(27, 0));
        Assert.Contains("depot", preview.Message);
        var leg = await Assert.ThrowsAsync<InvalidOperationException>(() => Health(opts).GetLegCheckAsync(27, 0, Speed));
        Assert.Contains("region", leg.Message);
    }

    // ─── K4 leg check ──────────────────────────────────────────────────────

    [Fact]
    public async Task The_leg_check_counts_only_postcodes_saved_on_the_legs_region_and_names_unpriced_zones()
    {
        // 610 has a second row on Hamilton (a stranded copy). On an Auckland
        // leg both codes book; on a Hamilton leg only 610 does. Zone 1 is
        // priced on Auckland by the depot-wide row and zone 2 by the group's
        // row, so an Auckland leg has no unpriced zone and a Hamilton leg has
        // both.
        var opts = Seed(db => db.BulkZonePostcodes.Add(
            new BulkZonePostcode { Id = 4, PostcodeGroupId = 27, Zone = 2, PostCode = 610, Name = "Avondale", DepotId = Ham }));

        var akl = await Health(opts).GetLegCheckAsync(27, Akl, Speed);
        Assert.Equal((true, 2, 2), (akl.Applicable, akl.PostcodeTotal, akl.PostcodeBookable));
        Assert.Empty(akl.ZonesWithoutRate);

        var ham = await Health(opts).GetLegCheckAsync(27, Ham, Speed);
        Assert.Equal((true, 2, 1), (ham.Applicable, ham.PostcodeTotal, ham.PostcodeBookable));
        Assert.Equal([1, 2], ham.ZonesWithoutRate);
    }

    [Fact]
    public async Task A_zone_priced_only_where_the_rating_function_would_not_read_it_is_reported_unpriced()
    {
        // Group 27 on a Hamilton leg, with Hamilton rows the rating function
        // skips for a default (no client) booking: zone 1 only on a sheet
        // that is not the group's default, and zone 1 and zone 2 at a
        // negative amount. Zone 2 also has a row for one package size, which
        // DOES count: the package size comes from the booking, so that row
        // can price the leg and a "no rate" warning would be false. The
        // default sheet's own zone 1 row is added in a second pass.
        var opts = Seed(db =>
        {
            db.BulkZoneRateSheets.AddRange(
                new BulkZoneRateSheet { Id = 70, PostcodeGroupId = 27, Name = "Default", IsDefault = true, Active = true },
                new BulkZoneRateSheet { Id = 71, PostcodeGroupId = 27, Name = "Event pricing", IsDefault = false, Active = true });
            db.BulkZoneRates.AddRange(
                new BulkZoneRate { Id = 6000, DepotId = Ham, PostcodeGroupId = 27, Zone = 1, SpeedId = Speed, Amount = 20m, Active = true, SheetId = 71 },
                new BulkZoneRate { Id = 6001, DepotId = Ham, PostcodeGroupId = 27, Zone = 2, SpeedId = Speed, Amount = 30m, Active = true, StockSizeId = 5 },
                new BulkZoneRate { Id = 6002, DepotId = Ham, PostcodeGroupId = 27, Zone = 1, SpeedId = Speed, Amount = -1m, Active = true },
                new BulkZoneRate { Id = 6003, DepotId = Ham, PostcodeGroupId = 27, Zone = 2, SpeedId = Speed, Amount = -1m, Active = true });
        });

        var before = await Health(opts).GetLegCheckAsync(27, Ham, Speed);
        Assert.Equal([1], before.ZonesWithoutRate);

        await using (var db = new DynamicDespatchDbContext(opts))
        {
            db.BulkZoneRates.Add(new BulkZoneRate { Id = 6004, DepotId = Ham, PostcodeGroupId = 27, Zone = 1, SpeedId = Speed, Amount = 25m, Active = true, SheetId = 70 });
            await db.SaveChangesAsync(TestContext.Current.CancellationToken);
        }
        var after = await Health(opts).GetLegCheckAsync(27, Ham, Speed);
        Assert.Empty(after.ZonesWithoutRate);
    }

    // ─── K5 health list ────────────────────────────────────────────────────

    [Fact]
    public async Task The_health_list_is_empty_when_every_row_and_schedule_is_on_its_groups_depot()
    {
        var opts = Seed(db => db.TblBulkRunSchedules.Add(Day(1, 100, "AKL chilled", Akl, 27)));
        Assert.Empty(await Health(opts).GetHealthAsync());
    }

    [Fact]
    public async Task The_health_list_names_a_broken_group_once_with_a_count_for_each_appendix_check()
    {
        // Group 27 broken four ways (appendix A-D); group 62 healthy.
        //  A: 600 also saved on Hamilton, and 610 on no depot at all.
        //  B: one active group rate on Hamilton (counted); a retired one on
        //     Hamilton (not counted, the rating function never reads it).
        //  C: schedule 100 on Wellington through the view, schedule 102 on
        //     Hamilton only through its detail row, schedule 101 on Auckland
        //     (fine). Two schedules, however many day rows they have.
        //  D: 600 listed twice in the group (A's extra row is the duplicate).
        var opts = Seed(db =>
        {
            db.BulkZonePostcodes.AddRange(
                new BulkZonePostcode { Id = 10, PostcodeGroupId = 27, Zone = 1, PostCode = 600, Name = "Blockhouse Bay", DepotId = Ham },
                new BulkZonePostcode { Id = 11, PostcodeGroupId = 27, Zone = 3, PostCode = 620, Name = "Mt Albert", DepotId = null });
            db.BulkZoneRates.AddRange(
                new BulkZoneRate { Id = 7000, DepotId = Ham, PostcodeGroupId = 27, Zone = 1, SpeedId = Speed, Amount = 9m, Active = true },
                new BulkZoneRate { Id = 7001, DepotId = Ham, PostcodeGroupId = 27, Zone = 2, SpeedId = Speed, Amount = 9m, Active = false });
            db.TblBulkRunSchedules.AddRange(
                Day(1, 100, "WLG chilled", Wlg, 27),
                Day(2, 100, "WLG chilled", Wlg, 27),
                Day(3, 101, "AKL chilled", Akl, 27));
            db.BulkRunScheduleHeaders.Add(new BulkRunScheduleHeader { ScheduleId = 102, Name = "HAM chilled" });
            db.BulkRunScheduleDetails.Add(new BulkRunScheduleDetail { ScheduleId = 102, Region = Ham, PostcodeGroupId = 27, WeekDays = "0000000" });
        });

        var list = await Health(opts).GetHealthAsync();

        var h = Assert.Single(list);
        Assert.Equal(27, h.PostcodeGroupId);
        Assert.Equal(2, h.PostcodeRowsOffDepot);
        Assert.Equal(1, h.RateRowsOffDepot);
        Assert.Equal(2, h.SchedulesOnOtherRegion);
        Assert.Equal(1, h.DuplicatePostcodes);
    }
}
