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
/// Part F (migration 20261230120000): who last changed a schedule or a
/// bundle (ModifiedBy = the signed-in user's ContactID, ModifiedDate UTC).
/// The point of the columns is that an operator can see who switched a
/// schedule off, so:
///   * every writer that really changes the row stamps the ContactID;
///   * a call with no usable ContactID still saves but leaves both columns
///     as they were, because a made-up name is worse than no history;
///   * a call that changes nothing must NOT stamp, or it would take the
///     credit from whoever made the real change.
/// Writers on the Sqlite harness go through the relational ExecuteUpdate
/// path; the bundle and override writers use InMemory (their existing test
/// shape) and so the fallback path.
/// </summary>
public class ScheduleHeaderStampTests : IDisposable
{
    private const string AnnEmail = "ann@urgent.co.nz";
    private const int Ann = 501;   // seeded with a first name + surname
    private const int Bob = 502;   // seeded with a UserName only
    private const int Cat = 503;   // no tucClientContact row at all
    private readonly List<DbConnection> _connections = [];

    public void Dispose()
    {
        foreach (var c in _connections) c.Dispose();
    }

    /// <summary>A principal with an email name and, when given, a raw ContactID claim.</summary>
    private static HttpContextAccessor Accessor(string? contactId, string? tenant = null, string? name = AnnEmail)
    {
        var claims = new List<Claim>();
        if (name != null) claims.Add(new Claim(ClaimTypes.Name, name));
        if (contactId != null) claims.Add(new Claim("ContactID", contactId));
        if (tenant != null) claims.Add(new Claim("CurrentTenantID", tenant));
        return new HttpContextAccessor
        {
            HttpContext = new DefaultHttpContext
            {
                User = new ClaimsPrincipal(new ClaimsIdentity(claims, "test"))
            }
        };
    }

    private static ScheduleService Svc(DbContextOptions<DespatchContext> opts, string? contactId, string? tenant = null, string? name = AnnEmail)
    {
        var accessor = Accessor(contactId, tenant, name);
        return new ScheduleService(
            CockpitTestHarness.Factory(opts),
            NullLogger<ScheduleService>.Instance,
            new TenantScopedCache(new MemoryCache(new MemoryCacheOptions()), accessor),
            Substitute.For<IScheduleConverter>(),
            accessor);
    }

    private ScheduleService NewSqliteSvc(out DbContextOptions<DespatchContext> opts, string? contactId = "501", string? name = AnnEmail)
    {
        var (o, connection) = CockpitTestHarness.NewSqliteOptions();
        _connections.Add(connection);
        opts = o;
        SeedContactsAsync(opts).GetAwaiter().GetResult();
        return Svc(opts, contactId, name: name);
    }

    private static async Task SeedContactsAsync(DbContextOptions<DespatchContext> opts)
    {
        await using var seed = CockpitTestHarness.Context(opts);
        seed.TucClientContacts.Add(new TucClientContact { UcctId = Ann, UcctFirstname = "Ann", UcctSurname = "Smith", UcctEmail = AnnEmail, UserName = "ann.s", Active = true });
        seed.TucClientContacts.Add(new TucClientContact { UcctId = Bob, UcctFirstname = " ", UcctSurname = "", UcctEmail = "bob@urgent.co.nz", UserName = "bob.u", Active = true });
        await seed.SaveChangesAsync();
    }

