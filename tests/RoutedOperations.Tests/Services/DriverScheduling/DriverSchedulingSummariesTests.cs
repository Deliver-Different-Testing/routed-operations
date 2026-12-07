using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Services.DriverScheduling;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.DriverScheduling;

/// <summary>Grouping / ordering / counts of GetSummariesByBookDateAsync.</summary>
public class DriverSchedulingSummariesTests
{
    private static readonly DateTime Day = new(2031, 5, 12);

    private static DriverSchedulingService NewSvc(DbContextOptions<DespatchContext> opts)
    {
        var http = Substitute.For<IHttpContextAccessor>();
        http.HttpContext.Returns(new DefaultHttpContext());
        return new DriverSchedulingService(CockpitTestHarness.Factory(opts), http,
            new PhoneNormaliser(http), new HubUrlProvider(http));
    }

    private static CourierSchedule Sched(long id, int? loc, DateTime date, string name, int wanted = 3) => new()
    {
        Id = id, BookDate = date, LocationId = loc, Name = name, Wanted = wanted,
        StartTime = new TimeOnly(8, 0), EndTime = new TimeOnly(12, 0)
    };

    private static TucCourier Courier(int id, int? region, string? vehicle, bool active = true, bool internalC = false) => new()
    {
        UccrId = id, Code = "C" + id, UccrName = "n", UccrSurname = "s", Active = active, UccrInternal = internalC,
        RegionId = region, UccrVehicle = vehicle
    };

    private static CourierScheduleResponse Resp(long id, long schedule, int courier, int status) => new()
    {
        Id = id, ScheduleId = schedule, CourierId = courier, StatusId = status
    };

    [Fact]
    public async Task No_schedules_on_the_date_returns_empty()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await using (var c = new DynamicDespatchDbContext(opts))
        {
            c.CourierSchedules.Add(Sched(1, null, Day.AddDays(1), "Other day"));
            await c.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        Assert.Empty(await NewSvc(opts).GetSummariesByBookDateAsync(Day));
    }

    [Fact]
    public async Task Groups_by_location_ordered_by_name_with_unassigned_schedules_in_their_own_group()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await using (var c = new DynamicDespatchDbContext(opts))
        {
            c.TblBulkRegions.Add(new TblBulkRegion { BulkRegionId = 1, Name = "Wellington" });
            c.TblBulkRegions.Add(new TblBulkRegion { BulkRegionId = 2, Name = "Auckland" });
            c.CourierSchedules.Add(Sched(1, 1, Day.AddHours(5), "Wgtn AM"));   // time-of-day on BookDate is ignored
            c.CourierSchedules.Add(Sched(2, 2, Day, "Akl AM"));
            c.CourierSchedules.Add(Sched(3, 2, Day, "Akl PM"));
            c.CourierSchedules.Add(Sched(4, null, Day, "Orphan"));
            c.CourierSchedules.Add(Sched(5, 2, Day.AddDays(1), "Tomorrow"));
            await c.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        var result = await NewSvc(opts).GetSummariesByBookDateAsync(Day);

        // "Auckland" < "Unassigned" < "Wellington"
        Assert.Equal(["Auckland", "Unassigned", "Wellington"], result.Select(r => r.Location));
        var akl = result[0];
        Assert.Equal(["Akl AM", "Akl PM"], akl.ScheduleSummaries.Select(s => s.Name).OrderBy(n => n));
        Assert.Equal("Auckland", akl.ScheduleSummaries[0].Location);
        Assert.Equal(new TimeSpan(8, 0, 0), akl.ScheduleSummaries[0].StartTime);
        Assert.Equal(new TimeSpan(12, 0, 0), akl.ScheduleSummaries[0].EndTime);
        Assert.Equal(3, akl.ScheduleSummaries[0].Wanted);
        Assert.DoesNotContain(akl.ScheduleSummaries, s => s.Name == "Tomorrow");
    }

