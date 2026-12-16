using System.Data.Common;
using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using RoutedOperations.API.Controllers;
using RoutedOperations.Core.Application.Services.Territory;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.Territory;

/// <summary>
/// The schedule collapse moves a converted schedule's PostcodeGroupId and
/// PickupPostcodeGroupId onto tblBulkRunScheduleDetail and sets the day-row
/// copies to NULL. Reading the day table directly therefore loses a schedule
/// the moment it converts: on local NZ, converting 1,702 schedules took the
/// Zones screen from 1,391 schedule-to-group links to 285, and an operator
/// reading a group as unused may go on to change or delete it.
///
/// These run on SQLite, not InMemory, because the rule under test is a join.
/// InMemory treats the view entity as an unrelated store, so seeding a day row
/// and a detail row there proves nothing about how they combine.
/// </summary>
public class PostcodeGroupEffectiveScheduleTests : IDisposable
{
    private const int GroupA = 7;
    private const int GroupB = 8;

    private readonly DbContextOptions<DespatchContext> _options;
    private readonly DbConnection _connection;

    public PostcodeGroupEffectiveScheduleTests()
    {
        (_options, _connection) = CockpitTestHarness.NewSqliteOptions();
        using var db = new DynamicDespatchDbContext(_options);
        // The harness view is a bare SELECT * over the day table. This one
        // repeats the parts of 20261009177000 the Zones screen depends on: the
        // COALESCE, detail first, and the weekday mask. It is a copy of the
        // rule, kept honest by comparing it with the real view on local NZ.
        db.Database.ExecuteSqlRaw("DROP VIEW tblBulkRunSchedule;");
        db.Database.ExecuteSqlRaw("""
            CREATE VIEW tblBulkRunSchedule AS
            SELECT d.BulkRunScheduleId, d.ScheduleId, d.DayOfWeek,
                   h.Name AS Name,
                   COALESCE(x.PostcodeGroupId, d.PostcodeGroupId) AS PostcodeGroupId,
                   COALESCE(x.PickupPostcodeGroupId, d.PickupPostcodeGroupId) AS PickupPostcodeGroupId,
                   COALESCE(x.BookPickup, d.BookPickup) AS BookPickup
            FROM tblBulkRunScheduleDay d
            INNER JOIN tblBulkRunScheduleHeader h ON h.ScheduleId = d.ScheduleId
            LEFT JOIN tblBulkRunScheduleDetail x ON x.ScheduleId = d.ScheduleId
            WHERE x.ScheduleId IS NULL
               OR SUBSTR(x.WeekDays, d.DayOfWeek, 1) = '1';
            """);
        db.BulkZonePostcodeGroups.AddRange(
            new BulkZonePostcodeGroup { Id = GroupA, Name = "Group A" },
            new BulkZonePostcodeGroup { Id = GroupB, Name = "Group B" });
        db.SaveChanges();
    }

    public void Dispose() => _connection.Dispose();

    private TerritoryService Svc(string countryCode = "NZ")
    {
        var accessor = Substitute.For<IHttpContextAccessor>();
        var ctx = new DefaultHttpContext
        {
            User = new ClaimsPrincipal(new ClaimsIdentity(new List<Claim>
            {
                new("CountryCode", countryCode),
                new("CurrentTenantID", "1")
            }))
        };
        accessor.HttpContext.Returns(ctx);
        return new TerritoryService(CockpitTestHarness.Factory(_options), accessor);
    }

    private void SeedOldShape(int scheduleId, int? delivery, int? pickup, params short[] days)
    {
        using var db = new DynamicDespatchDbContext(_options);
        db.BulkRunScheduleHeaders.Add(Header(scheduleId));
        foreach (var day in days)
            db.TblBulkRunScheduleDays.Add(new TblBulkRunScheduleDay
            {
                ScheduleId = scheduleId,
                DayOfWeek = day,
                Name = $"S{scheduleId}",
                PostcodeGroupId = delivery,
                PickupPostcodeGroupId = pickup
            });
        db.SaveChanges();
    }

