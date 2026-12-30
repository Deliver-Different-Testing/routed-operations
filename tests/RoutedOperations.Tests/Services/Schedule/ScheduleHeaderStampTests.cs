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
/// BE1: who last changed a schedule (tblBulkRunScheduleHeader.UpdatedUtc /
/// UpdatedBy). The point of the columns is that an operator can see who
/// switched a schedule off, so:
///   * every writer that really changes the schedule names the signed-in
///     user, not "RoutedOps";
///   * a call that changes nothing must NOT stamp, or it would overwrite the
///     name of whoever made the real change;
///   * create, copy and retire record the real user too.
/// Writers on the Sqlite harness go through the relational ExecuteUpdate
/// path; the bundle and override writers use InMemory (their existing test
/// shape) and so the fallback path.
/// </summary>
public class ScheduleHeaderStampTests : IDisposable
{
    private const string Ann = "ann@urgent.co.nz";
    private readonly List<DbConnection> _connections = [];

    public void Dispose()
    {
        foreach (var c in _connections) c.Dispose();
    }

    private static HttpContextAccessor Accessor(string? user, string? tenant = null)
    {
        var claims = new List<Claim>();
        if (user != null) claims.Add(new Claim(ClaimTypes.Name, user));
        if (tenant != null) claims.Add(new Claim("CurrentTenantID", tenant));
        return new HttpContextAccessor
        {
            HttpContext = new DefaultHttpContext
            {
                User = new ClaimsPrincipal(new ClaimsIdentity(claims, "test"))
            }
        };
    }

    private ScheduleService NewSqliteSvc(out DbContextOptions<DespatchContext> opts, string? user = Ann)
    {
        var (o, connection) = CockpitTestHarness.NewSqliteOptions();
        _connections.Add(connection);
        opts = o;
        var accessor = Accessor(user);
        return new ScheduleService(
            CockpitTestHarness.Factory(opts),
            NullLogger<ScheduleService>.Instance,
            new TenantScopedCache(new MemoryCache(new MemoryCacheOptions()), accessor),
            Substitute.For<IScheduleConverter>(),
            accessor);
    }

    private static ScheduleGroupUpsertRequest Request() => new()
    {
        Name = "Stamp Group",
        RegionId = 1,
        DayWindows =
        [
            new DayWindowUpsertRequest { DayOfWeek = 1, StartTime = "08:00", EndTime = "17:00", CutoffDay = 1, CutoffTime = "15:00" }
        ],
        Zones = [new ScheduleZoneUpsertRequest { Zone = 1, Active = true }],
        Linehauls = []
    };

    private static async Task<BulkRunScheduleHeader> HeaderAsync(DbContextOptions<DespatchContext> opts, int id)
    {
        await using var read = CockpitTestHarness.Context(opts);
        return await read.BulkRunScheduleHeaders.AsNoTracking().SingleAsync(h => h.ScheduleId == id);
    }

    private static async Task SeedClientsAsync(DbContextOptions<DespatchContext> opts, params int[] ids)
    {
        await using var seed = CockpitTestHarness.Context(opts);
        foreach (var id in ids)
        {
            seed.TucClients.Add(new TucClient { UcclId = id, UcclCode = $"C{id}", UcclName = $"Client {id}", UcclActive = true });
        }

        await seed.SaveChangesAsync();
    }

    private static void AssertStampedBy(BulkRunScheduleHeader h, string user)
    {
        Assert.Equal(user, h.UpdatedBy);
        Assert.NotNull(h.UpdatedUtc);
        Assert.True(h.UpdatedUtc > DateTime.UtcNow.AddMinutes(-1));
    }

    private static void AssertNotStamped(BulkRunScheduleHeader h)
    {
        Assert.Null(h.UpdatedBy);
        Assert.Null(h.UpdatedUtc);
    }

    // ─── The user helper ────────────────────────────────────────────────

