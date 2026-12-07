using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging.Abstractions;
using RoutedOperations.Core.Application.Services.Schedule;
using RoutedOperations.Core.Application.Utilities;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.Schedule;

// Card bulk-import-schedule-client-links (2026-12-01). ScheduleClientResolver
// is the shared "which schedules can this client book" rule. Hiding a default
// the client owns a clone of is opt-in: Bulk Import and
// GetSchedulesForClientAsync use it, the Schedules screen's client filter
// (ListSummaryAsync) does not and keeps listing the default, as before.
public class ScheduleClientResolverTests
{
    [Fact]
    public void BookableHeaderIds_LinkedCloneHidesItsBase_OnlyWhenAsked_RetiredIgnored()
    {
        var headers = new[]
        {
            new BulkRunScheduleHeader { ScheduleId = 1, Name = "Default", IsDefault = true },
            new BulkRunScheduleHeader { ScheduleId = 2, Name = "Clone", BaseScheduleId = 1 },
            new BulkRunScheduleHeader { ScheduleId = 3, Name = "Retired linked", RetiredUtc = DateTime.UtcNow },
            new BulkRunScheduleHeader { ScheduleId = 4, Name = "Unlinked non-default" }
        };

        var ids = ScheduleClientResolver.BookableHeaderIds(headers, new HashSet<int> { 2, 3 }, hideClonedDefaults: true);
        Assert.Equal(new[] { 2 }, ids.OrderBy(i => i).ToArray());

        var keepBase = ScheduleClientResolver.BookableHeaderIds(headers, new HashSet<int> { 2, 3 }, hideClonedDefaults: false);
        Assert.Equal(new[] { 1, 2 }, keepBase.OrderBy(i => i).ToArray());

        // Another client (no links) still gets the base default.
        Assert.Equal(new[] { 1 }, ScheduleClientResolver.BookableHeaderIds(headers, new HashSet<int>(), hideClonedDefaults: true).ToArray());
    }

    [Fact]
    public async Task ListSummaryAsync_ForClient_StillListsADefaultTheClientCloned()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await using var seed = CockpitTestHarness.Context(opts);
        seed.BulkRunScheduleHeaders.AddRange(
            new BulkRunScheduleHeader { ScheduleId = 1, Name = "Default", IsDefault = true, IsActive = true, CreatedUtc = DateTime.UtcNow, CreatedBy = "review" },
            new BulkRunScheduleHeader { ScheduleId = 2, Name = "Clone", IsDefault = false, IsActive = true, BaseScheduleId = 1, CreatedUtc = DateTime.UtcNow, CreatedBy = "review" });
        seed.TblBulkRunSchedules.AddRange(
            new TblBulkRunSchedule { Name = "Default", ScheduleId = 1, DayOfWeek = 1, StartTime = TimeSpan.FromHours(8), EndTime = TimeSpan.FromHours(17), Region = 1, MaxJobs = 1 },
            new TblBulkRunSchedule { Name = "Clone", ScheduleId = 2, DayOfWeek = 1, StartTime = TimeSpan.FromHours(8), EndTime = TimeSpan.FromHours(17), Region = 1, MaxJobs = 1 });
        seed.TucClients.Add(new TucClient { UcclId = 5, UcclCode = "AAA", UcclName = "A" });
        seed.ScheduleClients.Add(new ScheduleClient { ScheduleId = 2, ClientId = 5, CreatedUtc = DateTime.UtcNow, CreatedBy = "review" });
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var accessor = new HttpContextAccessor();
        var svc = new ScheduleService(
            CockpitTestHarness.Factory(opts),
            NullLogger<ScheduleService>.Instance,
            new TenantScopedCache(new MemoryCache(new MemoryCacheOptions()), accessor),
            Substitute.For<IScheduleConverter>(),
            accessor);

        var forClient = await svc.ListSummaryAsync(clientId: 5);

        // Unchanged from before the card: the client filter lists both.
        Assert.Equal(new[] { "Clone", "Default" }, forClient.Select(s => s.Name).OrderBy(n => n).ToArray());
    }
}