    /// <summary>A converted schedule: a key row per day, the payload on one
    /// detail row. <paramref name="keyRowDays"/> can include days the mask has
    /// switched off, because key rows are never deleted.</summary>
    private void SeedConverted(
        int scheduleId, string weekDays, int? delivery, int? pickup, params short[] keyRowDays)
    {
        using var db = new DynamicDespatchDbContext(_options);
        db.BulkRunScheduleHeaders.Add(Header(scheduleId));
        foreach (var day in keyRowDays)
            db.TblBulkRunScheduleDays.Add(new TblBulkRunScheduleDay
            {
                ScheduleId = scheduleId,
                DayOfWeek = day,
                Name = $"S{scheduleId}"
            });
        db.BulkRunScheduleDetails.Add(new BulkRunScheduleDetail
        {
            ScheduleId = scheduleId,
            WeekDays = weekDays,
            CutoffDayUnit = "W",
            OccurrencesAhead = 1,
            CreatedUtc = DateTime.UtcNow,
            CreatedBy = "test",
            PostcodeGroupId = delivery,
            PickupPostcodeGroupId = pickup
        });
        db.SaveChanges();
    }

    private static BulkRunScheduleHeader Header(int scheduleId) => new()
    {
        ScheduleId = scheduleId,
        Name = $"Schedule {scheduleId}",
        CreatedUtc = DateTime.UtcNow,
        CreatedBy = "test",
        OriginType = "depot"
    };

    private async Task<(int Delivery, int Pickup)> CountsFor(int groupId)
    {
        var row = (await Svc().GetPostcodeGroupsAsync()).Single(g => g.Id == groupId);
        return (row.DeliveryScheduleCount, row.PickupScheduleCount);
    }

    [Fact]
    public async Task An_unconverted_schedule_still_counts_from_its_day_rows()
    {
        // Most schedules stay in the old shape until touched, and a schedule
        // that refuses to convert stays there for good.
        SeedOldShape(1, delivery: GroupA, pickup: GroupB, 1, 2, 3);

        Assert.Equal((1, 0), await CountsFor(GroupA));
        Assert.Equal((0, 1), await CountsFor(GroupB));

        var schedule = Assert.Single((await Svc().GetPostcodeGroupDetailAsync(GroupA)).Schedules);
        Assert.True(schedule.UsedForDelivery);
        Assert.False(schedule.UsedForPickup);
        Assert.Equal(3, schedule.DayCount);
    }

    [Fact]
    public async Task A_converted_schedule_counts_from_its_detail_row()
    {
        // The regression itself: every day column is NULL here, so a read of
        // the day table reports this group as having no schedules.
        SeedConverted(2, "1111100", delivery: GroupA, pickup: null, 1, 2, 3, 4, 5);

        Assert.Equal((1, 0), await CountsFor(GroupA));

        var schedule = Assert.Single((await Svc().GetPostcodeGroupDetailAsync(GroupA)).Schedules);
        Assert.Equal(2, schedule.ScheduleId);
        Assert.Equal("Schedule 2", schedule.Name);
        Assert.True(schedule.UsedForDelivery);
        Assert.False(schedule.UsedForPickup);
        Assert.Equal(5, schedule.DayCount);
    }

    [Fact]
    public async Task A_converted_schedule_counts_on_the_pickup_side()
    {
        SeedConverted(3, "1111100", delivery: null, pickup: GroupB, 1, 2, 3, 4, 5);

        Assert.Equal((0, 1), await CountsFor(GroupB));

        var schedule = Assert.Single((await Svc().GetPostcodeGroupDetailAsync(GroupB)).Schedules);
        Assert.False(schedule.UsedForDelivery);
        Assert.True(schedule.UsedForPickup);
    }

    [Fact]
    public async Task A_masked_day_is_not_in_the_day_count()
    {
        // Un-ticking a weekday clears its mask bit and keeps its key row,
        // because other tables hold that row's id. Five rows, three running.
        SeedConverted(4, "1110000", delivery: GroupA, pickup: null, 1, 2, 3, 4, 5);

        var schedule = Assert.Single((await Svc().GetPostcodeGroupDetailAsync(GroupA)).Schedules);
        Assert.Equal(3, schedule.DayCount);
        Assert.Equal((1, 0), await CountsFor(GroupA));
    }