    [Fact]
    public async Task Counts_couriers_and_availability_per_location_and_vehicle()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await using (var c = new DynamicDespatchDbContext(opts))
        {
            c.TblBulkRegions.Add(new TblBulkRegion { BulkRegionId = 1, Name = "Auckland" });
            c.TblBulkRegions.Add(new TblBulkRegion { BulkRegionId = 2, Name = "Wellington" });
            c.CourierSchedules.Add(Sched(1, 1, Day, "AM"));
            c.CourierSchedules.Add(Sched(2, 2, Day, "WgtnAM"));
            c.TucCouriers.AddRange(
                Courier(10, 1, "Van"), Courier(11, 1, "Van"), Courier(12, 1, "Bike"), Courier(13, 1, null),
                Courier(14, 1, "Van", active: false),             // inactive: excluded
                Courier(15, 1, "Van", internalC: true),           // internal: excluded
                Courier(20, 2, "Van"));
            c.CourierScheduleResponses.AddRange(
                Resp(1, 1, 10, 1),   // available van
                Resp(2, 1, 12, 1),   // available bike
                Resp(3, 1, 11, 3),   // unavailable
                Resp(4, 1, 14, 1),   // available but inactive courier: not counted
                Resp(5, 2, 20, 1));  // other location
            await c.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        var result = await NewSvc(opts).GetSummariesByBookDateAsync(Day);

        var akl = result.Single(r => r.Location == "Auckland");
        Assert.Equal(4, akl.TotalCouriers);
        Assert.Equal(2, akl.TotalAvailable);
        var s = Assert.Single(akl.ScheduleSummaries);
        Assert.Equal(2, s.Available);
        var van = s.VehicleSummaries.Single(v => v.Vehicle == "Van");
        Assert.Equal(1, van.Available);
        Assert.Equal(2, van.Total);
        var bike = s.VehicleSummaries.Single(v => v.Vehicle == "Bike");
        Assert.Equal(1, bike.Available);
        Assert.Equal(1, bike.Total);
        var none = s.VehicleSummaries.Single(v => v.Vehicle == "Unassigned");
        Assert.Equal(0, none.Available);
        Assert.Equal(1, none.Total);

        var wgtn = result.Single(r => r.Location == "Wellington");
        Assert.Equal(1, wgtn.TotalCouriers);
        Assert.Equal(1, wgtn.TotalAvailable);
    }

    [Fact]
    public async Task Time_slots_are_filtered_by_date_and_location_sorted_with_sorted_vehicle_types()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await using (var c = new DynamicDespatchDbContext(opts))
        {
            c.TblBulkRegions.Add(new TblBulkRegion { BulkRegionId = 1, Name = "Auckland" });
            c.TblBulkRegions.Add(new TblBulkRegion { BulkRegionId = 2, Name = "Wellington" });
            c.CourierSchedules.Add(Sched(1, 1, Day, "AM"));
            c.CourierScheduleTimeSlots.Add(new CourierScheduleTimeSlot { Id = 2, LocationId = 1, BookDateTime = Day.AddHours(10), Wanted = 2 });
            c.CourierScheduleTimeSlots.Add(new CourierScheduleTimeSlot { Id = 1, LocationId = 1, BookDateTime = Day.AddHours(9), Wanted = 1 });
            c.CourierScheduleTimeSlots.Add(new CourierScheduleTimeSlot { Id = 3, LocationId = 2, BookDateTime = Day.AddHours(9) });
            c.CourierScheduleTimeSlots.Add(new CourierScheduleTimeSlot { Id = 4, LocationId = 1, BookDateTime = Day.AddDays(1) });
            c.CourierScheduleTimeSlotVehicleTypes.Add(new CourierScheduleTimeSlotVehicleType
                { Id = 1, TimeSlotId = 1, VehicleType = new VehicleType { Id = 1, Name = "Van" } });
            c.CourierScheduleTimeSlotVehicleTypes.Add(new CourierScheduleTimeSlotVehicleType
                { Id = 2, TimeSlotId = 1, VehicleType = new VehicleType { Id = 2, Name = "Bike" } });
            await c.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        var result = await NewSvc(opts).GetSummariesByBookDateAsync(Day);

        var slots = Assert.Single(result).TimeSlots;
        Assert.Equal([1, 2], slots.Select(t => t.Id));
        Assert.Equal("Auckland", slots[0].Location);
        Assert.Equal(1, slots[0].Wanted);
        Assert.Equal(new[] { "Bike", "Van" }, slots[0].VehicleTypes);
        Assert.Empty(slots[1].VehicleTypes);
    }
}
