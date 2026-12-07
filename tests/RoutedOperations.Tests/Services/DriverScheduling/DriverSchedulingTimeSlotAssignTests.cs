using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using RoutedOperations.Core.Application.Dtos.DriverScheduling;
using RoutedOperations.Core.Application.Services.DriverScheduling;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.DriverScheduling;

/// <summary>Decision ladder of ScheduleResponseTimeSlotAssignAsync.</summary>
public class DriverSchedulingTimeSlotAssignTests
{
    private const long ResponseId = 100;
    private static readonly DateTime Day = DateTime.Today.AddDays(30);

    private static DriverSchedulingService NewSvc(DbContextOptions<DespatchContext> opts, string? hubUrl = "https://hub.test/")
    {
        var http = Substitute.For<IHttpContextAccessor>();
        var ctx = new DefaultHttpContext
        {
            User = new System.Security.Claims.ClaimsPrincipal(new System.Security.Claims.ClaimsIdentity([
                new System.Security.Claims.Claim("CountryCode", "NZ"),
                new System.Security.Claims.Claim("DriverHubUrl", hubUrl ?? string.Empty),
                new System.Security.Claims.Claim("TimeZone", "Pacific/Auckland")
            ], "test"))
        };
        http.HttpContext.Returns(ctx);
        return new DriverSchedulingService(CockpitTestHarness.Factory(opts), http,
            new PhoneNormaliser(http), new HubUrlProvider(http));
    }

    private sealed record Seed(
        bool CourierActive = true, int StatusId = 1, string? Vehicle = "Van",
        string? Personal = null, string? Mobile = null, long? CurrentSlot = null);

    private static async Task SeedAsync(DbContextOptions<DespatchContext> opts, Seed s)
    {
        await using var c = new DynamicDespatchDbContext(opts);
        c.CourierScheduleResponseStatuses.Add(new CourierScheduleResponseStatus { Id = 1, Name = "Available" });
        c.CourierScheduleResponseStatuses.Add(new CourierScheduleResponseStatus { Id = 3, Name = "Unavailable" });
        c.CourierSchedules.Add(new CourierSchedule
        {
            Id = 1, BookDate = Day, Name = " Morning ", StartTime = new TimeOnly(8, 0), EndTime = new TimeOnly(17, 0), Wanted = 5
        });
        c.TucCouriers.Add(new TucCourier
        {
            UccrId = 42, Code = "C42", UccrName = "T", UccrSurname = "C", Active = s.CourierActive, UccrInternal = false,
            UccrVehicle = s.Vehicle, PersonalMobile = s.Personal, UccrMobile = s.Mobile
        });
        if (s.CurrentSlot.HasValue)
        {
            c.CourierScheduleTimeSlots.Add(new CourierScheduleTimeSlot { Id = s.CurrentSlot.Value, BookDateTime = Day.AddHours(9) });
        }

        c.CourierScheduleResponses.Add(new CourierScheduleResponse
        {
            Id = ResponseId, ScheduleId = 1, CourierId = 42, StatusId = s.StatusId, TimeSlotId = s.CurrentSlot
        });
        await c.SaveChangesAsync();
    }

    private static async Task AddSlotAsync(DbContextOptions<DespatchContext> opts, long id, DateTime when, params string[] vehicleTypes)
    {
        await using var c = new DynamicDespatchDbContext(opts);
        c.CourierScheduleTimeSlots.Add(new CourierScheduleTimeSlot { Id = id, BookDateTime = when });
        var n = 1000 + id * 10;
        foreach (var v in vehicleTypes)
        {
            n++;
            c.CourierScheduleTimeSlotVehicleTypes.Add(new CourierScheduleTimeSlotVehicleType
            {
                Id = n, TimeSlotId = id, VehicleType = new VehicleType { Id = (int)n, Name = v }
            });
        }
        await c.SaveChangesAsync();
    }

    private static Task AssignAsync(DriverSchedulingService svc, long? slotId, long id = ResponseId) =>
        svc.ScheduleResponseTimeSlotAssignAsync(new ScheduleResponseTimeSlotAssignRequest { Id = id, TimeSlotId = slotId });