    [Fact]
    public void User_falls_back_to_RoutedOps_when_nobody_is_signed_in()
    {
        Assert.Equal("RoutedOps", ScheduleHeaderStamp.UserName(null));
        Assert.Equal("RoutedOps", ScheduleHeaderStamp.UserName(new ClaimsPrincipal()));
        Assert.Equal("RoutedOps", ScheduleHeaderStamp.UserName(Accessor("   ").HttpContext!.User));
    }

    [Fact]
    public void User_is_trimmed_and_cut_to_the_100_character_column()
    {
        Assert.Equal(Ann, ScheduleHeaderStamp.UserName(Accessor("  " + Ann + " ").HttpContext!.User));
        var longName = new string('a', 150) + "@x.nz";
        var cut = ScheduleHeaderStamp.UserName(Accessor(longName).HttpContext!.User);
        Assert.Equal(100, cut.Length);
        Assert.Equal(longName[..100], cut);
    }

    // ─── Create, copy, retire ───────────────────────────────────────────

    [Fact]
    public async Task Create_records_the_user_and_leaves_Modified_empty()
    {
        var svc = NewSqliteSvc(out var opts);
        var created = await svc.UpsertAsync(Request());

        var h = await HeaderAsync(opts, created.ScheduleId);
        Assert.Equal(Ann, h.CreatedBy);
        AssertNotStamped(h);
        Assert.Equal(Ann, created.CreatedBy);
        Assert.Null(created.UpdatedBy);
    }

    [Fact]
    public async Task Copy_records_the_user_and_leaves_Modified_empty_on_the_copy()
    {
        var svc = NewSqliteSvc(out var opts);
        var source = await svc.UpsertAsync(Request());
        var copy = await svc.CopyAsync(new ScheduleCopyRequest { SourceScheduleId = source.ScheduleId, NewName = "Copied" });

        var h = await HeaderAsync(opts, copy.ScheduleId);
        Assert.Equal(Ann, h.CreatedBy);
        AssertNotStamped(h);
        // Copying reads the source; it must not move the source's Modified.
        AssertNotStamped(await HeaderAsync(opts, source.ScheduleId));
    }

    [Fact]
    public async Task Delete_records_the_user_as_RetiredBy()
    {
        var svc = NewSqliteSvc(out var opts);
        var created = await svc.UpsertAsync(Request());
        await svc.DeleteAsync(created.ScheduleId);

        Assert.Equal(Ann, (await HeaderAsync(opts, created.ScheduleId)).RetiredBy);
    }

    [Fact]
    public async Task No_signed_in_user_still_writes_RoutedOps()
    {
        var svc = NewSqliteSvc(out var opts, user: null);
        var created = await svc.UpsertAsync(Request());
        await svc.ToggleIsActiveAsync(created.ScheduleId, false);

        var h = await HeaderAsync(opts, created.ScheduleId);
        Assert.Equal("RoutedOps", h.CreatedBy);
        Assert.Equal("RoutedOps", h.UpdatedBy);
    }

    // ─── Writers that stamp ─────────────────────────────────────────────

    [Fact]
    public async Task Saving_an_existing_schedule_stamps_it_and_returns_the_stamp()
    {
        var svc = NewSqliteSvc(out var opts);
        var created = await svc.UpsertAsync(Request());

        var update = Request();
        update.ScheduleId = created.ScheduleId;
        update.Zones = [new ScheduleZoneUpsertRequest { Zone = 2, Active = true }];   // zones only
        var saved = await svc.UpsertAsync(update);

        AssertStampedBy(await HeaderAsync(opts, created.ScheduleId), Ann);
        Assert.Equal(Ann, saved.UpdatedBy);
        Assert.Equal(DateTimeKind.Utc, saved.UpdatedUtc!.Value.Kind);
        Assert.Equal(DateTimeKind.Utc, saved.CreatedUtc!.Value.Kind);
    }

