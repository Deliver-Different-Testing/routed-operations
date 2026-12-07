using RoutedOperations.Core.Application.Services.BulkImport;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.BulkImport;

// Card bulk-import-schedule-client-links (2026-12-01), from the independent
// review: combinations BookableSchedulesTests does not cover, and BlockDefaults
// parity with the booking functions (DD_fncJob_GetClientAvailableBulkRunSchedule /
// UTL_fncJob_GetClientAvailableBulkRunScheduleAt, BlockDefaults DELETE).
public class BookableSchedulesEdgeCaseTests
{
    private const int Hub = 84;
    private const int Efw = 86;

    private static DynamicDespatchDbContext NewContext() =>
        BulkImportTestHarness.Context(BulkImportTestHarness.NewOptions());

    private static BulkRunScheduleHeader Header(int id, string name, bool isDefault = false, bool isActive = true, bool blockDefaults = false) =>
        new() { ScheduleId = id, Name = name, IsDefault = isDefault, IsActive = isActive, BlockDefaults = blockDefaults };

    private static TblBulkRunSchedule Day(int rowId, int scheduleId, string name, int region = 10, int? speed = 1, short day = 2, int? clientId = null, int? pickupDepotId = null) =>
        new() { BulkRunScheduleId = rowId, ScheduleId = scheduleId, Name = name, Region = region, SpeedId = speed, DayOfWeek = day, ClientId = clientId, PickupDepotId = pickupDepotId };

    private static ScheduleClient Link(int scheduleId, int clientId) =>
        new() { ScheduleId = scheduleId, ClientId = clientId, CreatedUtc = DateTime.UtcNow, CreatedBy = "review" };

    private static async Task<string[]> Names(DynamicDespatchDbContext ctx, int clientId) =>
        [.. (await BookableSchedules.LoadAsync(ctx, clientId)).Select(r => r.Name).OrderBy(n => n)];

    // Spec step 4: a header-less ClientId NULL day row is no longer "bookable
    // by everyone".
    [Fact]
    public async Task HeaderlessNullClientRow_IsNotBookableByAnyone()
    {
        await using var ctx = NewContext();
        ctx.TblBulkRunSchedules.Add(Day(1, 999, "Orphan"));
        await ctx.SaveChangesAsync(TestContext.Current.CancellationToken);

        Assert.Empty(await Names(ctx, Hub));
        Assert.Empty(await Names(ctx, Efw));
    }

    // Spec M3 "override inactive / WeekDays still filter", on a LINKED
    // non-default schedule (the existing tests only cover defaults / legacy).
    [Fact]
    public async Task LinkedSchedule_OverrideOffHidesIt_WeekDaysMaskTrimsDays()
    {
        await using var ctx = NewContext();
        ctx.BulkRunScheduleHeaders.AddRange(Header(1, "Off"), Header(2, "Weekdays"));
        ctx.TblBulkRunSchedules.AddRange(
            Day(1, 1, "Off", day: 1),
            Day(2, 2, "Weekdays Mon", day: 1),
            Day(3, 2, "Weekdays Sat", day: 6));
        ctx.ScheduleClients.AddRange(Link(1, Hub), Link(2, Hub));
        ctx.BulkRunScheduleOverrides.AddRange(
            new BulkRunScheduleOverride { OverrideId = 1, ScheduleId = 1, ClientId = Hub, Scope = BulkRunScheduleOverride.ScopeSchedule, IsActive = false },
            new BulkRunScheduleOverride { OverrideId = 2, ScheduleId = 2, ClientId = Hub, Scope = BulkRunScheduleOverride.ScopeSchedule, WeekDays = "1111100" });
        await ctx.SaveChangesAsync(TestContext.Current.CancellationToken);

        Assert.Equal(new[] { "Weekdays Mon" }, await Names(ctx, Hub));
    }

    // Booking: "Only UNLINKED defaults are removed." A default the client is
    // linked to stays even on a blocked lane.
    [Fact]
    public async Task BlockDefaults_DoesNotHideALinkedDefault()
    {
        await using var ctx = NewContext();
        ctx.BulkRunScheduleHeaders.AddRange(Header(1, "Own blocking", blockDefaults: true), Header(2, "Linked default", isDefault: true));
        ctx.TblBulkRunSchedules.AddRange(Day(1, 1, "Own blocking"), Day(2, 2, "Linked default"));
        ctx.ScheduleClients.AddRange(Link(1, Hub), Link(2, Hub));
        await ctx.SaveChangesAsync(TestContext.Current.CancellationToken);

        Assert.Equal(new[] { "Linked default", "Own blocking" }, await Names(ctx, Hub));
    }

    // An inactive blocking header does not block (booking: h.IsActive = 1).
    [Fact]
    public async Task BlockDefaults_InactiveBlockingHeaderDoesNotBlock()
    {
        await using var ctx = NewContext();
        ctx.BulkRunScheduleHeaders.AddRange(Header(1, "Own blocking", isActive: false, blockDefaults: true), Header(2, "Default", isDefault: true));
        ctx.TblBulkRunSchedules.AddRange(Day(1, 1, "Own blocking"), Day(2, 2, "Default"));
        ctx.ScheduleClients.Add(Link(1, Hub));
        await ctx.SaveChangesAsync(TestContext.Current.CancellationToken);

        Assert.Equal(new[] { "Default" }, await Names(ctx, Hub));
    }

    // Lane origin resolution: client-origin blocker uses OriginRegionId; a
    // depot default uses PickupDepotId, or Region when that is 0 / NULL.
    [Fact]
    public async Task BlockDefaults_ClientOriginBlocker_UsesOriginRegionId()
    {
        await using var ctx = NewContext();
        var blocker = Header(1, "Own client-origin", blockDefaults: true);
        blocker.OriginType = "client";
        blocker.OriginRegionId = 50;
        ctx.BulkRunScheduleHeaders.AddRange(blocker, Header(2, "Default", isDefault: true));
        ctx.TblBulkRunSchedules.AddRange(
            Day(1, 1, "Own client-origin", region: 10),
            Day(2, 2, "Default from 50", region: 10, pickupDepotId: 50),
            Day(3, 2, "Default same-region", region: 10, pickupDepotId: 0));
        ctx.ScheduleClients.Add(Link(1, Hub));
        await ctx.SaveChangesAsync(TestContext.Current.CancellationToken);

        Assert.Equal(new[] { "Default same-region", "Own client-origin" }, await Names(ctx, Hub));
    }

    // Parity: the booking functions' BlockDefaults DELETE removes every
    // unlinked IsDefault candidate on a blocked lane, with no day-row ClientId
    // term. A default day row that names this client (d.ClientId or header
    // LegacyClientId through the view) is hidden too. Prod had 0 such rows on
    // Urgent and Cheetah on 2026-12-01.
    [Fact]
    public async Task BlockDefaults_DefaultRowNamingThisClient_IsHidden_AsBookingDoes()
    {
        await using var ctx = NewContext();
        ctx.BulkRunScheduleHeaders.AddRange(Header(1, "Own blocking", blockDefaults: true), Header(2, "Default", isDefault: true));
        ctx.TblBulkRunSchedules.AddRange(
            Day(1, 1, "Own blocking"),
            Day(2, 2, "Default naming Hub", clientId: Hub));
        ctx.ScheduleClients.Add(Link(1, Hub));
        await ctx.SaveChangesAsync(TestContext.Current.CancellationToken);

        Assert.Equal(new[] { "Own blocking" }, await Names(ctx, Hub));
    }
}
