// #1169: Close and Reply must stamp the tenant's wall clock. Before the fix
// they used DateTime.Now, i.e. the pod clock (UTC in AWS, NZ on a dev box),
// so a US tenant's Closed time and reply stamp were hours off. These run on
// SQLite because CloseEventAsync / AddEventReplyAsync use ExecuteUpdateAsync,
// which InMemory cannot translate.
using System.Globalization;
using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging.Abstractions;
using RoutedOperations.Core.Application.Services.Np;
using RoutedOperations.Core.Application.Services.RouteViewer;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.RouteViewer;

public class RouteViewerEventServiceTenantTimeTests
{
    private const string UsTenantZone = "America/Los_Angeles";

    private static DateTime PacificNow() =>
        TimeZoneInfo.ConvertTimeFromUtc(DateTime.UtcNow, TimeZoneInfo.FindSystemTimeZoneById(UsTenantZone));

    private static async Task<(RouteViewerEventService Svc, Microsoft.EntityFrameworkCore.DbContextOptions<DespatchContext> Opts, IDisposable Conn)> NewUsTenant()
    {
        var (opts, conn) = CockpitTestHarness.NewSqliteOptions();
        await using (var seed = CockpitTestHarness.Context(opts))
        {
            seed.TblBulkEvents.Add(new TblBulkEvent
            {
                BulkEventId = 5,
                Notes = "original",
                Created = new DateTime(2026, 12, 3, 14, 23, 0),
                EventDate = new DateOnly(2026, 12, 3)
            });
            await seed.SaveChangesAsync();
        }
        var factory = CockpitTestHarness.Factory(opts);
        var resolver = Substitute.For<INpScopeResolver>();
        resolver.ResolveAsync().Returns(new NpScope(true, null));
        var http = Substitute.For<IHttpContextAccessor>();
        http.HttpContext.Returns(new DefaultHttpContext
        {
            User = new ClaimsPrincipal(new ClaimsIdentity([new Claim("TimeZone", UsTenantZone)], "test"))
        });
        var svc = new RouteViewerEventService(factory, resolver, Branches.BranchTestDoubles.Unrestricted(),
            new SqlTimeZoneNormalizer(factory), http, NullLogger<RouteViewerEventService>.Instance);
        return (svc, opts, conn);
    }

    // The tolerance is 2 minutes; the Pacific offset is 7-8 hours from UTC and
    // 20-21 hours from NZ, so a pod-clock stamp can never fall inside it.
    private static void AssertPacificNow(DateTime stamped) =>
        Assert.InRange(stamped, PacificNow().AddMinutes(-2), PacificNow().AddMinutes(2));

    [Fact]
    public async Task Close_UsTenant_ClosedDateIsPacificWallClock()
    {
        var (svc, opts, conn) = await NewUsTenant();
        using var _ = conn;

        Assert.True(await svc.CloseEventAsync(5, "kenneth"));

        await using var check = CockpitTestHarness.Context(opts);
        var ev = (await check.TblBulkEvents.FindAsync(5))!;
        AssertPacificNow(ev.ClosedDate!.Value);
        Assert.Equal("kenneth", ev.ClosedByName);
    }

    [Fact]
    public async Task Reply_UsTenant_StampIsPacificWallClock()
    {
        var (svc, opts, conn) = await NewUsTenant();
        using var _ = conn;

        Assert.True(await svc.AddEventReplyAsync(5, "called the client", "kenneth"));

        await using var check = CockpitTestHarness.Context(opts);
        var notes = (await check.TblBulkEvents.FindAsync(5))!.Notes;
        // Format is "{note} - dd/MM/yy HH:mm via RunViewer user {who}\n{old}".
        var match = System.Text.RegularExpressions.Regex.Match(notes,
            @"^called the client - (\d{2}/\d{2}/\d{2} \d{2}:\d{2}) via RunViewer user kenneth\noriginal$");
        Assert.True(match.Success, notes);
        var stamped = DateTime.ParseExact(match.Groups[1].Value, "dd/MM/yy HH:mm", CultureInfo.InvariantCulture);
        // The stamp has minute precision, so widen the lower bound by a minute.
        Assert.InRange(stamped, PacificNow().AddMinutes(-3), PacificNow().AddMinutes(2));
    }
}