    [Fact]
    public async Task Switching_a_schedule_off_stamps_it_and_the_detail_shows_who()
    {
        var svc = NewSqliteSvc(out var opts);
        var created = await svc.UpsertAsync(Request());

        await svc.ToggleIsActiveAsync(created.ScheduleId, false);

        var h = await HeaderAsync(opts, created.ScheduleId);
        Assert.False(h.IsActive);
        AssertStampedBy(h, Ann);
        var detail = await svc.GetDetailAsync(created.ScheduleId);
        Assert.Equal(Ann, detail.UpdatedBy);
        Assert.Equal(DateTimeKind.Utc, detail.UpdatedUtc!.Value.Kind);
    }

    [Fact]
    public async Task Toggling_auto_book_stamps_the_schedule()
    {
        var svc = NewSqliteSvc(out var opts);
        var created = await svc.UpsertAsync(Request());

        await svc.ToggleAutoBookAsync(created.ScheduleId);

        AssertStampedBy(await HeaderAsync(opts, created.ScheduleId), Ann);
    }

    [Fact]
    public async Task Attach_replace_and_detach_each_stamp_when_they_change_a_link()
    {
        var svc = NewSqliteSvc(out var opts);
        await SeedClientsAsync(opts, 41, 42);
        var created = await svc.UpsertAsync(Request());

        Assert.Equal(1, await svc.AttachClientsAsync(created.ScheduleId, [41]));
        AssertStampedBy(await HeaderAsync(opts, created.ScheduleId), Ann);

        var other = NewSqliteSvcOn(opts, "bob@urgent.co.nz");
        Assert.Equal((1, 1), await other.ReplaceClientsAsync(created.ScheduleId, [42]));
        AssertStampedBy(await HeaderAsync(opts, created.ScheduleId), "bob@urgent.co.nz");

        var third = NewSqliteSvcOn(opts, "cat@urgent.co.nz");
        Assert.Equal(1, await third.DetachClientAsync(created.ScheduleId, 42));
        AssertStampedBy(await HeaderAsync(opts, created.ScheduleId), "cat@urgent.co.nz");
    }

    // ─── No-ops do not stamp ────────────────────────────────────────────

    [Fact]
    public async Task Calls_that_change_nothing_leave_Modified_alone()
    {
        var svc = NewSqliteSvc(out var opts);
        await SeedClientsAsync(opts, 41, 42);
        var create = Request();
        create.ClientCodes = ["C41"];
        var created = await svc.UpsertAsync(create);
        AssertNotStamped(await HeaderAsync(opts, created.ScheduleId));

        Assert.Equal(0, await svc.AttachClientsAsync(created.ScheduleId, [41]));      // already linked
        Assert.Equal(0, await svc.DetachClientAsync(created.ScheduleId, 42));         // not linked
        Assert.Equal((0, 0), await svc.ReplaceClientsAsync(created.ScheduleId, [41])); // same set
        Assert.True(await svc.ToggleIsActiveAsync(created.ScheduleId, true));         // same value

        AssertNotStamped(await HeaderAsync(opts, created.ScheduleId));
    }

    [Fact]
    public async Task A_no_op_after_a_real_change_keeps_the_real_changer()
    {
        // The whole reason for the no-op rule: Ann switches it off, Bob's
        // later no-op must not take the credit.
        var svc = NewSqliteSvc(out var opts);
        var created = await svc.UpsertAsync(Request());
        await svc.ToggleIsActiveAsync(created.ScheduleId, false);

        await NewSqliteSvcOn(opts, "bob@urgent.co.nz").ToggleIsActiveAsync(created.ScheduleId, false);

        Assert.Equal(Ann, (await HeaderAsync(opts, created.ScheduleId)).UpdatedBy);
    }

    private static ScheduleService NewSqliteSvcOn(DbContextOptions<DespatchContext> opts, string user)
    {
        var accessor = Accessor(user);
        return new ScheduleService(
            CockpitTestHarness.Factory(opts),
            NullLogger<ScheduleService>.Instance,
            new TenantScopedCache(new MemoryCache(new MemoryCacheOptions()), accessor),
            Substitute.For<IScheduleConverter>(),
            accessor);
    }

