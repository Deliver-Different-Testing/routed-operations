using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.RecurringRoute;
using RoutedOperations.Core.Application.Services.RecurringRoute;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;
using RouteEntity = RoutedOperations.Core.Domain.Despatch.Route;

namespace RoutedOperations.Tests.Services.RecurringRoute;

/// <summary>
/// PUT /api/recurring-routes/{id}/master-booking, the tote switch on the
/// schedule drawer's delivery leg. The reason it exists instead of the full
/// PUT is that the full PUT replaces the whole route: a tote change from the
/// drawer must not be able to undo someone else's route edit. So the first
/// test compares EVERY other route field, link and booking before and after;
/// if a later change makes this action touch more of the route, that test is
/// the one that goes red.
/// </summary>
public class RecurringRouteSetMasterBookingTests
{
    private const int RouteId = 70;

    private static RecurringRouteService NewSvc(
        out DynamicDespatchDbContext seed,
        out DbContextOptions<DespatchContext> opts)
    {
        opts = CockpitTestHarness.NewInMemoryOptions();
        seed = CockpitTestHarness.Context(opts);
        var accessor = Substitute.For<IHttpContextAccessor>();
        accessor.HttpContext.Returns(new DefaultHttpContext
        {
            User = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.Name, "ann@urgent.co.nz")]))
        });
        return new RecurringRouteService(CockpitTestHarness.Factory(opts), accessor);
    }

    private static TucJobBooking Booking(int id, string number) => new()
    {
        UcbkId = id,
        UcbkJobNumber = number,
        UcbkActive = true
    };

    /// <summary>A final-mile route with something in every field and link, so a
    /// write to any of them shows up in the comparison.</summary>
    private static async Task SeedRouteAsync(DynamicDespatchDbContext seed, byte direction = RouteDirections.FinalMile)
    {
        var zip = new ZipPolygon { ZipPolygonId = 1, Zip = "94100" };
        var zip2 = new ZipPolygon { ZipPolygonId = 2, Zip = "94200" };
        var poly = new BulkRunPolygon
        {
            PolygonId = 5, Name = "Burbank", ColorHex = "#000000", TagLocation = "t", SourceType = 1,
            SourceCode = "s", CreatedUtc = DateTime.UtcNow, CreatedBy = "seed", UpdatedBy = "seed",
            PartiallyIncludedZips = ""
        };
        seed.BulkRunScheduleHeaders.Add(new BulkRunScheduleHeader
        {
            ScheduleId = 300, Name = "Lab run", IsDefault = true, IsActive = true,
            CreatedUtc = DateTime.UtcNow, CreatedBy = "seed"
        });
        var day = new TblBulkRunSchedule
        {
            BulkRunScheduleId = 3001, ScheduleId = 300, Name = "Lab run", Region = 1, SpeedId = 1, DayOfWeek = 1,
            StartTime = new TimeSpan(8, 0, 0), EndTime = new TimeSpan(10, 0, 0), AutoBook = false
        };
        seed.Routes.Add(new RouteEntity
        {
            RouteId = RouteId,
            Name = "Burbank to Lab",
            Area = "LA",
            DefaultTargetType = 1,
            DefaultCourierId = 12,
            DefaultAgentId = null,
            Active = true,
            LinkedSchedulesOnly = true,
            ScheduleId = 3001,
            CreatedAt = new DateTime(2026, 1, 2, 3, 4, 5, DateTimeKind.Utc),
            CreatedBy = "creator",
            UpdatedAt = new DateTime(2026, 2, 3, 4, 5, 6, DateTimeKind.Utc),
            UpdatedBy = "editor",
            Direction = direction,
            DepotId = direction == RouteDirections.FinalMile ? 38 : null,
            OriginName = "Origin",
            OriginAddress = "1 Main St",
            OriginZip = "94100",
            OriginLatitude = 34.1m,
            OriginLongitude = -118.3m,
            OriginRadiusM = 2500,
            ZipPolygons = [zip, zip2],
            BulkRunPolygons = [poly],
            Schedules = [day]
        });
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);
    }

    /// <summary>Every scalar on the route row except the two stamps, plus its
    /// zip, polygon and schedule links, as one comparable string.</summary>
    private static async Task<string> RouteSnapshotAsync(DbContextOptions<DespatchContext> opts)
    {
        await using var read = CockpitTestHarness.Context(opts);
        var r = await read.Routes.AsNoTracking()
            .Include(x => x.ZipPolygons)
            .Include(x => x.BulkRunPolygons)
            .Include(x => x.Schedules)
            .SingleAsync(x => x.RouteId == RouteId, TestContext.Current.CancellationToken);
        var scalars = read.Model.FindEntityType(typeof(RouteEntity))!.GetProperties()
            .Where(p => p.Name is not nameof(RouteEntity.UpdatedAt) and not nameof(RouteEntity.UpdatedBy))
            .Select(p => $"{p.Name}={p.PropertyInfo?.GetValue(r)}")
            .ToList();
        // The test is only worth something if it sees the fields the brief names.
        Assert.Contains(scalars, s => s.StartsWith("DepotId="));
        Assert.Contains(scalars, s => s.StartsWith("OriginLatitude="));
        Assert.Contains(scalars, s => s.StartsWith("Direction="));
        return string.Join("|", scalars)
            + "|zips=" + string.Join(",", r.ZipPolygons.Select(z => z.ZipPolygonId).Order())
            + "|polys=" + string.Join(",", r.BulkRunPolygons.Select(p => p.PolygonId).Order())
            + "|scheds=" + string.Join(",", r.Schedules.Select(s => s.BulkRunScheduleId).Order());
    }

    private static async Task<RouteEntity> RouteRowAsync(DbContextOptions<DespatchContext> opts)
    {
        await using var read = CockpitTestHarness.Context(opts);
        return await read.Routes.AsNoTracking().SingleAsync(x => x.RouteId == RouteId, TestContext.Current.CancellationToken);
    }

    private static async Task<TucJobBooking> BookingRowAsync(DbContextOptions<DespatchContext> opts, int id)
    {
        await using var read = CockpitTestHarness.Context(opts);
        return await read.TucJobBookings.AsNoTracking().SingleAsync(b => b.UcbkId == id, TestContext.Current.CancellationToken);
    }

    [Fact]
    public async Task Only_the_master_and_mode_change_and_the_route_keeps_every_other_field()
    {
        var svc = NewSvc(out var seed, out var opts);
        await SeedRouteAsync(seed);
        seed.TucJobBookings.Add(Booking(900, "P900"));
        // A booking on the route that is not a master must stay as it is.
        var other = Booking(901, "P901");
        other.RouteId = RouteId;
        seed.TucJobBookings.Add(other);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);
        var before = await RouteSnapshotAsync(opts);

        var dto = await svc.SetMasterBookingAsync(RouteId, new SetRouteMasterBookingRequest(null, 900, 2));

        Assert.Equal(before, await RouteSnapshotAsync(opts));
        var row = await RouteRowAsync(opts);
        Assert.Equal("ann@urgent.co.nz", row.UpdatedBy);
        Assert.True(row.UpdatedAt > new DateTime(2026, 2, 3, 4, 5, 6, DateTimeKind.Utc));

        var master = await BookingRowAsync(opts, 900);
        Assert.True(master.IsLinehaulMaster);
        Assert.Equal(RouteId, master.RouteId);
        Assert.Null(master.LinehaulRunId);
        Assert.Equal((byte)2, master.FinalMileDeliveryMode);
        var untouched = await BookingRowAsync(opts, 901);
        Assert.False(untouched.IsLinehaulMaster);
        Assert.Equal(RouteId, untouched.RouteId);

        Assert.Equal(900, dto!.MasterBookingId);
        Assert.Equal((byte)2, dto.FinalMileDeliveryMode);
    }

    [Fact]
    public async Task Zero_clears_the_master_the_caller_saw()
    {
        var svc = NewSvc(out var seed, out var opts);
        await SeedRouteAsync(seed);
        var m = Booking(900, "P900");
        m.RouteId = RouteId;
        m.IsLinehaulMaster = true;
        seed.TucJobBookings.Add(m);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);
        var before = await RouteSnapshotAsync(opts);

        var dto = await svc.SetMasterBookingAsync(RouteId, new SetRouteMasterBookingRequest(900, 0));

        var demoted = await BookingRowAsync(opts, 900);
        Assert.False(demoted.IsLinehaulMaster);
        Assert.Null(demoted.RouteId);
        Assert.Null(dto!.MasterBookingId);
        Assert.Equal(before, await RouteSnapshotAsync(opts));
    }

    [Fact]
    public async Task A_linehaul_master_is_refused_and_nothing_is_written()
    {
        var svc = NewSvc(out var seed, out var opts);
        await SeedRouteAsync(seed);
        var lh = Booking(902, "P902");
        lh.IsLinehaulMaster = true;
        lh.LinehaulRunId = 14;
        seed.TucJobBookings.Add(lh);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var ex = await Assert.ThrowsAsync<InvalidOperationException>(
            () => svc.SetMasterBookingAsync(RouteId, new SetRouteMasterBookingRequest(null, 902, 1)));

        Assert.IsNotType<RouteMasterChangedException>(ex);
        Assert.Contains("linehaul run", ex.Message, StringComparison.OrdinalIgnoreCase);
        var still = await BookingRowAsync(opts, 902);
        Assert.Equal(14, still.LinehaulRunId);
        Assert.Null(still.RouteId);
        Assert.Equal("editor", (await RouteRowAsync(opts)).UpdatedBy);
    }

    [Fact]
    public async Task A_first_mile_route_is_refused_in_plain_words()
    {
        var svc = NewSvc(out var seed, out var opts);
        await SeedRouteAsync(seed, RouteDirections.FirstMile);
        seed.TucJobBookings.Add(Booking(900, "P900"));
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var ex = await Assert.ThrowsAsync<InvalidOperationException>(
            () => svc.SetMasterBookingAsync(RouteId, new SetRouteMasterBookingRequest(null, 900, 1)));

        Assert.Contains("only for final-mile routes", ex.Message);
        var b = await BookingRowAsync(opts, 900);
        Assert.False(b.IsLinehaulMaster);
        Assert.Null(b.RouteId);
        Assert.Equal("editor", (await RouteRowAsync(opts)).UpdatedBy);
    }

    [Fact]
    public async Task A_route_whose_master_changed_since_the_caller_looked_is_left_alone()
    {
        // The user opened the drawer when the route had no master; someone has
        // since set booking 900 on the route editor. Turning the switch on with
        // booking 903 must not quietly demote 900.
        var svc = NewSvc(out var seed, out var opts);
        await SeedRouteAsync(seed);
        var now = Booking(900, "P900");
        now.RouteId = RouteId;
        now.IsLinehaulMaster = true;
        now.FinalMileDeliveryMode = 1;
        seed.TucJobBookings.AddRange(now, Booking(903, "P903"));
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var ex = await Assert.ThrowsAsync<RouteMasterChangedException>(
            () => svc.SetMasterBookingAsync(RouteId, new SetRouteMasterBookingRequest(null, 903, 2)));

        Assert.Contains("Nothing was saved", ex.Message);
        var kept = await BookingRowAsync(opts, 900);
        Assert.True(kept.IsLinehaulMaster);
        Assert.Equal(RouteId, kept.RouteId);
        Assert.Equal((byte)1, kept.FinalMileDeliveryMode);
        Assert.False((await BookingRowAsync(opts, 903)).IsLinehaulMaster);
        Assert.Equal("editor", (await RouteRowAsync(opts)).UpdatedBy);
    }

    [Fact]
    public async Task A_missing_route_returns_null()
    {
        var svc = NewSvc(out _, out _);
        Assert.Null(await svc.SetMasterBookingAsync(999, new SetRouteMasterBookingRequest(null, 0)));
    }
}
