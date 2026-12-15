// UC #1169 (Kenneth, 8 Dec 2026): on Medical (US Pacific) the Route Viewer map car label read
// "20 V 08:15" for a GPS fix taken at 11:15 AM PST. tblCourierGPS.Created is GETDATE() on the
// SQL host, which runs on NZ time for every tenant, and the label printed it as written. The
// courier position endpoints now return the fix time as the tenant's wall clock.
using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using RoutedOperations.Core.Application.Dtos.RouteViewer;
using RoutedOperations.Core.Application.Services.Np;
using RoutedOperations.Core.Application.Services.RouteViewer;
using RoutedOperations.Core.Domain;

namespace RoutedOperations.Tests.Services.RouteViewer;

public class RouteViewerCourierTenantTimeTests
{
    private const int NzdtOffsetMinutes = 13 * 60;

    // Kenneth's fix: 4 Dec 2026 11:15 AM PST = 19:15 UTC = 5 Dec 08:15 NZDT on the SQL host.
    private static readonly DateTime HostFix = new(2026, 12, 5, 8, 15, 0);
    private static readonly DateTime PacificFix = new(2026, 12, 4, 11, 15, 0);

    private sealed class Svc(string? tenantZone, List<AvailableCourierPositionDto> rows, bool httpWithoutClaim = false, bool offsetThrows = false)
        : RouteViewerCourierService(Factory(), Resolver(), Branches.BranchTestDoubles.Unrestricted(),
            NullLogger<RouteViewerCourierService>.Instance, httpWithoutClaim ? HttpNoClaim() : Http(tenantZone))
    {
        public int OffsetQueries { get; private set; }

        protected override Task<List<AvailableCourierPositionDto>> QueryLastPositionAsync(int courierId) => Task.FromResult(rows);
        protected override Task<List<AvailableCourierPositionDto>> QueryEnvelopeAsync(
            decimal minLng, decimal minLat, decimal maxLng, decimal maxLat) => Task.FromResult(rows);
        protected override Task<int?> LookupJobCourierIdAsync(int jobId) => Task.FromResult<int?>(rows.FirstOrDefault()?.CourierId);
        protected override Task<int> QueryHostUtcOffsetMinutesAsync()
        {
            OffsetQueries++;
            return offsetThrows ? throw new InvalidOperationException("connection dropped") : Task.FromResult(NzdtOffsetMinutes);
        }

        private static IDbContextFactory<DynamicDespatchDbContext> Factory() => RouteViewerTestHarness.Factory(
            new DbContextOptionsBuilder<DespatchContext>().UseSqlServer("Server=unused;Database=unused;Trusted_Connection=True;").Options);

        private static INpScopeResolver Resolver()
        {
            var r = Substitute.For<INpScopeResolver>();
            r.ResolveAsync().Returns(new NpScope(true, null));
            return r;
        }

        // The production fallback: a signed-in user whose session carries no TimeZone claim.
        private static IHttpContextAccessor HttpNoClaim()
        {
            var http = Substitute.For<IHttpContextAccessor>();
            http.HttpContext.Returns(new DefaultHttpContext
            {
                User = new ClaimsPrincipal(new ClaimsIdentity([new Claim("ClientId", "1")], "test"))
            });
            return http;
        }

        private static IHttpContextAccessor? Http(string? zone)
        {
            if (zone is null) return null;
            var http = Substitute.For<IHttpContextAccessor>();
            http.HttpContext.Returns(new DefaultHttpContext
            {
                User = new ClaimsPrincipal(new ClaimsIdentity([new Claim("TimeZone", zone)], "test"))
            });
            return http;
        }
    }

    private static AvailableCourierPositionDto Row(int id, DateTime? ts) =>
        new() { CourierId = id, CourierCode = id.ToString(), VehicleType = "V", Latitude = 39.5m, Longitude = -119.8m, Timestamp = ts };