    // ─── Bundles (InMemory) ─────────────────────────────────────────────

    private const int BundleId = 7;
    private const int MemberA = 1001;
    private const int MemberB = 1002;
    private const int Newcomer = 1003;

    private static ScheduleService NewInMemorySvc(out DbContextOptions<DespatchContext> opts, string user = Ann, string? tenant = null)
    {
        opts = CockpitTestHarness.NewInMemoryOptions();
        var accessor = Accessor(user, tenant);
        return new ScheduleService(
            CockpitTestHarness.Factory(opts),
            NullLogger<ScheduleService>.Instance,
            new TenantScopedCache(new MemoryCache(new MemoryCacheOptions()), accessor),
            Substitute.For<IScheduleConverter>(),
            accessor);
    }

    private static void Header(DynamicDespatchDbContext seed, int id)
    {
        seed.BulkRunScheduleHeaders.Add(new BulkRunScheduleHeader
        {
            ScheduleId = id, Name = $"S{id}", IsDefault = false, IsActive = true,
            CreatedUtc = DateTime.UtcNow, CreatedBy = "seed"
        });
        seed.TblBulkRunSchedules.Add(new TblBulkRunSchedule
        {
            Name = $"S{id}", ScheduleId = id, DayOfWeek = 1, Region = 1, SpeedId = 2,
            StartTime = TimeSpan.Parse("08:00"), EndTime = TimeSpan.Parse("17:00"), MaxJobs = 100
        });
    }

    private static async Task SeedBundleAsync(DbContextOptions<DespatchContext> opts)
    {
        await using var seed = CockpitTestHarness.Context(opts);
        Header(seed, MemberA);
        Header(seed, MemberB);
        Header(seed, Newcomer);
        seed.TucClients.Add(new TucClient { UcclId = 41, UcclCode = "C41", UcclName = "Client 41", UcclActive = true });
        seed.TucClients.Add(new TucClient { UcclId = 42, UcclCode = "C42", UcclName = "Client 42", UcclActive = true });
        seed.BulkRunScheduleBundles.Add(new BulkRunScheduleBundle
        {
            BundleId = BundleId, Name = "B", IsActive = true, CreatedUtc = DateTime.UtcNow, CreatedBy = "seed"
        });
        seed.BulkRunScheduleBundleMembers.Add(new BulkRunScheduleBundleMember { BundleId = BundleId, ScheduleId = MemberA });
        seed.BulkRunScheduleBundleMembers.Add(new BulkRunScheduleBundleMember { BundleId = BundleId, ScheduleId = MemberB });
        // 41 is already on A only.
        seed.ScheduleClients.Add(new ScheduleClient { ScheduleId = MemberA, ClientId = 41, CreatedUtc = DateTime.UtcNow, CreatedBy = "seed" });
        await seed.SaveChangesAsync();
    }

    [Fact]
    public async Task Bundle_attach_stamps_only_the_members_that_gained_a_link()
    {
        var svc = NewInMemorySvc(out var opts);
        await SeedBundleAsync(opts);

        // 41 is already on A, so only B gains a link.
        Assert.Equal(1, await svc.AttachClientsToBundleAsync(BundleId, [41]));

        AssertNotStamped(await HeaderAsync(opts, MemberA));
        AssertStampedBy(await HeaderAsync(opts, MemberB), Ann);
    }