    [Fact]
    public async Task A_mixed_set_counts_each_schedule_once_under_its_own_group()
    {
        // The state every tenant is in during the rollout. The first schedule
        // has more day rows than the others so a row count cannot pass.
        SeedOldShape(10, delivery: GroupA, pickup: null, 1, 2, 3, 4);
        SeedConverted(11, "1111100", delivery: GroupA, pickup: GroupB, 1, 2, 3, 4, 5);
        SeedConverted(12, "0000011", delivery: GroupB, pickup: GroupA, 6, 7);

        Assert.Equal((2, 1), await CountsFor(GroupA));
        Assert.Equal((1, 1), await CountsFor(GroupB));

        var detail = await Svc().GetPostcodeGroupDetailAsync(GroupA);
        Assert.Equal([10, 11, 12], detail.Schedules.Select(s => s.ScheduleId).OrderBy(id => id));
        Assert.Equal(4, detail.Schedules.Single(s => s.ScheduleId == 10).DayCount);
        Assert.True(detail.Schedules.Single(s => s.ScheduleId == 12).UsedForPickup);
        Assert.False(detail.Schedules.Single(s => s.ScheduleId == 12).UsedForDelivery);
    }

    [Fact]
    public async Task A_detail_value_beats_a_stale_day_row_value()
    {
        // Conversion clears the day rows, so this should not occur, but the
        // view reads the detail row first and this screen has to agree with
        // what booking sees through that same view.
        SeedConverted(20, "1000000", delivery: GroupA, pickup: null, 1);
        await using (var db = new DynamicDespatchDbContext(_options))
        {
            var row = await db.TblBulkRunScheduleDays.SingleAsync(d => d.ScheduleId == 20, TestContext.Current.CancellationToken);
            row.PostcodeGroupId = GroupB;
            await db.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        Assert.Equal((1, 0), await CountsFor(GroupA));
        Assert.Equal((0, 0), await CountsFor(GroupB));
    }

    [Fact]
    public async Task A_retired_schedule_is_not_counted()
    {
        // UC #1208 (D6): retired schedules are left out of the panel and the
        // counts. This test used to pin the opposite, pending that decision.
        // The delete guard still counts them (see the delete tests below).
        SeedConverted(30, "1000000", delivery: GroupA, pickup: null, 1);
        SeedOldShape(31, delivery: GroupA, pickup: null, 1);
        await using (var db = new DynamicDespatchDbContext(_options))
        {
            await db.BulkRunScheduleHeaders
                .Where(h => h.ScheduleId == 30 || h.ScheduleId == 31)
                .ExecuteUpdateAsync(u => u.SetProperty(h => h.RetiredUtc, DateTime.UtcNow), TestContext.Current.CancellationToken);
        }

        Assert.Equal((0, 0), await CountsFor(GroupA));
        Assert.Empty((await Svc().GetPostcodeGroupDetailAsync(GroupA)).Schedules);
    }

    private async Task<bool> GroupExists(int groupId)
    {
        await using var db = new DynamicDespatchDbContext(_options);
        return await db.BulkZonePostcodeGroups.AnyAsync(g => g.Id == groupId);
    }

    /// <summary>Asserts the delete was refused with the operator-facing message
    /// and left the group in place, so nothing is left pointing at a missing group.</summary>
    private async Task AssertDeleteRefused(int groupId, string expectedMessage)
    {
        var ex = await Assert.ThrowsAsync<InvalidOperationException>(
            () => Svc().DeletePostcodeGroupAsync(groupId));
        Assert.Equal(expectedMessage, ex.Message);
        Assert.True(await GroupExists(groupId));
    }

    [Fact]
    public async Task Delete_is_refused_for_a_group_on_an_unconverted_schedule()
    {
        // Three day rows, one schedule: the count is schedules, not rows.
        SeedOldShape(40, delivery: GroupA, pickup: null, 1, 2, 3);

        await AssertDeleteRefused(GroupA,
            "This postcode group is used by 1 schedule (Schedule 40). Remove it from those schedules first.");
    }

    [Fact]
    public async Task Delete_is_refused_for_a_group_held_only_on_a_detail_row()
    {
        // The gap this check closes. The day columns are NULL and the detail
        // table has no FK to the group, so the database would allow this delete.
        SeedConverted(41, "1111100", delivery: GroupA, pickup: null, 1, 2, 3, 4, 5);
        await using (var db = new DynamicDespatchDbContext(_options))
            Assert.True(await db.TblBulkRunScheduleDays
                .Where(d => d.ScheduleId == 41)
                .AllAsync(d => d.PostcodeGroupId == null && d.PickupPostcodeGroupId == null, TestContext.Current.CancellationToken));

        await AssertDeleteRefused(GroupA,
            "This postcode group is used by 1 schedule (Schedule 41). Remove it from those schedules first.");
    }

    [Fact]
    public async Task Delete_is_refused_for_a_group_on_a_schedule_with_every_day_masked()
    {
        // The view hides masked days, so an all-zero mask makes the schedule
        // invisible there. The detail row still points at the group.
        SeedConverted(44, "0000000", delivery: GroupA, pickup: null, 1, 2);

        await AssertDeleteRefused(GroupA,
            "This postcode group is used by 1 schedule (Schedule 44). Remove it from those schedules first.");
    }

    [Fact]
    public async Task Delete_is_refused_for_a_group_used_only_for_pickup()
    {
        // Pickup group columns never had an FK, on either shape.
        SeedOldShape(42, delivery: null, pickup: GroupA, 1);
        SeedConverted(43, "1000000", delivery: null, pickup: GroupB, 1);

        await AssertDeleteRefused(GroupA,
            "This postcode group is used by 1 schedule (Schedule 42). Remove it from those schedules first.");
        await AssertDeleteRefused(GroupB,
            "This postcode group is used by 1 schedule (Schedule 43). Remove it from those schedules first.");
    }

    [Fact]
    public async Task Delete_is_refused_for_a_group_on_a_retired_schedule()
    {
        // The FK this replaces did not care about retirement, and a retired
        // schedule still has to resolve its group for history.
        SeedConverted(44, "1000000", delivery: GroupA, pickup: null, 1);
        await using (var db = new DynamicDespatchDbContext(_options))
        {
            await db.BulkRunScheduleHeaders
                .Where(h => h.ScheduleId == 44)
                .ExecuteUpdateAsync(u => u.SetProperty(h => h.RetiredUtc, DateTime.UtcNow), TestContext.Current.CancellationToken);
        }

        await AssertDeleteRefused(GroupA,
            "This postcode group is used by 1 schedule (Schedule 44). Remove it from those schedules first.");
    }

    [Fact]
    public async Task Delete_removes_a_group_no_schedule_uses()
    {
        // GroupB's schedule must not stop GroupA being deleted, and vice versa.
        SeedOldShape(45, delivery: GroupB, pickup: null, 1);

        await Svc().DeletePostcodeGroupAsync(GroupA);

        Assert.False(await GroupExists(GroupA));
        Assert.True(await GroupExists(GroupB));
    }

    // UC #1207. Every real group has members and, since 20261030150000, a
    // Default rate sheet, all FK'd to the group with NO ACTION. Deleting only
    // the group row hit SQL 547 on every unused group on Urgent prod (HTTP 500).
    // D1: the members and the empty sheets go with the group, as legacy's
    // confirm promised ("This will also delete all postcodes associated with
    // this group"). The harness runs with SQLite FKs off, so the rows being
    // gone is asserted directly rather than relying on a constraint error.

    private void SeedMembers(int groupId, int zone, params int[] postcodes)
    {
        using var db = new DynamicDespatchDbContext(_options);
        foreach (var pc in postcodes)
            db.BulkZonePostcodes.Add(new BulkZonePostcode
            {
                Created = DateTime.UtcNow, Zone = zone, PostCode = pc, Name = $"PC{pc}", PostcodeGroupId = groupId
            });
        db.SaveChanges();
    }

    private int SeedSheet(int groupId, string name = "Default")
    {
        using var db = new DynamicDespatchDbContext(_options);
        var sheet = new BulkZoneRateSheet { PostcodeGroupId = groupId, Name = name, IsDefault = name == "Default" };
        db.BulkZoneRateSheets.Add(sheet);
        db.SaveChanges();
        return sheet.Id;
    }

    private async Task<(int Members, int ZoneZips, int Sheets)> Children(int groupId)
    {
        await using var db = new DynamicDespatchDbContext(_options);
        return (
            await db.BulkZonePostcodes.CountAsync(p => p.PostcodeGroupId == groupId),
            await db.ZoneZips.CountAsync(z => z.ZoneZipGroupId == groupId),
            await db.BulkZoneRateSheets.CountAsync(s => s.PostcodeGroupId == groupId));
    }

    [Fact]
    public async Task Delete_removes_an_unused_groups_postcodes_and_empty_rate_sheet()
    {
        SeedMembers(GroupA, 2, 3432, 3434);
        SeedSheet(GroupA);
        // GroupB's members and sheet are not GroupA's and must survive.
        SeedMembers(GroupB, 1, 3200);
        SeedSheet(GroupB);

        await Svc().DeletePostcodeGroupAsync(GroupA);

        Assert.False(await GroupExists(GroupA));
        Assert.Equal((0, 0, 0), await Children(GroupA));
        Assert.True(await GroupExists(GroupB));
        Assert.Equal((1, 0, 1), await Children(GroupB));
    }

    [Fact]
    public async Task Delete_on_a_US_tenant_removes_the_groups_ZoneZip_members()
    {
        // US groups hold their members in ZoneZip (FK_ZoneZip_BulkZonePostcodeGroup).
        await using (var db = new DynamicDespatchDbContext(_options))
        {
            db.ZoneZips.AddRange(
                new ZoneZip { Zip = "10001", ZoneNumber = 1, ZoneZipGroupId = GroupA },
                new ZoneZip { Zip = "10002", ZoneNumber = 1, ZoneZipGroupId = GroupA },
                new ZoneZip { Zip = "20001", ZoneNumber = 1, ZoneZipGroupId = GroupB });
            await db.SaveChangesAsync(TestContext.Current.CancellationToken);
        }
        SeedSheet(GroupA);

        await Svc("US").DeletePostcodeGroupAsync(GroupA);

        Assert.False(await GroupExists(GroupA));
        Assert.Equal((0, 0, 0), await Children(GroupA));
        Assert.Equal((0, 1, 0), await Children(GroupB));
    }

    // D2: prices, client sheet assignments and polygon bindings are refused,
    // not cascaded, because deleting them loses pricing or a drawn binding.

    [Fact]
    public async Task Delete_is_refused_while_the_group_has_zone_prices()
    {
        SeedMembers(GroupA, 2, 3432);
        var sheet = SeedSheet(GroupA);
        await using (var db = new DynamicDespatchDbContext(_options))
        {
            db.BulkZoneRates.AddRange(
                new BulkZoneRate { Created = DateTime.UtcNow, Zone = 2, PostcodeGroupId = GroupA, SheetId = sheet, Amount = 10m },
                new BulkZoneRate { Created = DateTime.UtcNow, Zone = 3, PostcodeGroupId = GroupA, SheetId = sheet, Amount = 12m });
            await db.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        await AssertDeleteRefused(GroupA,
            "This postcode group still has 2 zone prices. Remove them first.");
        Assert.Equal((1, 0, 1), await Children(GroupA));
    }

    [Fact]
    public async Task Delete_is_refused_while_a_rate_on_the_groups_sheet_has_no_group_id()
    {
        // Review F7: BulkZoneRate_Sheet FKs the rate to the sheet, and the
        // sheet is deleted with the group, so a rate carrying only SheetId
        // must refuse too.
        var sheet = SeedSheet(GroupA);
        await using (var db = new DynamicDespatchDbContext(_options))
        {
            db.BulkZoneRates.Add(new BulkZoneRate { Created = DateTime.UtcNow, Zone = 2, PostcodeGroupId = null, SheetId = sheet, Amount = 10m });
            await db.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        await AssertDeleteRefused(GroupA,
            "This postcode group still has 1 zone price. Remove it first.");
        Assert.Equal((0, 0, 1), await Children(GroupA));
    }

    [Fact]
    public async Task Delete_is_refused_while_a_rate_sheet_of_the_group_has_clients()
    {
        var sheet = SeedSheet(GroupA, "Special");
        await using (var db = new DynamicDespatchDbContext(_options))
        {
            db.BulkZoneRateSheetClients.Add(new BulkZoneRateSheetClient { ClientId = 501, PostcodeGroupId = GroupA, SheetId = sheet });
            await db.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        await AssertDeleteRefused(GroupA,
            "This postcode group still has a rate sheet assigned to 1 client. Remove that assignment first.");
        Assert.Equal((0, 0, 1), await Children(GroupA));
    }

    [Fact]
    public async Task Delete_is_refused_while_a_polygon_is_bound_to_the_group()
    {
        SeedMembers(GroupA, 2, 3432);
        await using (var db = new DynamicDespatchDbContext(_options))
        {
            db.BulkRunPolygons.Add(new BulkRunPolygon
            {
                PolygonId = 900, Name = "P900", CreatedBy = "test", CreatedUtc = DateTime.UtcNow
            });
            db.BulkZonePolygons.Add(new BulkZonePolygon
            {
                PostcodeGroupId = GroupA, Zone = 2, PolygonId = 900, CreatedUtc = DateTime.UtcNow, CreatedBy = "test"
            });
            await db.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        await AssertDeleteRefused(GroupA,
            "This postcode group is still bound to polygon \"P900\". Unbind it first.");
        Assert.Equal((1, 0, 0), await Children(GroupA));
    }

    [Fact]
    public async Task Delete_is_refused_while_a_polygon_carries_the_group_as_its_zone_binding()
    {
        // tblBulkRunPolygon.PostcodeGroupId (FK_tblBulkRunPolygon_PostcodeGroup,
        // migration 20260824170000). An inactive polygon still holds the FK.
        await using (var db = new DynamicDespatchDbContext(_options))
        {
            db.BulkRunPolygons.Add(new BulkRunPolygon
            {
                PolygonId = 901, Name = "P901", CreatedBy = "test", CreatedUtc = DateTime.UtcNow,
                PostcodeGroupId = GroupA, Active = false
            });
            await db.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        // Review F3: the modal lists active bindings only, so the refusal
        // must say this one is inactive or the operator sees nothing to unbind.
        await AssertDeleteRefused(GroupA,
            "This postcode group is still bound to an inactive polygon binding (\"P901\"). Unbind it first.");
    }

    [Fact]
    public async Task Refused_delete_names_active_polygons_first_and_marks_inactive_zone_bindings()
    {
        // Review F3: an inactive BulkZonePolygon row on an active shape is
        // hidden by the modal (zp.Active && p.Active) but still holds the FK.
        await using (var db = new DynamicDespatchDbContext(_options))
        {
            db.BulkRunPolygons.AddRange(
                new BulkRunPolygon { PolygonId = 910, Name = "Zeta", CreatedBy = "test", CreatedUtc = DateTime.UtcNow },
                new BulkRunPolygon { PolygonId = 911, Name = "Alpha", CreatedBy = "test", CreatedUtc = DateTime.UtcNow });
            db.BulkZonePolygons.AddRange(
                new BulkZonePolygon { PostcodeGroupId = GroupA, Zone = 1, PolygonId = 910, CreatedUtc = DateTime.UtcNow, CreatedBy = "test" },
                new BulkZonePolygon { PostcodeGroupId = GroupA, Zone = 2, PolygonId = 911, Active = false, CreatedUtc = DateTime.UtcNow, CreatedBy = "test" });
            await db.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        await AssertDeleteRefused(GroupA,
            "This postcode group is still bound to polygon \"Zeta\", an inactive polygon binding (\"Alpha\"). Unbind them first.");
    }

    [Fact]
    public async Task Delete_is_refused_while_a_client_override_uses_the_group()
    {
        // Review F4: tblBulkRunScheduleOverride.ZoneGroupId has no FK, and
        // fnScheduleForClient resolves it as a postcode group id, so a delete
        // would leave the override pointing at a group that no longer exists.
        SeedMembers(GroupA, 2, 3432);
        await using (var db = new DynamicDespatchDbContext(_options))
        {
            db.BulkRunScheduleHeaders.Add(Header(48));
            db.BulkRunScheduleOverrides.Add(new BulkRunScheduleOverride
            {
                ScheduleId = 48, ClientId = 501, Scope = BulkRunScheduleOverride.ScopeDelivery,
                ZoneGroupId = GroupA, CreatedUtc = DateTime.UtcNow, CreatedBy = "test"
            });
            await db.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        await AssertDeleteRefused(GroupA,
            "This postcode group is still used by 1 client override on schedule \"Schedule 48\". Remove it from that override first.");
        Assert.Equal((1, 0, 0), await Children(GroupA));
    }

    [Fact]
    public async Task Schedule_refusal_still_wins_and_deletes_nothing()
    {
        SeedOldShape(46, delivery: GroupA, pickup: null, 1);
        SeedMembers(GroupA, 2, 3432);
        SeedSheet(GroupA);

        await AssertDeleteRefused(GroupA,
            "This postcode group is used by 1 schedule (Schedule 46). Remove it from those schedules first.");
        Assert.Equal((1, 0, 1), await Children(GroupA));
    }

    /// <summary>Fails the group-row SaveChanges the way SQL 547 does, after
    /// the member and sheet deletes have already run.</summary>
    private sealed class GroupDeleteFails(Exception inner) : SaveChangesInterceptor
    {
        public override ValueTask<InterceptionResult<int>> SavingChangesAsync(
            DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default) =>
            throw new DbUpdateException("An error occurred while saving the entity changes.", inner);
    }

    private TerritoryController ControllerFailingWith(Exception inner)
    {
        var opts = new DbContextOptionsBuilder<DespatchContext>(_options).AddInterceptors(new GroupDeleteFails(inner)).Options;
        var accessor = Substitute.For<IHttpContextAccessor>();
        accessor.HttpContext.Returns(new DefaultHttpContext
        {
            User = new ClaimsPrincipal(new ClaimsIdentity([new Claim("CountryCode", "NZ")]))
        });
        var svc = new TerritoryService(CockpitTestHarness.Factory(opts), accessor);
        return new TerritoryController(svc, new PolygonBindingService(CockpitTestHarness.Factory(opts)));
    }

    private static string Message(IActionResult result)
    {
        var body = Assert.IsType<BadRequestObjectResult>(result).Value!;
        Assert.IsType<Guid>(body.GetType().GetProperty("messageId")?.GetValue(body));
        return (string)body.GetType().GetProperty("message")!.GetValue(body)!;
    }

    [Fact]
    public async Task An_FK_conflict_on_delete_tells_the_operator_other_records_use_the_item()
    {
        var ctl = ControllerFailingWith(RouteViewer.RouteViewerRunCourierRejectTests.MakeSqlException(547,
            "The DELETE statement conflicted with the REFERENCE constraint \"FK_Something_Group\"."));

        var message = Message(await ctl.DeletePostcodeGroup(GroupA));

        Assert.Equal("Nothing was deleted. Other records still use this item; quote the reference to support.", message);
    }

    [Fact]
    public async Task A_non_FK_database_error_on_delete_does_not_blame_other_records()
    {
        // Review F2: a missing grant (229) was reported as "Other records still
        // use this item", which sends the operator looking for records that do
        // not exist. Only 547 is an FK conflict.
        var ctl = ControllerFailingWith(RouteViewer.RouteViewerRunCourierRejectTests.MakeSqlException(229,
            "The SELECT permission was denied on the object 'BulkZoneRateSheetClient'."));

        var message = Message(await ctl.DeletePostcodeGroup(GroupA));

        Assert.Equal("Nothing was deleted. The database refused the change; quote the reference to support.", message);
    }

    /// <summary>Records whether each command ran inside a transaction.</summary>
    private sealed class TransactionSpy : DbCommandInterceptor
    {
        public List<(string Sql, bool InTx)> Commands { get; } = [];

        private ValueTask<T> Record<T>(DbCommand command, T result)
        {
            Commands.Add((command.CommandText, command.Transaction != null));
            return ValueTask.FromResult(result);
        }

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default) =>
            Record(command, result);

        public override ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default) =>
            Record(command, result);

        public override ValueTask<InterceptionResult<object>> ScalarExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<object> result, CancellationToken cancellationToken = default) =>
            Record(command, result);
    }

    [Fact]
    public async Task The_schedule_guard_and_the_deletes_run_in_one_transaction()
    {
        // Review F5: the guard ran before the transaction opened, so a schedule
        // saved between the check and the delete was outside the unit of work.
        SeedMembers(GroupA, 2, 3432);
        SeedSheet(GroupA);
        var spy = new TransactionSpy();
        var opts = new DbContextOptionsBuilder<DespatchContext>(_options).AddInterceptors(spy).Options;
        var accessor = Substitute.For<IHttpContextAccessor>();
        accessor.HttpContext.Returns(new DefaultHttpContext
        {
            User = new ClaimsPrincipal(new ClaimsIdentity([new Claim("CountryCode", "NZ")]))
        });

        await new TerritoryService(CockpitTestHarness.Factory(opts), accessor).DeletePostcodeGroupAsync(GroupA);

        Assert.Contains(spy.Commands, c => c.Sql.Contains("\"tblBulkRunSchedule\""));
        Assert.All(spy.Commands, c => Assert.True(c.InTx, $"Ran outside the transaction: {c.Sql}"));
        Assert.False(await GroupExists(GroupA));
    }

    [Fact]
    public async Task A_database_refused_delete_is_a_400_in_plain_words_and_rolls_back_the_members()
    {
        // Was a bare 500 ("HTTP 500 at /territory/postcode-groups/58"). The
        // operator must not see SQL, and the members deleted before the group
        // row failed must come back: it is one transaction.
        SeedMembers(GroupA, 2, 3432, 3434);
        SeedSheet(GroupA);
        var ctl = ControllerFailingWith(
            new Exception("The DELETE statement conflicted with the REFERENCE constraint \"FK_Something_Group\"."));

        var result = await ctl.DeletePostcodeGroup(GroupA);

        var body = Assert.IsType<BadRequestObjectResult>(result).Value!;
        var message = (string)body.GetType().GetProperty("message")!.GetValue(body)!;
        Assert.StartsWith("Nothing was deleted.", message);
        Assert.DoesNotContain("constraint", message, StringComparison.OrdinalIgnoreCase);
        Assert.IsType<Guid>(body.GetType().GetProperty("messageId")?.GetValue(body));
        Assert.True(await GroupExists(GroupA));
        Assert.Equal((2, 0, 1), await Children(GroupA));
    }

    [Fact]
    public async Task A_guard_refusal_reaches_the_operator_as_a_400_with_the_service_message()
    {
        SeedOldShape(47, delivery: GroupA, pickup: null, 1);
        var ctl = new TerritoryController(Svc(), new PolygonBindingService(CockpitTestHarness.Factory(_options)));

        var body = Assert.IsType<BadRequestObjectResult>(await ctl.DeletePostcodeGroup(GroupA)).Value!;

        Assert.Equal(
            "This postcode group is used by 1 schedule (Schedule 47). Remove it from those schedules first.",
            body.GetType().GetProperty("message")!.GetValue(body));
    }

    [Fact]
    public async Task Refused_delete_names_each_schedule_across_both_shapes()
    {
        SeedOldShape(50, delivery: GroupA, pickup: null, 1, 2);
        SeedConverted(51, "1100000", delivery: GroupA, pickup: GroupA, 1, 2);
        SeedConverted(52, "1000000", delivery: null, pickup: GroupA, 1);

        await AssertDeleteRefused(GroupA,
            "This postcode group is used by 3 schedules (Schedule 50, Schedule 51, Schedule 52). Remove it from those schedules first.");
    }

    [Fact]
    public async Task Refused_delete_lists_five_names_and_counts_the_rest()
    {
        foreach (var id in Enumerable.Range(60, 7))
            SeedOldShape(id, delivery: GroupA, pickup: null, 1);

        await AssertDeleteRefused(GroupA,
            "This postcode group is used by 7 schedules (Schedule 60, Schedule 61, Schedule 62, Schedule 63, Schedule 64 and 2 more). Remove it from those schedules first.");
    }
}