    /// <summary>A schedule with no history, so a later stamp can only come
    /// from the call under test: created, then its create stamp cleared.</summary>
    private static async Task<ScheduleGroupDto> CreateUnstampedAsync(
        ScheduleService svc, DbContextOptions<DespatchContext> opts, ScheduleGroupUpsertRequest? request = null)
    {
        var created = await svc.UpsertAsync(request ?? Request());
        await using var ctx = CockpitTestHarness.Context(opts);
        await ctx.BulkRunScheduleHeaders.Where(h => h.ScheduleId == created.ScheduleId)
            .ExecuteUpdateAsync(u => u.SetProperty(h => h.ModifiedBy, (int?)null).SetProperty(h => h.ModifiedDate, (DateTime?)null));
        return created;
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

    private static async Task<BulkRunScheduleBundle> BundleAsync(DbContextOptions<DespatchContext> opts, int id)
    {
        await using var read = CockpitTestHarness.Context(opts);
        return await read.BulkRunScheduleBundles.AsNoTracking().SingleAsync(b => b.BundleId == id);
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

    private static void AssertStampedBy(int? modifiedBy, DateTime? modifiedDate, int contactId)
    {
        Assert.Equal(contactId, modifiedBy);
        Assert.NotNull(modifiedDate);
        Assert.True(modifiedDate > DateTime.UtcNow.AddMinutes(-1));
        // datetime2(0): whole seconds only.
        Assert.Equal(0, modifiedDate!.Value.Ticks % TimeSpan.TicksPerSecond);
    }

    private static void AssertStampedBy(BulkRunScheduleHeader h, int contactId) =>
        AssertStampedBy(h.ModifiedBy, h.ModifiedDate, contactId);

    private static void AssertNotStamped(BulkRunScheduleHeader h)
    {
        Assert.Null(h.ModifiedBy);
        Assert.Null(h.ModifiedDate);
    }

    private static void AssertNotStamped(BulkRunScheduleBundle b)
    {
        Assert.Null(b.ModifiedBy);
        Assert.Null(b.ModifiedDate);
    }

    // ─── The helpers ────────────────────────────────────────────────────

    [Fact]
    public void ContactId_is_the_positive_ContactID_claim_or_null()
    {
        Assert.Equal(501, ScheduleHeaderStamp.ContactId(Accessor("501").HttpContext!.User));
        Assert.Null(ScheduleHeaderStamp.ContactId(null));
        Assert.Null(ScheduleHeaderStamp.ContactId(new ClaimsPrincipal()));
        Assert.Null(ScheduleHeaderStamp.ContactId(Accessor(null).HttpContext!.User));
        Assert.Null(ScheduleHeaderStamp.ContactId(Accessor("abc").HttpContext!.User));
        Assert.Null(ScheduleHeaderStamp.ContactId(Accessor("0").HttpContext!.User));
        Assert.Null(ScheduleHeaderStamp.ContactId(Accessor("-1").HttpContext!.User));
    }

    [Fact]
    public void UserName_for_the_text_columns_is_trimmed_and_cut_to_100()
    {
        // CreatedBy / RetiredBy are text and keep their "RoutedOps" fallback;
        // only the Modified stamp lost it.
        Assert.Equal("RoutedOps", ScheduleHeaderStamp.UserName(null));
        Assert.Equal(AnnEmail, ScheduleHeaderStamp.UserName(Accessor(null, name: "  " + AnnEmail + " ").HttpContext!.User));
        var longName = new string('a', 150) + "@x.nz";
        Assert.Equal(longName[..100], ScheduleHeaderStamp.UserName(Accessor(null, name: longName).HttpContext!.User));
    }

    [Fact]
    public void AuditNames_display_is_first_and_surname_then_UserName_then_null()
    {
        Assert.Equal("Ann Smith", AuditNames.Display(" Ann ", "Smith ", "ann.s"));
        Assert.Equal("Ann", AuditNames.Display("Ann", null, "ann.s"));
        Assert.Equal("bob.u", AuditNames.Display(" ", "", " bob.u "));
        Assert.Null(AuditNames.Display(null, null, "  "));
    }

    // ─── Create, copy, retire ───────────────────────────────────────────

    [Fact]
    public async Task Create_records_the_user_as_creator_and_changer()
    {
        var svc = NewSqliteSvc(out var opts);
        var created = await svc.UpsertAsync(Request());

        var h = await HeaderAsync(opts, created.ScheduleId);
        Assert.Equal(AnnEmail, h.CreatedBy);
        AssertStampedBy(h, Ann);
        Assert.Equal(AnnEmail, created.CreatedBy);
        Assert.Equal(Ann, created.ModifiedBy);
        Assert.Equal("Ann Smith", created.ModifiedByName);
    }

    [Fact]
    public async Task Copy_stamps_the_copy_and_not_the_source()
    {
        var svc = NewSqliteSvc(out var opts);
        var source = await CreateUnstampedAsync(svc, opts);
        var copy = await svc.CopyAsync(new ScheduleCopyRequest { SourceScheduleId = source.ScheduleId, NewName = "Copied" });

        var h = await HeaderAsync(opts, copy.ScheduleId);
        Assert.Equal(AnnEmail, h.CreatedBy);
        AssertStampedBy(h, Ann);
        // Copying reads the source; it must not move the source's Modified.
        AssertNotStamped(await HeaderAsync(opts, source.ScheduleId));
    }

    [Fact]
    public async Task Delete_records_the_user_as_RetiredBy()
    {
        var svc = NewSqliteSvc(out var opts);
        var created = await svc.UpsertAsync(Request());
        await svc.DeleteAsync(created.ScheduleId);

        Assert.Equal(AnnEmail, (await HeaderAsync(opts, created.ScheduleId)).RetiredBy);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("abc")]
    [InlineData("0")]
    [InlineData("-1")]
    public async Task Without_a_usable_ContactID_the_save_goes_through_and_Modified_stays_empty(string? contactId)
    {
        var svc = NewSqliteSvc(out var opts, contactId);
        var created = await svc.UpsertAsync(Request());

        var update = Request();
        update.ScheduleId = created.ScheduleId;
        update.Zones = [new ScheduleZoneUpsertRequest { Zone = 2, Active = true }];
        await svc.UpsertAsync(update);
        Assert.False(await svc.ToggleIsActiveAsync(created.ScheduleId, false));
        await svc.ToggleAutoBookAsync(created.ScheduleId);

        var h = await HeaderAsync(opts, created.ScheduleId);
        Assert.False(h.IsActive);          // the writes landed
        AssertNotStamped(h);               // but nobody was credited
    }

    [Fact]
    public async Task Without_a_ContactID_an_earlier_stamp_is_kept()
    {
        var svc = NewSqliteSvc(out var opts);
        var created = await svc.UpsertAsync(Request());
        await svc.ToggleIsActiveAsync(created.ScheduleId, false);
        var first = await HeaderAsync(opts, created.ScheduleId);

        await Svc(opts, contactId: null).ToggleIsActiveAsync(created.ScheduleId, true);

        var h = await HeaderAsync(opts, created.ScheduleId);
        Assert.True(h.IsActive);
        Assert.Equal(Ann, h.ModifiedBy);
        Assert.Equal(first.ModifiedDate, h.ModifiedDate);
    }

    // ─── Writers that stamp ─────────────────────────────────────────────

    [Fact]
    public async Task Saving_an_existing_schedule_stamps_it_and_returns_the_stamp_with_the_name()
    {
        var svc = NewSqliteSvc(out var opts);
        var created = await CreateUnstampedAsync(svc, opts);

        var update = Request();
        update.ScheduleId = created.ScheduleId;
        update.Zones = [new ScheduleZoneUpsertRequest { Zone = 2, Active = true }];   // zones only
        var saved = await svc.UpsertAsync(update);

        AssertStampedBy(await HeaderAsync(opts, created.ScheduleId), Ann);
        Assert.Equal(Ann, saved.ModifiedBy);
        Assert.Equal("Ann Smith", saved.ModifiedByName);
        Assert.Equal(DateTimeKind.Utc, saved.ModifiedDate!.Value.Kind);
        Assert.Equal(DateTimeKind.Utc, saved.CreatedUtc!.Value.Kind);
    }

    [Fact]
    public async Task Saving_an_existing_schedule_unchanged_does_not_stamp()
    {
        var svc = NewSqliteSvc(out var opts);
        var created = await CreateUnstampedAsync(svc, opts);

        var same = Request();
        same.ScheduleId = created.ScheduleId;
        await svc.UpsertAsync(same);

        AssertNotStamped(await HeaderAsync(opts, created.ScheduleId));
    }

    /// <summary>Stands in for uspScheduleConvert / uspScheduleUnconvert: the
    /// detail row goes at the start of a save and comes back at the end.</summary>
    private static ScheduleService CollapsingSvc(DbContextOptions<DespatchContext> opts, byte defaultAhead)
    {
        var converter = Substitute.For<IScheduleConverter>();
        converter.UnconvertAsync(Arg.Any<DbContext>(), Arg.Any<int>()).Returns(async ci =>
        {
            var id = ci.ArgAt<int>(1);
            await ci.ArgAt<DbContext>(0).Set<BulkRunScheduleDetail>().Where(d => d.ScheduleId == id).ExecuteDeleteAsync();
        });
        converter.ConvertAsync(Arg.Any<DbContext>(), Arg.Any<int>(), Arg.Any<bool>(), Arg.Any<string>()).Returns(async ci =>
        {
            var ctx = ci.ArgAt<DbContext>(0);
            var id = ci.ArgAt<int>(1);
            var row = new BulkRunScheduleDetail
            {
                ScheduleId = id, WeekDays = "1000000", CutoffDayUnit = "W", OccurrencesAhead = defaultAhead,
                CreatedUtc = DateTime.UtcNow, CreatedBy = "test"
            };
            ctx.Set<BulkRunScheduleDetail>().Add(row);
            await ctx.SaveChangesAsync();
            // The procedure writes behind the change tracker.
            ctx.Entry(row).State = EntityState.Detached;
            return new ScheduleConvertResult { ScheduleId = id, CanConvert = true, Committed = true };
        });
        var accessor = Accessor("501");
        return new ScheduleService(
            CockpitTestHarness.Factory(opts), NullLogger<ScheduleService>.Instance,
            new TenantScopedCache(new MemoryCache(new MemoryCacheOptions()), accessor), converter, accessor);
    }

    [Fact]
    public async Task Saving_a_collapsed_schedule_unchanged_does_not_stamp_but_a_new_runs_ahead_does()
    {
        NewSqliteSvc(out var opts);
        // One service per save, as in the app: a request never saves twice.
        var created = await CreateUnstampedAsync(CollapsingSvc(opts, defaultAhead: 5), opts);
        Assert.True(created.IsCollapsed);

        var same = Request();
        same.ScheduleId = created.ScheduleId;
        same.OccurrencesAhead = 5;
        await CollapsingSvc(opts, defaultAhead: 5).UpsertAsync(same);
        AssertNotStamped(await HeaderAsync(opts, created.ScheduleId));

        same.OccurrencesAhead = 9;
        await CollapsingSvc(opts, defaultAhead: 5).UpsertAsync(same);
        AssertStampedBy(await HeaderAsync(opts, created.ScheduleId), Ann);
    }

    [Fact]
    public async Task An_unchanged_save_that_collapses_an_old_shape_schedule_does_not_stamp()
    {
        var plain = NewSqliteSvc(out var opts);
        var created = await CreateUnstampedAsync(plain, opts);
        Assert.False(created.IsCollapsed);

        var same = Request();
        same.ScheduleId = created.ScheduleId;
        var saved = await CollapsingSvc(opts, defaultAhead: 5).UpsertAsync(same);

        Assert.True(saved.IsCollapsed);
        AssertNotStamped(await HeaderAsync(opts, created.ScheduleId));
    }

    [Fact]
    public async Task Switching_a_schedule_off_stamps_it_and_the_detail_shows_who()
    {
        var svc = NewSqliteSvc(out var opts);
        var created = await CreateUnstampedAsync(svc, opts);

        await svc.ToggleIsActiveAsync(created.ScheduleId, false);

        var h = await HeaderAsync(opts, created.ScheduleId);
        Assert.False(h.IsActive);
        AssertStampedBy(h, Ann);
        var detail = await svc.GetDetailAsync(created.ScheduleId);
        Assert.Equal(Ann, detail.ModifiedBy);
        Assert.Equal("Ann Smith", detail.ModifiedByName);
        Assert.Equal(DateTimeKind.Utc, detail.ModifiedDate!.Value.Kind);
    }

    [Fact]
    public async Task The_name_falls_back_to_UserName_and_is_null_when_the_contact_is_missing()
    {
        var svc = NewSqliteSvc(out var opts);
        var created = await CreateUnstampedAsync(svc, opts);

        await Svc(opts, "502").ToggleIsActiveAsync(created.ScheduleId, false);
        var bob = await svc.GetDetailAsync(created.ScheduleId);
        Assert.Equal(Bob, bob.ModifiedBy);
        Assert.Equal("bob.u", bob.ModifiedByName);

        await Svc(opts, "503").ToggleIsActiveAsync(created.ScheduleId, true);
        var cat = await svc.GetDetailAsync(created.ScheduleId);
        Assert.Equal(Cat, cat.ModifiedBy);
        Assert.Null(cat.ModifiedByName);
        Assert.NotNull(cat.ModifiedDate);
    }

    [Fact]
    public async Task Toggling_auto_book_stamps_the_schedule()
    {
        var svc = NewSqliteSvc(out var opts);
        var created = await CreateUnstampedAsync(svc, opts);

        await svc.ToggleAutoBookAsync(created.ScheduleId);

        AssertStampedBy(await HeaderAsync(opts, created.ScheduleId), Ann);
    }

    [Fact]
    public async Task Attach_replace_and_detach_each_stamp_when_they_change_a_link()
    {
        var svc = NewSqliteSvc(out var opts);
        await SeedClientsAsync(opts, 41, 42);
        var created = await CreateUnstampedAsync(svc, opts);

        Assert.Equal(1, await svc.AttachClientsAsync(created.ScheduleId, [41]));
        AssertStampedBy(await HeaderAsync(opts, created.ScheduleId), Ann);

        Assert.Equal((1, 1), await Svc(opts, "502").ReplaceClientsAsync(created.ScheduleId, [42]));
        AssertStampedBy(await HeaderAsync(opts, created.ScheduleId), Bob);

        Assert.Equal(1, await Svc(opts, "503").DetachClientAsync(created.ScheduleId, 42));
        AssertStampedBy(await HeaderAsync(opts, created.ScheduleId), Cat);
    }

    [Fact]
    public async Task The_list_summary_carries_the_stamp_and_name_from_one_lookup()
    {
        var svc = NewSqliteSvc(out var opts);
        var created = await CreateUnstampedAsync(svc, opts);
        await svc.ToggleIsActiveAsync(created.ScheduleId, false);

        var row = (await svc.ListSummaryAsync(clientId: null, includeAllLive: true))
            .Single(s => s.ScheduleId == created.ScheduleId);
        Assert.Equal(Ann, row.ModifiedBy);
        Assert.Equal("Ann Smith", row.ModifiedByName);
        Assert.Equal(DateTimeKind.Utc, row.ModifiedDate!.Value.Kind);
    }

    // ─── No-ops do not stamp ────────────────────────────────────────────

    [Fact]
    public async Task Calls_that_change_nothing_leave_Modified_alone()
    {
        var svc = NewSqliteSvc(out var opts);
        await SeedClientsAsync(opts, 41, 42);
        var create = Request();
        create.ClientCodes = ["C41"];
        var created = await CreateUnstampedAsync(svc, opts, create);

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

        await Svc(opts, "502").ToggleIsActiveAsync(created.ScheduleId, false);

        Assert.Equal(Ann, (await HeaderAsync(opts, created.ScheduleId)).ModifiedBy);
    }

    // ─── Bundles (InMemory) ─────────────────────────────────────────────

    private const int BundleId = 7;
    private const int MemberA = 1001;
    private const int MemberB = 1002;
    private const int Newcomer = 1003;

    private static ScheduleService NewInMemorySvc(out DbContextOptions<DespatchContext> opts, string? contactId = "501", string? tenant = null)
    {
        opts = CockpitTestHarness.NewInMemoryOptions();
        SeedContactsAsync(opts).GetAwaiter().GetResult();
        return Svc(opts, contactId, tenant);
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
            BundleId = BundleId, Name = "B", Description = "d", IsActive = true, CreatedUtc = DateTime.UtcNow, CreatedBy = "seed"
        });
        seed.BulkRunScheduleBundleMembers.Add(new BulkRunScheduleBundleMember { BundleId = BundleId, ScheduleId = MemberA });
        seed.BulkRunScheduleBundleMembers.Add(new BulkRunScheduleBundleMember { BundleId = BundleId, ScheduleId = MemberB });
        // 41 is already on A only.
        seed.ScheduleClients.Add(new ScheduleClient { ScheduleId = MemberA, ClientId = 41, CreatedUtc = DateTime.UtcNow, CreatedBy = "seed" });
        await seed.SaveChangesAsync();
    }