    [Fact]
    public async Task Bundle_detach_stamps_only_the_members_that_lost_a_link()
    {
        var svc = NewInMemorySvc(out var opts);
        await SeedBundleAsync(opts);
        await using (var seed = CockpitTestHarness.Context(opts))
        {
            // A keeps a second client so the last-client guard does not fire.
            seed.ScheduleClients.Add(new ScheduleClient { ScheduleId = MemberA, ClientId = 42, CreatedUtc = DateTime.UtcNow, CreatedBy = "seed" });
            await seed.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        Assert.Equal(1, await svc.DetachClientFromBundleAsync(BundleId, 41));

        AssertStampedBy(await HeaderAsync(opts, MemberA), Ann);
        AssertNotStamped(await HeaderAsync(opts, MemberB));
    }

    [Fact]
    public async Task Bundle_membership_alone_does_not_stamp_but_linking_its_clients_does()
    {
        var svc = NewInMemorySvc(out var opts);
        await SeedBundleAsync(opts);

        await svc.AddBundleMembersAsync(BundleId, [Newcomer], linkExistingClients: false);
        AssertNotStamped(await HeaderAsync(opts, Newcomer));

        await svc.RemoveBundleMemberAsync(BundleId, Newcomer);
        await svc.AddBundleMembersAsync(BundleId, [Newcomer], linkExistingClients: true);
        AssertStampedBy(await HeaderAsync(opts, Newcomer), Ann);
        // The existing members did not change.
        AssertNotStamped(await HeaderAsync(opts, MemberA));
        AssertNotStamped(await HeaderAsync(opts, MemberB));
    }

    // ─── Overrides (InMemory) ───────────────────────────────────────────

    private static ScheduleOverridePutRequest CutoffOverride() => new(
        Schedule: new ScheduleScopeOverrideDto(3, null!, null!, null!, null!, null!, null!),
        Collection: null!,
        Delivery: null!);

    [Fact]
    public async Task Override_put_and_delete_stamp_but_a_delete_with_no_rows_does_not()
    {
        var _ = NewInMemorySvc(out var opts);
        await SeedBundleAsync(opts);
        var overrides = new ScheduleOverrideService(
            CockpitTestHarness.Factory(opts), NullLogger<ScheduleOverrideService>.Instance);

        await overrides.DeleteAsync(MemberB, 41, "bob@urgent.co.nz");   // nothing to delete
        AssertNotStamped(await HeaderAsync(opts, MemberB));

        await overrides.PutAsync(MemberB, 41, CutoffOverride(), Ann);
        AssertStampedBy(await HeaderAsync(opts, MemberB), Ann);

        await overrides.DeleteAsync(MemberB, 41, "bob@urgent.co.nz");
        AssertStampedBy(await HeaderAsync(opts, MemberB), "bob@urgent.co.nz");
    }

    [Fact]
    public async Task Override_save_refreshes_the_cached_list_row()
    {
        // Without the refresh the list would show the old Modified for up to
        // the 30 s cache TTL after an override save.
        var svc = NewInMemorySvc(out var opts, tenant: "1");
        await SeedBundleAsync(opts);
        var before = await svc.ListSummaryAsync(clientId: null, includeAllLive: true);
        Assert.Null(before.Single(s => s.ScheduleId == MemberB).UpdatedBy);

        var overrides = new ScheduleOverrideService(
            CockpitTestHarness.Factory(opts), NullLogger<ScheduleOverrideService>.Instance, svc);
        await overrides.PutAsync(MemberB, 41, CutoffOverride(), Ann);

        var after = await svc.ListSummaryAsync(clientId: null, includeAllLive: true);
        Assert.Equal(Ann, after.Single(s => s.ScheduleId == MemberB).UpdatedBy);
    }

    [Fact]
    public async Task Bundle_dtos_carry_CreatedUtc_as_utc_and_CreatedBy()
    {
        var svc = NewInMemorySvc(out var opts);
        await SeedBundleAsync(opts);

        var list = Assert.Single(await svc.ListScheduleBundlesAsync());
        Assert.Equal("seed", list.CreatedBy);
        Assert.Equal(DateTimeKind.Utc, list.CreatedUtc!.Value.Kind);
        var detail = await svc.GetBundleDetailAsync(BundleId);
        Assert.Equal("seed", detail.CreatedBy);
        Assert.Equal(DateTimeKind.Utc, detail.CreatedUtc!.Value.Kind);
    }
}
