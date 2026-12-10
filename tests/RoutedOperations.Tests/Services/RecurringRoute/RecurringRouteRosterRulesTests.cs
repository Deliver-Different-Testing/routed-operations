// #1168 roster business rules (ported from the independent review):
// - a removed row must never be resurrected by the idempotent delete path for
//   the WRONG route (a stale id from another route must still 404),
// - after changing a weekday from courier A to courier B, the default roster
//   list (what the Route Roster tab and 14-day preview read) shows only B, which
//   is what uspPrebookSet stamps (rr.IsActive = 1).
using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.RecurringRoute;
using RoutedOperations.Core.Application.Services.RecurringRoute;
using RoutedOperations.Core.Domain.Despatch;
using RouteEntity = RoutedOperations.Core.Domain.Despatch.Route;

namespace RoutedOperations.Tests.Services.RecurringRoute;

public class RecurringRouteRosterRulesTests
{
    private static RecurringRouteService NewSvc(out Core.Domain.DynamicDespatchDbContext seed)
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        seed = CockpitTestHarness.Context(opts);
        var accessor = Substitute.For<IHttpContextAccessor>();
        accessor.HttpContext.Returns(new DefaultHttpContext { User = new ClaimsPrincipal(new ClaimsIdentity()) });
        return new RecurringRouteService(CockpitTestHarness.Factory(opts), accessor);
    }

    private static void SeedRoutes(Core.Domain.DynamicDespatchDbContext seed)
    {
        seed.Routes.Add(new RouteEntity { RouteId = 1, Name = "R1", Area = "", Active = true, CreatedAt = DateTime.UtcNow, CreatedBy = "sys" });
        seed.Routes.Add(new RouteEntity { RouteId = 2, Name = "R2", Area = "", Active = true, CreatedAt = DateTime.UtcNow, CreatedBy = "sys" });
        seed.TucCouriers.Add(new TucCourier { UccrId = 5, Code = "5", UccrName = "Courier A", Active = true });
        seed.TucCouriers.Add(new TucCourier { UccrId = 6, Code = "6", UccrName = "Courier B", Active = true });
    }

    [Fact]
    public async Task DeleteInactiveRowOfAnotherRoute_StillNotFound()
    {
        var svc = NewSvc(out var seed);
        SeedRoutes(seed);
        seed.DispatchRouteRosters.Add(new DispatchRouteRoster
        {
            RouteRosterId = 9, RouteId = 2, TargetType = 1, CourierId = 5, DayOfWeek = 1,
            IsActive = false, CreatedAt = DateTime.UtcNow, CreatedBy = "sys"
        });
        await seed.SaveChangesAsync();

        // Route 1 asking to delete route 2's roster row: must be 404, not the idempotent 200.
        Assert.False(await svc.DeleteRosterAsync(1, 9));
    }

    [Fact]
    public async Task WeekdayChangedFromAToB_DefaultListShowsOnlyB()
    {
        var svc = NewSvc(out var seed);
        SeedRoutes(seed);
        await seed.SaveChangesAsync();

        await svc.AddRosterAsync(1, new UpsertRouteRosterRequest(TargetType: 1, TargetId: 5, RosterDate: null, DayOfWeek: 1));
        var added = await svc.AddRosterAsync(1, new UpsertRouteRosterRequest(TargetType: 1, TargetId: 6, RosterDate: null, DayOfWeek: 1));

        Assert.NotNull(added);
        var visible = await svc.GetRosterAsync(1);
        var only = Assert.Single(visible);
        Assert.Equal(6, only.TargetId);
        Assert.True(only.IsActive);

        // History is still there for the Routes tab modal's "show inactive".
        Assert.Equal(2, (await svc.GetRosterAsync(1, includeInactive: true)).Count);
    }
}