    private static async Task<InvalidOperationException> Rejects(DriverSchedulingService svc, long? slotId) =>
        await Assert.ThrowsAsync<InvalidOperationException>(() => AssignAsync(svc, slotId));

    private static async Task<(long? Slot, List<TucManualMessage> Sms)> ReadAsync(DbContextOptions<DespatchContext> opts)
    {
        await using var c = new DynamicDespatchDbContext(opts);
        var slot = (await c.CourierScheduleResponses.SingleAsync(r => r.Id == ResponseId)).TimeSlotId;
        return (slot, await c.TucManualMessages.ToListAsync());
    }

    [Fact]
    public async Task Unknown_response_is_rejected()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        var ex = await Rejects(NewSvc(opts), 1);
        Assert.Contains("Schedule response not found", ex.Message);
    }

    [Fact]
    public async Task Assigning_the_slot_already_held_is_a_noop()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedAsync(opts, new Seed(CurrentSlot: 5, Mobile: "0211234567"));
        await AssignAsync(NewSvc(opts), 5);
        var (slot, sms) = await ReadAsync(opts);
        Assert.Equal(5, slot);
        Assert.Empty(sms);
    }

    [Fact]
    public async Task Inactive_courier_is_rejected()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedAsync(opts, new Seed(CourierActive: false));
        await AddSlotAsync(opts, 7, Day.AddHours(9));
        var ex = await Rejects(NewSvc(opts), 7);
        Assert.Contains("Courier is inactive", ex.Message);
    }

    [Fact]
    public async Task Non_available_response_is_rejected_naming_the_status()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedAsync(opts, new Seed(StatusId: 3));
        await AddSlotAsync(opts, 7, Day.AddHours(9));
        var ex = await Rejects(NewSvc(opts), 7);
        Assert.Contains("'Unavailable'", ex.Message);
    }

    [Fact]
    public async Task Unknown_time_slot_is_rejected()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedAsync(opts, new Seed());
        var ex = await Rejects(NewSvc(opts), 999);
        Assert.Contains("Time slot not found", ex.Message);
    }

    [Fact]
    public async Task Past_time_slot_is_rejected()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedAsync(opts, new Seed());
        await AddSlotAsync(opts, 7, DateTime.Today.AddDays(-1).AddHours(9));
        var ex = await Rejects(NewSvc(opts), 7);
        Assert.Contains("must not be in the past", ex.Message);
    }

    [Theory]
    [InlineData(-1, 9)]   // different day
    [InlineData(0, 7)]    // before schedule start
    [InlineData(0, 17)]   // end is exclusive
    public async Task Slot_outside_schedule_window_is_rejected(int dayOffset, int hour)
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedAsync(opts, new Seed());
        await AddSlotAsync(opts, 7, Day.AddDays(dayOffset).AddHours(hour));
        var ex = await Rejects(NewSvc(opts), 7);
        Assert.Contains("Invalid time slot for schedule", ex.Message);
    }

    [Fact]
    public async Task Slot_at_exact_schedule_start_is_allowed()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedAsync(opts, new Seed());
        await AddSlotAsync(opts, 7, Day.AddHours(8));
        await AssignAsync(NewSvc(opts), 7);
        Assert.Equal(7, (await ReadAsync(opts)).Slot);
    }

    [Theory]
    [InlineData("Van", "Bike")]        // courier vehicle not in the slot's list
    [InlineData(null, "Bike")]         // courier has no vehicle
    public async Task Vehicle_mismatch_is_rejected(string? courierVehicle, string slotVehicle)
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedAsync(opts, new Seed(Vehicle: courierVehicle));
        await AddSlotAsync(opts, 7, Day.AddHours(9), slotVehicle, "Truck");
        var ex = await Rejects(NewSvc(opts), 7);
        Assert.Contains("Invalid time slot for vehicle type", ex.Message);
        Assert.Null((await ReadAsync(opts)).Slot);
    }

    [Fact]
    public async Task Vehicle_match_ignores_case_and_whitespace()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedAsync(opts, new Seed(Vehicle: " van "));
        await AddSlotAsync(opts, 7, Day.AddHours(9), "Bike", "VAN");
        await AssignAsync(NewSvc(opts), 7);
        Assert.Equal(7, (await ReadAsync(opts)).Slot);
    }

    [Fact]
    public async Task Slot_without_vehicle_restriction_accepts_any_courier_and_skips_sms_without_mobile()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedAsync(opts, new Seed(Vehicle: null));
        await AddSlotAsync(opts, 7, Day.AddHours(9));
        await AssignAsync(NewSvc(opts), 7);
        var (slot, sms) = await ReadAsync(opts);
        Assert.Equal(7, slot);
        Assert.Empty(sms);
    }

    [Fact]
    public async Task Assignment_queues_sms_with_new_time_and_hub_link_preferring_personal_mobile()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedAsync(opts, new Seed(Personal: "021111111", Mobile: "022222222"));
        await AddSlotAsync(opts, 7, Day.AddHours(9));
        await AssignAsync(NewSvc(opts), 7);
        var (slot, sms) = await ReadAsync(opts);
        var m = Assert.Single(sms);
        Assert.Equal(7, slot);
        Assert.Equal("SMS to Courier: C42", m.Subject);
        Assert.Contains(Day.AddHours(9).ToShortTimeString(), m.UcmmMessage);
        Assert.DoesNotContain(" from ", m.UcmmMessage);
        Assert.Contains("(Morning)", m.UcmmMessage);
        Assert.EndsWith("  https://hub.test/", m.UcmmMessage);
        Assert.Contains("21111111", m.SendToMobile);
    }

    [Fact]
    public async Task Moving_between_slots_mentions_the_old_time_and_falls_back_to_work_mobile()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedAsync(opts, new Seed(Personal: "  ", Mobile: "022222222", CurrentSlot: 5));
        await AddSlotAsync(opts, 7, Day.AddHours(14));
        await AssignAsync(NewSvc(opts, hubUrl: null), 7);
        var (slot, sms) = await ReadAsync(opts);
        var m = Assert.Single(sms);
        Assert.Equal(7, slot);
        Assert.Contains($" from {Day.AddHours(9).ToShortTimeString()} to {Day.AddHours(14).ToShortTimeString()}.", m.UcmmMessage);
        Assert.EndsWith(".", m.UcmmMessage);
        Assert.Contains("22222222", m.SendToMobile);
    }

    [Fact]
    public async Task Clearing_the_slot_puts_on_reserve_without_sms()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedAsync(opts, new Seed(Personal: "021111111", CurrentSlot: 5));
        await AssignAsync(NewSvc(opts), null);
        var (slot, sms) = await ReadAsync(opts);
        Assert.Null(slot);
        Assert.Empty(sms);
    }

    [Fact]
    public async Task Overbooking_trigger_error_is_translated_to_a_clean_conflict()
    {
        var name = Guid.NewGuid().ToString();

        var seedOpts = Build();
        await SeedAsync(seedOpts, new Seed());
        await AddSlotAsync(seedOpts, 7, Day.AddHours(9));

        var failing = Build(new ThrowOnSave());
        var ex = await Rejects(NewSvc(failing), 7);

        Assert.Equal("Time Slot has already been filled.", ex.Message);
        return;

        DbContextOptions<DespatchContext> Build(params IInterceptor[] i) =>
            new DbContextOptionsBuilder<DespatchContext>()
                .UseInMemoryDatabase(name, b => b.EnableNullChecks(false))
                .AddInterceptors(i).Options;
    }

    private sealed class ThrowOnSave : SaveChangesInterceptor
    {
        public override ValueTask<InterceptionResult<int>> SavingChangesAsync(
            DbContextEventData eventData, InterceptionResult<int> result, CancellationToken ct = default) =>
            throw new DbUpdateException("Time Slot has already been filled.");
    }
}