    [Fact]
    public async Task Bundle_attach_stamps_only_the_members_that_gained_a_link_not_the_bundle()
    {
        var svc = NewInMemorySvc(out var opts);
        await SeedBundleAsync(opts);

        // 41 is already on A, so only B gains a link.
        Assert.Equal(1, await svc.AttachClientsToBundleAsync(BundleId, [41]));

        AssertNotStamped(await HeaderAsync(opts, MemberA));
        AssertStampedBy(await HeaderAsync(opts, MemberB), Ann);
        // D8: client links are schedule rows, not the bundle row.
        AssertNotStamped(await BundleAsync(opts, BundleId));
    }

    [Fact]
    public async Task Bundle_detach_stamps_only_the_members_that_lost_a_link_not_the_bundle()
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
        AssertNotStamped(await BundleAsync(opts, BundleId));
    }

    [Fact]
    public async Task Bundle_membership_alone_does_not_stamp_a_schedule_but_linking_its_clients_does()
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

    [Fact]
    public async Task Creating_a_bundle_stamps_it()
    {
        var svc = NewInMemorySvc(out var opts);
        await SeedBundleAsync(opts);

        var id = await svc.CreateBundleAsync("New bundle", "x", [MemberA]);

        var b = await BundleAsync(opts, id);
        AssertStampedBy(b.ModifiedBy, b.ModifiedDate, Ann);
    }

    [Fact]
    public async Task Renaming_a_bundle_stamps_it_but_saving_it_unchanged_does_not()
    {
        var svc = NewInMemorySvc(out var opts);
        await SeedBundleAsync(opts);

        await svc.UpdateBundleAsync(BundleId, " B ", " d ");   // trims to the stored values
        AssertNotStamped(await BundleAsync(opts, BundleId));

        await svc.UpdateBundleAsync(BundleId, "B renamed", "d");
        var renamed = await BundleAsync(opts, BundleId);
        AssertStampedBy(renamed.ModifiedBy, renamed.ModifiedDate, Ann);

        await Svc(opts, "502").UpdateBundleAsync(BundleId, "B renamed", "new description");
        var described = await BundleAsync(opts, BundleId);
        AssertStampedBy(described.ModifiedBy, described.ModifiedDate, Bob);
    }

    [Fact]
    public async Task Adding_and_removing_members_stamps_the_bundle_only_when_membership_changes()
    {
        var svc = NewInMemorySvc(out var opts);
        await SeedBundleAsync(opts);

        Assert.Equal(0, await svc.AddBundleMembersAsync(BundleId, [MemberA]));   // already a member
        Assert.Equal(0, await svc.RemoveBundleMemberAsync(BundleId, Newcomer));  // not a member
        AssertNotStamped(await BundleAsync(opts, BundleId));

        Assert.Equal(1, await svc.AddBundleMembersAsync(BundleId, [Newcomer]));
        var added = await BundleAsync(opts, BundleId);
        AssertStampedBy(added.ModifiedBy, added.ModifiedDate, Ann);

        Assert.Equal(1, await Svc(opts, "502").RemoveBundleMemberAsync(BundleId, Newcomer));
        var removed = await BundleAsync(opts, BundleId);
        AssertStampedBy(removed.ModifiedBy, removed.ModifiedDate, Bob);
    }

    [Fact]
    public async Task Bundle_writes_without_a_ContactID_go_through_unstamped()
    {
        var svc = NewInMemorySvc(out var opts, contactId: "abc");
        await SeedBundleAsync(opts);

        var id = await svc.CreateBundleAsync("Anon", null, null);
        await svc.UpdateBundleAsync(BundleId, "B renamed", "d");
        await svc.AddBundleMembersAsync(BundleId, [Newcomer]);
        await svc.RemoveBundleMemberAsync(BundleId, MemberA);

        AssertNotStamped(await BundleAsync(opts, id));
        var b = await BundleAsync(opts, BundleId);
        Assert.Equal("B renamed", b.Name);
        AssertNotStamped(b);
    }

    [Fact]
    public async Task Bundle_dtos_carry_created_and_modified_with_the_name()
    {
        var svc = NewInMemorySvc(out var opts);
        await SeedBundleAsync(opts);

        var untouched = Assert.Single(await svc.ListScheduleBundlesAsync());
        Assert.Null(untouched.ModifiedBy);
        Assert.Null(untouched.ModifiedDate);
        Assert.Null(untouched.ModifiedByName);

        await svc.UpdateBundleAsync(BundleId, "B renamed", "d");

        var list = Assert.Single(await svc.ListScheduleBundlesAsync());
        Assert.Equal("seed", list.CreatedBy);
        Assert.Equal(DateTimeKind.Utc, list.CreatedUtc!.Value.Kind);
        Assert.Equal(Ann, list.ModifiedBy);
        Assert.Equal("Ann Smith", list.ModifiedByName);
        Assert.Equal(DateTimeKind.Utc, list.ModifiedDate!.Value.Kind);
        var detail = await svc.GetBundleDetailAsync(BundleId);
        Assert.Equal("seed", detail.CreatedBy);
        Assert.Equal(Ann, detail.ModifiedBy);
        Assert.Equal("Ann Smith", detail.ModifiedByName);
        Assert.Equal(DateTimeKind.Utc, detail.ModifiedDate!.Value.Kind);
    }

    // ─── Overrides (InMemory) ───────────────────────────────────────────

    private static ScheduleOverridePutRequest CutoffOverride(int hours = 3) => new(
        Schedule: new ScheduleScopeOverrideDto(hours, null!, null!, null!, null!, null!, null!),
        Collection: null!,
        Delivery: null!);

    [Fact]
    public async Task Override_put_and_delete_stamp_but_a_delete_with_no_rows_does_not()
    {
        var _ = NewInMemorySvc(out var opts);
        await SeedBundleAsync(opts);
        var overrides = new ScheduleOverrideService(
            CockpitTestHarness.Factory(opts), NullLogger<ScheduleOverrideService>.Instance);

        await overrides.DeleteAsync(MemberB, 41, "bob@urgent.co.nz", Bob);   // nothing to delete
        AssertNotStamped(await HeaderAsync(opts, MemberB));

        await overrides.PutAsync(MemberB, 41, CutoffOverride(), AnnEmail, Ann);
        AssertStampedBy(await HeaderAsync(opts, MemberB), Ann);

        await overrides.DeleteAsync(MemberB, 41, "bob@urgent.co.nz", Bob);
        AssertStampedBy(await HeaderAsync(opts, MemberB), Bob);
    }

    [Fact]
    public async Task Override_put_with_the_same_values_does_not_stamp()
    {
        var _ = NewInMemorySvc(out var opts);
        await SeedBundleAsync(opts);
        var overrides = new ScheduleOverrideService(
            CockpitTestHarness.Factory(opts), NullLogger<ScheduleOverrideService>.Instance);

        await overrides.PutAsync(MemberB, 41, CutoffOverride(), AnnEmail, Ann);
        await overrides.PutAsync(MemberB, 41, CutoffOverride(), "bob@urgent.co.nz", Bob);   // same
        Assert.Equal(Ann, (await HeaderAsync(opts, MemberB)).ModifiedBy);

        await overrides.PutAsync(MemberB, 41, CutoffOverride(hours: 5), "bob@urgent.co.nz", Bob);
        Assert.Equal(Bob, (await HeaderAsync(opts, MemberB)).ModifiedBy);
    }

    [Fact]
    public async Task Override_writes_without_a_ContactID_go_through_unstamped()
    {
        var _ = NewInMemorySvc(out var opts);
        await SeedBundleAsync(opts);
        var overrides = new ScheduleOverrideService(
            CockpitTestHarness.Factory(opts), NullLogger<ScheduleOverrideService>.Instance);

        await overrides.PutAsync(MemberB, 41, CutoffOverride(), AnnEmail, modifiedBy: null);

        await using (var read = CockpitTestHarness.Context(opts))
        {
            Assert.True(await read.BulkRunScheduleOverrides.AnyAsync(o => o.ScheduleId == MemberB, TestContext.Current.CancellationToken));
        }

        AssertNotStamped(await HeaderAsync(opts, MemberB));
    }

    [Fact]
    public async Task Override_save_refreshes_the_cached_list_row()
    {
        // Without the refresh the list would show the old Modified for up to
        // the 30 s cache TTL after an override save.
        var svc = NewInMemorySvc(out var opts, tenant: "1");
        await SeedBundleAsync(opts);
        var before = await svc.ListSummaryAsync(clientId: null, includeAllLive: true);
        Assert.Null(before.Single(s => s.ScheduleId == MemberB).ModifiedBy);

        var overrides = new ScheduleOverrideService(
            CockpitTestHarness.Factory(opts), NullLogger<ScheduleOverrideService>.Instance, svc);
        await overrides.PutAsync(MemberB, 41, CutoffOverride(), AnnEmail, Ann);

        var after = (await svc.ListSummaryAsync(clientId: null, includeAllLive: true)).Single(s => s.ScheduleId == MemberB);
        Assert.Equal(Ann, after.ModifiedBy);
        Assert.Equal("Ann Smith", after.ModifiedByName);
    }
}
