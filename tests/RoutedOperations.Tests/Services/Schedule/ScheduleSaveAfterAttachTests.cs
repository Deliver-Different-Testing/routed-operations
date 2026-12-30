using System.Data.Common;
using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging.Abstractions;
using RoutedOperations.Core.Application.Dtos.Schedule;
using RoutedOperations.Core.Application.Services.Schedule;
using RoutedOperations.Core.Application.Utilities;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.Schedule;

/// <summary>
/// FE5 gap 3b: in the drawer an operator can attach a client (its own request,
/// which stamps the header and so ticks OverridesVersion) and then press Save
/// on edits they made before the attach. That save must not fail the header's
/// optimistic-concurrency check: the attach is a real change, but it is not a
/// conflicting edit of the same fields, and the client sends no version.
///
/// Runs on the relational (Sqlite) harness so the UPDATE really carries the
/// rowversion predicate. Sqlite does not tick a rowversion by itself, so the
/// test moves OverridesVersion on by hand after the attach, the way SQL Server
/// does when ScheduleHeaderStamp writes the row.
/// </summary>
public class ScheduleSaveAfterAttachTests : IDisposable
{
    private const string Ann = "ann@urgent.co.nz";
    private readonly List<DbConnection> _connections = [];

    public void Dispose()
    {
        foreach (var c in _connections) c.Dispose();
    }

    private static HttpContextAccessor Accessor(string user) => new()
    {
        HttpContext = new DefaultHttpContext
        {
            User = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.Name, user)], "test"))
        }
    };

    private static ScheduleService Svc(DbContextOptions<DespatchContext> opts)
    {
        var accessor = Accessor(Ann);
        return new ScheduleService(
            CockpitTestHarness.Factory(opts),
            NullLogger<ScheduleService>.Instance,
            new TenantScopedCache(new MemoryCache(new MemoryCacheOptions()), accessor),
            Substitute.For<IScheduleConverter>(),
            accessor);
    }

    private DbContextOptions<DespatchContext> NewDb()
    {
        var (opts, connection) = CockpitTestHarness.NewSqliteOptions();
        _connections.Add(connection);
        return opts;
    }

    private static ScheduleGroupUpsertRequest Request() => new()
    {
        Name = "Drawer Group",
        RegionId = 1,
        DayWindows =
        [
            new DayWindowUpsertRequest { DayOfWeek = 1, StartTime = "08:00", EndTime = "17:00", CutoffDay = 1, CutoffTime = "15:00" }
        ],
        Zones = [new ScheduleZoneUpsertRequest { Zone = 1, Active = true }],
        Linehauls = []
    };

    private static async Task<byte[]> VersionAsync(DbContextOptions<DespatchContext> opts, int id)
    {
        await using var read = CockpitTestHarness.Context(opts);
        return await read.BulkRunScheduleHeaders.AsNoTracking()
            .Where(h => h.ScheduleId == id).Select(h => h.OverridesVersion).SingleAsync();
    }

    [Fact]
    public async Task A_save_right_after_an_attach_does_not_fail_on_the_header_rowversion()
    {
        var opts = NewDb();
        await using (var seed = CockpitTestHarness.Context(opts))
        {
            seed.TucClients.Add(new TucClient { UcclId = 41, UcclCode = "C41", UcclName = "Client 41", UcclActive = true });
            await seed.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        var created = await Svc(opts).UpsertAsync(Request());
        var before = await VersionAsync(opts, created.ScheduleId);

        // The drawer's attach, then the tick SQL Server gives the header row.
        Assert.Equal(1, await Svc(opts).AttachClientsAsync(created.ScheduleId, [41]));
        await using (var bump = CockpitTestHarness.Context(opts))
        {
            await bump.Database.ExecuteSqlRawAsync(
                "UPDATE tblBulkRunScheduleHeader SET OverridesVersion = randomblob(8) WHERE ScheduleId = {0}",
                [created.ScheduleId], TestContext.Current.CancellationToken);
        }
        Assert.NotEqual(before, await VersionAsync(opts, created.ScheduleId));

        // The edits the operator made before the attach: a header field and a zone.
        var edit = Request();
        edit.ScheduleId = created.ScheduleId;
        edit.Name = "Drawer Group renamed";
        edit.Zones = [new ScheduleZoneUpsertRequest { Zone = 2, Active = true }];
        // The drawer sends the client codes of the detail it refetched after
        // the attach (ScheduleDetailModal submit: clientCodes from data).
        edit.ClientCodes = [.. (await Svc(opts).GetDetailAsync(created.ScheduleId)).ClientCodes];
        var saved = await Svc(opts).UpsertAsync(edit);

        Assert.Equal("Drawer Group renamed", saved.Name);
        await using var check = CockpitTestHarness.Context(opts);
        var header = await check.BulkRunScheduleHeaders.AsNoTracking()
            .SingleAsync(h => h.ScheduleId == created.ScheduleId, TestContext.Current.CancellationToken);
        Assert.Equal("Drawer Group renamed", header.Name);
        // The attach survives the save: the save does not drop the client link.
        var detail = await Svc(opts).GetDetailAsync(created.ScheduleId);
        Assert.Contains(41, detail.ClientIds);
    }
}
