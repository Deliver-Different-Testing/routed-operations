using RoutedOperations.Core.Application.Services.BulkImport;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.BulkImport;

// Card bulk-import-schedule-client-links (Cheetah, 2026-12-01). Bulk Import
// used to offer every day row with ClientId NULL to every client, and every
// schedule built in Schedules NEW leaves ClientId NULL, so EFW was offered
// Hub Group's schedules. BookableSchedules now applies the shared rule
// (ScheduleClientResolver): linked + defaults, minus a default the client
// owns a clone of, then BlockDefaults per lane.
public class BookableSchedulesTests
{
    private const int HubGroup = 84;
    private const int Efw = 86;
    private const int Caps = 96;

    private static DynamicDespatchDbContext NewContext() =>
        BulkImportTestHarness.Context(BulkImportTestHarness.NewOptions());

    private static BulkRunScheduleHeader Header(int id, string name, bool isDefault = false, bool isActive = true) =>
        new() { ScheduleId = id, Name = name, IsDefault = isDefault, IsActive = isActive };

    private static TblBulkRunSchedule Day(int rowId, int scheduleId, string name, int region = 1, int? speed = 1, short day = 2, int? clientId = null) =>
        new() { BulkRunScheduleId = rowId, ScheduleId = scheduleId, Name = name, Region = region, SpeedId = speed, DayOfWeek = day, ClientId = clientId };

    private static ScheduleClient Link(int scheduleId, int clientId) =>
        new() { ScheduleId = scheduleId, ClientId = clientId, CreatedUtc = DateTime.UtcNow, CreatedBy = "test" };

    private static async Task<string[]> NamesFor(DynamicDespatchDbContext ctx, int clientId) =>
        [.. (await BookableSchedules.LoadAsync(ctx, clientId)).Select(r => r.Name).OrderBy(n => n)];

    // Cheetah after the Schedules NEW fix (Specific clients, IsDefault 0):
    // Hub Group's schedule is linked to Hub Group only, CAPS Route 4 to CAPS
    // only. Before the fix EFW was offered both (ClientId NULL day rows).
    [Fact]
    public async Task Cheetah_LinkedSchedulesAreOnlyOfferedToTheirClient()
    {
        await using var ctx = NewContext();
        ctx.BulkRunScheduleHeaders.AddRange(Header(3, "Hub Group Tue Residential"), Header(11, "CAPS Route 4"));
        ctx.TblBulkRunSchedules.AddRange(Day(17, 3, "Hub Group Tue Residential"), Day(18, 11, "CAPS Route 4"));
        ctx.ScheduleClients.AddRange(Link(3, HubGroup), Link(11, Caps));
        await ctx.SaveChangesAsync(TestContext.Current.CancellationToken);

        // Control: each linked client still gets its own schedule.
        Assert.Equal(new[] { "Hub Group Tue Residential" }, await NamesFor(ctx, HubGroup));
        Assert.Equal(new[] { "CAPS Route 4" }, await NamesFor(ctx, Caps));
        // Empty case: EFW has no link and there is no default, so nothing.
        Assert.Empty(await NamesFor(ctx, Efw));
    }

    // Cheetah today (before Steve's data change): the 11 headers are
    // IsDefault 1, so under the union rule every client is still offered
    // them. This pins why the code change alone does not fix Cheetah.
    [Fact]
    public async Task DefaultsAreOfferedToEveryClient_EvenWhenAlsoLinked()
    {
        await using var ctx = NewContext();
        ctx.BulkRunScheduleHeaders.Add(Header(3, "Hub Group Tue Residential", isDefault: true));
        ctx.TblBulkRunSchedules.Add(Day(17, 3, "Hub Group Tue Residential"));
        ctx.ScheduleClients.Add(Link(3, HubGroup));
        await ctx.SaveChangesAsync(TestContext.Current.CancellationToken);

        Assert.Equal(new[] { "Hub Group Tue Residential" }, await NamesFor(ctx, Efw));
        var hub = Assert.Single(await BookableSchedules.LoadAsync(ctx, HubGroup, TestContext.Current.CancellationToken));
        Assert.True(hub.IsClientOwn);
        var efw = Assert.Single(await BookableSchedules.LoadAsync(ctx, Efw, TestContext.Current.CancellationToken));
        Assert.False(efw.IsClientOwn);
    }

    // Union, not "defaults only when there are no links": a linked client
    // keeps every default (Urgent: 213 clients with links would otherwise
    // lose them all).
    [Fact]
    public async Task LinkedClientAlsoKeepsDefaults()
    {
        await using var ctx = NewContext();
        ctx.BulkRunScheduleHeaders.AddRange(Header(1, "Own"), Header(2, "Default", isDefault: true), Header(3, "Someone else's"));
        ctx.TblBulkRunSchedules.AddRange(Day(1, 1, "Own"), Day(2, 2, "Default"), Day(3, 3, "Someone else's"));
        ctx.ScheduleClients.AddRange(Link(1, HubGroup), Link(3, Caps));
        await ctx.SaveChangesAsync(TestContext.Current.CancellationToken);

        Assert.Equal(new[] { "Default", "Own" }, await NamesFor(ctx, HubGroup));
        Assert.Equal(new[] { "Default" }, await NamesFor(ctx, Efw));
    }

