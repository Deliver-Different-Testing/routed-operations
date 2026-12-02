using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.DriverScheduling;
using RoutedOperations.Core.Application.Services.DriverScheduling;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.DriverScheduling;

/// <summary>Shared seed/act/read helpers for ScheduleResponseStatusUpdateAsync tests.</summary>
internal static class StatusUpdateHarness
{
    public static readonly DateTime Future = DateTime.Today.AddDays(30);
    public static readonly DateTime Past = DateTime.Today.AddDays(-30);

    public static DriverSchedulingService NewSvc(DbContextOptions<DespatchContext> opts, string? hubUrl = "https://hub.test/")
    {
        var http = Substitute.For<IHttpContextAccessor>();
        var ctx = new DefaultHttpContext
        {
            User = new System.Security.Claims.ClaimsPrincipal(new System.Security.Claims.ClaimsIdentity(new[]
            {
                new System.Security.Claims.Claim("CountryCode", "NZ"),
                new System.Security.Claims.Claim("DriverHubUrl", hubUrl ?? string.Empty),
                new System.Security.Claims.Claim("TimeZone", "Pacific/Auckland"),
            }, "test")),
        };
        http.HttpContext.Returns(ctx);
        return new DriverSchedulingService(CockpitTestHarness.Factory(opts), http,
            new PhoneNormaliser(http), new HubUrlProvider(http));
    }

    public static TucCourier Cour(int id, bool active = true, string? personal = null, string? mobile = null)
        => new()
        {
            UccrId = id, Code = "C" + id, UccrName = "T", UccrSurname = "C", Active = active, UccrInternal = false,
            UccrVehicle = "Van", PersonalMobile = personal, UccrMobile = mobile,
        };

    public static CourierSchedule Sched(int id, DateTime day, int startH, int endH, bool notified = true)
        => new()
        {
            Id = id, BookDate = day, Name = " Morning ", StartTime = new TimeOnly(startH, 0), EndTime = new TimeOnly(endH, 0),
            Wanted = 5, NotificationSent = notified ? DateTime.UtcNow : null,
        };

    public static CourierScheduleResponse Resp(long id, int schedId, int courierId, int status, long? slot = null)
        => new() { Id = id, ScheduleId = schedId, CourierId = courierId, StatusId = status, TimeSlotId = slot };

    public static async Task SeedAsync(DbContextOptions<DespatchContext> opts, TucCourier[] couriers,
        CourierSchedule[] schedules, CourierScheduleResponse[] responses)
    {
        await using var c = new DynamicDespatchDbContext(opts);
        c.CourierScheduleResponseStatuses.Add(new CourierScheduleResponseStatus { Id = 1, Name = "Available" });
        c.CourierScheduleResponseStatuses.Add(new CourierScheduleResponseStatus { Id = 3, Name = "Unavailable" });
        c.CourierScheduleTimeSlots.Add(new CourierScheduleTimeSlot { Id = 7, BookDateTime = Future.AddHours(9) });
        c.TucCouriers.AddRange(couriers);
        c.CourierSchedules.AddRange(schedules);
        c.CourierScheduleResponses.AddRange(responses);
        await c.SaveChangesAsync();
    }

    public static Task UpdateAsync(DriverSchedulingService svc, int status, params long[] ids)
        => svc.ScheduleResponseStatusUpdateAsync(new ScheduleResponseStatusUpdateRequest
        {
            Ids = ids.ToList(), StatusId = status,
        });

    public static async Task<(List<CourierScheduleResponse> Responses, List<TucManualMessage> Sms)> ReadAsync(
        DbContextOptions<DespatchContext> opts)
    {
        await using var c = new DynamicDespatchDbContext(opts);
        return (await c.CourierScheduleResponses.AsNoTracking().OrderBy(r => r.Id).ToListAsync(),
            await c.TucManualMessages.AsNoTracking().ToListAsync());
    }
}
