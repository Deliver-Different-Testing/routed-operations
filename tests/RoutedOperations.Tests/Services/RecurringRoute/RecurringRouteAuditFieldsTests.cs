using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using RoutedOperations.Core.Application.Services.RecurringRoute;
using RouteEntity = RoutedOperations.Core.Domain.Despatch.Route;

namespace RoutedOperations.Tests.Services.RecurringRoute;

/// <summary>
/// Part F: the route panel shows who made a route and who last saved it,
/// straight from Routes.CreatedAt / CreatedBy / UpdatedAt / UpdatedBy. The
/// writers store DateTime.UtcNow and the signed-in email, so the DTO must
/// carry the dates as UTC (or the screen shifts them by the tenant offset)
/// and must not invent an editor for a route nobody has saved since.
/// </summary>
public class RecurringRouteAuditFieldsTests
{
    private static RecurringRouteService NewSvc(out Core.Domain.DynamicDespatchDbContext seed)
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        seed = CockpitTestHarness.Context(opts);
        var accessor = Substitute.For<IHttpContextAccessor>();
        accessor.HttpContext.Returns(new DefaultHttpContext
        {
            User = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.Email, "kevin@urgent.co.nz")]))
        });
        return new RecurringRouteService(CockpitTestHarness.Factory(opts), accessor);
    }

    [Fact]
    public async Task A_saved_route_carries_all_four_audit_fields_with_utc_dates()
    {
        var svc = NewSvc(out var seed);
        seed.Routes.Add(new RouteEntity
        {
            RouteId = 1, Name = "R", Area = "", Active = true,
            CreatedAt = new DateTime(2026, 12, 1, 20, 0, 0, DateTimeKind.Unspecified),
            CreatedBy = "kerran@urgent.co.nz",
            UpdatedAt = new DateTime(2026, 12, 29, 21, 30, 0, DateTimeKind.Unspecified),
            UpdatedBy = "steve@urgent.co.nz"
        });
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var row = await svc.GetByIdAsync(1);

        Assert.NotNull(row);
        Assert.Equal(new DateTime(2026, 12, 1, 20, 0, 0, DateTimeKind.Utc), row.CreatedAt);
        Assert.Equal(DateTimeKind.Utc, row.CreatedAt.Kind);
        Assert.Equal("kerran@urgent.co.nz", row.CreatedBy);
        Assert.Equal(new DateTime(2026, 12, 29, 21, 30, 0, DateTimeKind.Utc), row.UpdatedAt);
        Assert.Equal(DateTimeKind.Utc, row.UpdatedAt!.Value.Kind);
        Assert.Equal("steve@urgent.co.nz", row.UpdatedBy);
    }

    [Fact]
    public async Task A_route_never_saved_since_creation_has_no_modified_fields()
    {
        var svc = NewSvc(out var seed);
        seed.Routes.Add(new RouteEntity
        {
            RouteId = 2, Name = "R", Area = "", Active = true,
            CreatedAt = DateTime.UtcNow, CreatedBy = "kerran@urgent.co.nz"
        });
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var row = Assert.Single(await svc.GetAllAsync());

        Assert.Equal("kerran@urgent.co.nz", row.CreatedBy);
        Assert.Null(row.UpdatedAt);
        Assert.Null(row.UpdatedBy);
    }
}
