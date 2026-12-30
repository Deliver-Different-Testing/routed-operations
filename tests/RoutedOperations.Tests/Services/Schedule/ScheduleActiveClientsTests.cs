using System.Data.Common;
using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging.Abstractions;
using RoutedOperations.Core.Application.Dtos.Schedule;
using RoutedOperations.Core.Application.Services.Branches;
using RoutedOperations.Core.Application.Services.Schedule;
using RoutedOperations.Core.Application.Utilities;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.Schedule;

/// <summary>
/// FE6: "All except" on Configure for clients sends every active client the
/// caller can see minus the exceptions. If the list behind it were cut short
/// (the old client search stops at 200), the schedule would be configured for
/// part of "all" and the rest skipped with no warning, which is why All except
/// was switched off on Urgent (2,786 active clients). So:
///   * GET active-clients returns every active, visible client, past 200;
///   * an inactive client is never part of "all";
///   * a branch-limited user gets only the clients they can see;
///   * the label is the one the client search shows, so a pick reads the same
///     in both lists;
///   * attaching about 2,800 ids at once links each once and skips the ones
///     already linked (relational provider, so the real IN / insert path runs).
/// </summary>
public class ScheduleActiveClientsTests : IDisposable
{
    private readonly List<DbConnection> _connections = [];

    public void Dispose()
    {
        foreach (var c in _connections) c.Dispose();
    }

    private static HttpContextAccessor Accessor() => new()
    {
        HttpContext = new DefaultHttpContext
        {
            User = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.Name, "ann@urgent.co.nz")], "test"))
        }
    };

    private static ScheduleService Svc(DbContextOptions<DespatchContext> opts, IBranchScopeGuard? guard = null)
    {
        var accessor = Accessor();
        return new ScheduleService(
            CockpitTestHarness.Factory(opts),
            NullLogger<ScheduleService>.Instance,
            new TenantScopedCache(new MemoryCache(new MemoryCacheOptions()), accessor),
            Substitute.For<IScheduleConverter>(),
            accessor,
            guard);
    }

    private DbContextOptions<DespatchContext> NewSqlite()
    {
        var (opts, connection) = CockpitTestHarness.NewSqliteOptions();
        _connections.Add(connection);
        return opts;
    }

    private static async Task SeedClientsAsync(DbContextOptions<DespatchContext> opts, IEnumerable<int> ids, bool active = true)
    {
        await using var seed = CockpitTestHarness.Context(opts);
        foreach (var id in ids)
        {
            seed.TucClients.Add(new TucClient { UcclId = id, UcclCode = $"C{id:D5}", UcclName = $"Client {id}", UcclActive = active });
        }

        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);
    }

    [Fact]
    public async Task Returns_every_active_client_past_the_200_search_cap_and_leaves_inactive_out()
    {
        var opts = NewSqlite();
        await SeedClientsAsync(opts, Enumerable.Range(1, 250));
        await SeedClientsAsync(opts, Enumerable.Range(901, 5), active: false);

        var all = await Svc(opts).ListActiveClientsAsync();

        Assert.Equal(250, all.Count);
        Assert.Equal(Enumerable.Range(1, 250), all.Select(c => c.Id).Order());
        Assert.DoesNotContain(all, c => c.Id > 900);
        // The search endpoint really does stop at 200, which is what broke All except.
        Assert.Equal(200, (await Svc(opts).SearchClientsAsync(null!, 1000)).Count);
    }

    [Fact]
    public async Task Label_matches_the_client_search_so_a_pick_reads_the_same_in_both()
    {
        var opts = NewSqlite();
        await SeedClientsAsync(opts, [42]);

        var fromAll = Assert.Single(await Svc(opts).ListActiveClientsAsync());
        var fromSearch = Assert.Single(await Svc(opts).SearchClientsAsync("C00042"));

        Assert.Equal(fromSearch, fromAll);
        Assert.Equal(new LookupItemDto(42, "C00042 Client 42"), fromAll);
    }

    [Fact]
    public async Task A_branch_limited_user_gets_only_the_clients_they_can_see()
    {
        var opts = NewSqlite();
        await SeedClientsAsync(opts, Enumerable.Range(1, 10));
        var visible = new[] { 2, 4, 6 };
        var guard = Substitute.For<IBranchScopeGuard>();
        guard.IsRestricted.Returns(true);
        guard.WhereClientVisibleAsync(Arg.Any<IQueryable<TucClient>>())
            .Returns(call => Task.FromResult(call.Arg<IQueryable<TucClient>>().Where(c => visible.Contains(c.UcclId))));

        var all = await Svc(opts, guard).ListActiveClientsAsync();

        Assert.Equal(visible, all.Select(c => c.Id).Order());
    }

    [Fact]
    public async Task A_client_group_is_not_named_after_a_client_the_user_cannot_see()
    {
        var opts = NewSqlite();
        await using (var seed = CockpitTestHarness.Context(opts))
        {
            // Two groups headed by clients 1 and 11; the user cannot see client 1.
            foreach (var (id, head) in new[] { (1, 1), (2, 1), (3, 1), (11, 11), (12, 11) })
            {
                seed.TucClients.Add(new TucClient
                {
                    UcclId = id, UcclCode = $"C{id:D5}", UcclName = $"Client {id}", UcclActive = true, UcclGroupId = head
                });
            }

            await seed.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        var guard = Substitute.For<IBranchScopeGuard>();
        guard.IsRestricted.Returns(true);
        guard.WhereClientVisibleAsync(Arg.Any<IQueryable<TucClient>>())
            .Returns(call => Task.FromResult(call.Arg<IQueryable<TucClient>>().Where(c => c.UcclId != 1)));

        Assert.Equal([1, 11], (await Svc(opts).SearchClientGroupsAsync(null!)).Select(g => g.GroupId).Order());
        var group = Assert.Single(await Svc(opts, guard).SearchClientGroupsAsync(null!));
        Assert.Equal(11, group.GroupId);
        Assert.Equal([11, 12], group.ClientIds);
    }

    [Fact]
    public async Task Attaching_about_2800_clients_links_each_once_and_skips_those_already_linked()
    {
        var opts = NewSqlite();
        var ids = Enumerable.Range(10_001, 2_800).ToList();
        await SeedClientsAsync(opts, ids);
        var svc = Svc(opts);
        var created = await svc.UpsertAsync(new ScheduleGroupUpsertRequest
        {
            Name = "Big attach",
            RegionId = 1,
            DayWindows =
            [
                new DayWindowUpsertRequest { DayOfWeek = 1, StartTime = "08:00", EndTime = "17:00", CutoffDay = 1, CutoffTime = "15:00" }
            ],
            Zones = [new ScheduleZoneUpsertRequest { Zone = 1, Active = true }],
            Linehauls = []
        });
        // 300 already on the schedule before the big attach.
        Assert.Equal(300, await svc.AttachClientsAsync(created.ScheduleId, ids.Take(300)));

        // The browser sends the whole set; a repeated id must not link twice.
        var added = await Svc(opts).AttachClientsAsync(created.ScheduleId, [.. ids, .. ids.Take(50)]);

        Assert.Equal(2_500, added);
        await using var read = CockpitTestHarness.Context(opts);
        var linked = await read.ScheduleClients.AsNoTracking()
            .Where(sc => sc.ScheduleId == created.ScheduleId)
            .Select(sc => sc.ClientId)
            .ToListAsync(TestContext.Current.CancellationToken);
        Assert.Equal(2_800, linked.Count);
        Assert.Equal(ids, linked.Order());
    }
}