    [Theory]
    [InlineData("Pacific Standard Time")]   // Windows id, as the SSM TimeZone claim carries it
    [InlineData("America/Los_Angeles")]     // IANA id
    public void Host_NZ_clock_becomes_the_US_tenants_wall_clock(string zone)
    {
        var t = RouteViewerCourierService.HostClockToTenantClock(HostFix, NzdtOffsetMinutes, zone);

        Assert.Equal(PacificFix, t);
        Assert.Equal(DateTimeKind.Unspecified, t!.Value.Kind); // JSON keeps no offset, the label reads HH:mm as written
    }

    [Fact]
    public void NZ_tenant_on_an_NZ_host_is_unchanged_and_no_zone_or_an_unknown_zone_leaves_it_alone()
    {
        Assert.Equal(HostFix, RouteViewerCourierService.HostClockToTenantClock(HostFix, NzdtOffsetMinutes, "New Zealand Standard Time"));
        Assert.Equal(HostFix, RouteViewerCourierService.HostClockToTenantClock(HostFix, NzdtOffsetMinutes, null));
        Assert.Equal(HostFix, RouteViewerCourierService.HostClockToTenantClock(HostFix, NzdtOffsetMinutes, "Not/AZone"));
        Assert.Null(RouteViewerCourierService.HostClockToTenantClock(null, NzdtOffsetMinutes, "Pacific Standard Time"));
    }

    [Fact]
    public async Task Run_driver_car_position_carries_the_tenants_time()
    {
        var svc = new Svc("Pacific Standard Time", [Row(20, HostFix)]);

        var pos = await svc.GetCourierLastPositionAsync(20);

        Assert.Equal(PacificFix, pos!.Timestamp);
        Assert.Equal(1, svc.OffsetQueries);
    }

    [Fact]
    public async Task Track_position_carries_the_tenants_time()
    {
        var pos = await new Svc("Pacific Standard Time", [Row(20, HostFix)]).GetCourierPositionAsync(123);

        Assert.Equal(PacificFix, pos!.Timestamp);
    }

    [Fact]
    public async Task All_couriers_layer_shifts_every_row_with_one_offset_read()
    {
        var svc = new Svc("Pacific Standard Time", [Row(20, HostFix), Row(21, HostFix.AddMinutes(-30)), Row(22, null)]);

        var rows = await svc.GetAvailableCourierPositionsAsync(-180, -90, 180, 90);

        Assert.Equal([PacificFix, PacificFix.AddMinutes(-30), null], rows.Select(r => r.Timestamp));
        Assert.Equal(1, svc.OffsetQueries);
    }

    [Fact]
    public async Task No_TimeZone_claim_keeps_the_host_clock_and_skips_the_offset_query()
    {
        var svc = new Svc(null, [Row(20, HostFix)]);

        Assert.Equal(HostFix, (await svc.GetCourierLastPositionAsync(20))!.Timestamp);
        Assert.Equal(0, svc.OffsetQueries);
    }

    [Fact]
    public async Task Signed_in_user_without_a_TimeZone_claim_keeps_the_host_clock()
    {
        var svc = new Svc(null, [Row(20, HostFix)], httpWithoutClaim: true);

        Assert.Equal(HostFix, (await svc.GetCourierLastPositionAsync(20))!.Timestamp);
        Assert.Equal([HostFix], (await svc.GetAvailableCourierPositionsAsync(-180, -90, 180, 90)).Select(r => r.Timestamp));
        Assert.Equal(0, svc.OffsetQueries);
    }

    [Fact]
    public async Task Offset_read_failure_keeps_the_host_clock_instead_of_failing_the_map_call()
    {
        var svc = new Svc("Pacific Standard Time", [Row(20, HostFix)], offsetThrows: true);

        Assert.Equal(HostFix, (await svc.GetCourierLastPositionAsync(20))!.Timestamp);
        Assert.Equal(HostFix, (await svc.GetCourierPositionAsync(123))!.Timestamp);
        Assert.Equal([HostFix], (await svc.GetAvailableCourierPositionsAsync(-180, -90, 180, 90)).Select(r => r.Timestamp));
    }
}