    // A client's own copy of a default replaces the default for that client
    // only.
    [Fact]
    public async Task OwnCopyHidesTheOriginalDefault()
    {
        await using var ctx = NewContext();
        var copy = Header(2, "Default (Hub Group copy)");
        copy.BaseScheduleId = 1;
        ctx.BulkRunScheduleHeaders.AddRange(Header(1, "Default", isDefault: true), copy);
        ctx.TblBulkRunSchedules.AddRange(Day(1, 1, "Default"), Day(2, 2, "Default (Hub Group copy)"));
        ctx.ScheduleClients.Add(Link(2, HubGroup));
        await ctx.SaveChangesAsync(TestContext.Current.CancellationToken);

        Assert.Equal(new[] { "Default (Hub Group copy)" }, await NamesFor(ctx, HubGroup));
        Assert.Equal(new[] { "Default" }, await NamesFor(ctx, Efw));
    }

    // BlockDefaults: a linked active schedule hides the client's unlinked
    // default day rows on the same lane (depot, origin, speed) only.
    [Fact]
    public async Task BlockDefaultsHidesDefaultsOnTheSameLaneOnly()
    {
        await using var ctx = NewContext();
        var own = Header(1, "Own blocking");
        own.BlockDefaults = true;
        ctx.BulkRunScheduleHeaders.AddRange(own, Header(2, "Default", isDefault: true));
        ctx.TblBulkRunSchedules.AddRange(
            Day(1, 1, "Own blocking", region: 10, speed: 1),
            Day(2, 2, "Default same lane", region: 10, speed: 1, day: 3),
            Day(3, 2, "Default other speed", region: 10, speed: 2),
            Day(4, 2, "Default other depot", region: 11, speed: 1));
        ctx.ScheduleClients.Add(Link(1, HubGroup));
        await ctx.SaveChangesAsync(TestContext.Current.CancellationToken);

        Assert.Equal(new[] { "Default other depot", "Default other speed", "Own blocking" }, await NamesFor(ctx, HubGroup));
        // Another client is not blocked.
        Assert.Equal(new[] { "Default other depot", "Default other speed", "Default same lane" }, await NamesFor(ctx, Efw));
    }

    // BlockDefaults only counts while the blocking schedule is active for
    // the client.
    [Fact]
    public async Task BlockDefaultsIgnoredWhenTheBlockingScheduleIsOffForTheClient()
    {
        await using var ctx = NewContext();
        var own = Header(1, "Own blocking");
        own.BlockDefaults = true;
        ctx.BulkRunScheduleHeaders.AddRange(own, Header(2, "Default", isDefault: true));
        ctx.TblBulkRunSchedules.AddRange(Day(1, 1, "Own blocking"), Day(2, 2, "Default"));
        ctx.ScheduleClients.Add(Link(1, HubGroup));
        ctx.BulkRunScheduleOverrides.Add(new BulkRunScheduleOverride
        {
            OverrideId = 1, ScheduleId = 1, ClientId = HubGroup, Scope = BulkRunScheduleOverride.ScopeSchedule, IsActive = false
        });
        await ctx.SaveChangesAsync(TestContext.Current.CancellationToken);

        Assert.Equal(new[] { "Default" }, await NamesFor(ctx, HubGroup));
    }

    // Legacy per-client day rows (ClientId set, no link row) stay bookable
    // for the client they name, and only for it. Retired headers are out
    // even when linked.
    [Fact]
    public async Task LegacyClientRowsStayWithTheirClient_RetiredHeadersAreOut()
    {
        await using var ctx = NewContext();
        var retired = Header(3, "Retired");
        retired.RetiredUtc = DateTime.UtcNow;
        ctx.BulkRunScheduleHeaders.AddRange(Header(1, "Legacy Hub"), retired);
        ctx.TblBulkRunSchedules.AddRange(
            Day(1, 1, "Legacy Hub", clientId: HubGroup),
            Day(2, 999, "Header-less Hub", clientId: HubGroup),
            Day(3, 3, "Retired", clientId: HubGroup));
        ctx.ScheduleClients.Add(Link(3, HubGroup));
        await ctx.SaveChangesAsync(TestContext.Current.CancellationToken);

        Assert.Equal(new[] { "Header-less Hub", "Legacy Hub" }, await NamesFor(ctx, HubGroup));
        Assert.Empty(await NamesFor(ctx, Efw));
    }
}
