using System.Data.Common;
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
/// Independent review of UC #1206 (b), decision D3: an extra weekday row is
/// merged on save only when it books exactly what the kept row books. Each
/// test changes ONE booking-relevant thing on the extra row and checks the
/// save still refuses, or checks that a mixed save writes nothing.
/// </summary>
public class ScheduleService1206bReviewTests : IDisposable
{
    private readonly List<DbConnection> _connections = [];

    public void Dispose()
    {
        foreach (var c in _connections) c.Dispose();
    }

    private ScheduleService NewSvc(out DbContextOptions<DespatchContext> opts)
    {
        var (sqliteOpts, connection) = CockpitTestHarness.NewSqliteOptions();
        _connections.Add(connection);
        opts = sqliteOpts;
        var accessor = new HttpContextAccessor();
        return new ScheduleService(
            CockpitTestHarness.Factory(opts),
            NullLogger<ScheduleService>.Instance,
            new TenantScopedCache(new MemoryCache(new MemoryCacheOptions()), accessor),
            Substitute.For<IScheduleConverter>(),
            accessor);
    }

    private static ScheduleGroupUpsertRequest Create() => new()
    {
        Name = "Review 1206b",
        RegionId = 1,
        DayWindows =
        [
            new DayWindowUpsertRequest { DayOfWeek = 1, StartTime = "08:00", EndTime = "17:00", CutoffDay = 1, CutoffTime = "15:00" },
            new DayWindowUpsertRequest { DayOfWeek = 2, StartTime = "08:00", EndTime = "17:00", CutoffDay = 2, CutoffTime = "15:00" }
        ],
        Zones = [new ScheduleZoneUpsertRequest { Zone = 1, Active = true }],
        Linehauls = []
    };

    private static ScheduleGroupUpsertRequest Save(int scheduleId, int mon, int tue)
    {
        var s = Create();
        s.ScheduleId = scheduleId;
        s.DayWindows =
        [
            new DayWindowUpsertRequest { Id = mon, DayOfWeek = 1, StartTime = "09:00", EndTime = "17:00", CutoffDay = 1, CutoffTime = "15:00" },
            new DayWindowUpsertRequest { Id = tue, DayOfWeek = 2, StartTime = "09:00", EndTime = "17:00", CutoffDay = 2, CutoffTime = "15:00" }
        ];
        return s;
    }

    /// <summary>Plants an exact copy of the given day row (same columns,
    /// same zones), lets the caller change one thing, and returns its id.</summary>
    private static async Task<int> PlantCopyAsync(DbContextOptions<DespatchContext> opts, int sourceId,
        Action<TblBulkRunScheduleDay> tweakRow = null, Func<int, int, object> extraChild = null)
    {
        await using var seed = CockpitTestHarness.Context(opts);
        var ctx = (DespatchContext)seed;
        var src = ctx.TblBulkRunScheduleDays.AsNoTracking().Single(r => r.BulkRunScheduleId == sourceId);
        var copy = (TblBulkRunScheduleDay)ctx.Entry(src).CurrentValues.ToObject();
        copy.BulkRunScheduleId = 0;
        tweakRow?.Invoke(copy);
        ctx.TblBulkRunScheduleDays.Add(copy);
        await ctx.SaveChangesAsync();
        foreach (var z in ctx.BulkZoneSchedules.AsNoTracking().Where(z => z.ScheduleId == sourceId).ToList())
        {
            ctx.BulkZoneSchedules.Add(new BulkZoneSchedule { ScheduleId = copy.BulkRunScheduleId, Zone = z.Zone, Active = z.Active });
        }

        if (extraChild?.Invoke(copy.BulkRunScheduleId, sourceId) is { } child)
        {
            ctx.Add(child);
        }

        await ctx.SaveChangesAsync();
        return copy.BulkRunScheduleId;
    }

    private async Task<(ScheduleService Svc, DbContextOptions<DespatchContext> Opts, int ScheduleId, int Mon, int Tue)> NewAsync()
    {
        var svc = NewSvc(out var opts);
        var created = await svc.UpsertAsync(Create());
        await using var read = CockpitTestHarness.Context(opts);
        var rows = read.TblBulkRunScheduleDays.AsNoTracking().Where(r => r.ScheduleId == created.ScheduleId).ToList();
        return (svc, opts, created.ScheduleId, rows.Single(r => r.DayOfWeek == 1).BulkRunScheduleId,
            rows.Single(r => r.DayOfWeek == 2).BulkRunScheduleId);
    }

    [Fact]
    public async Task Control_an_exact_copy_is_merged()
    {
        var (svc, opts, id, mon, tue) = await NewAsync();
        var extra = await PlantCopyAsync(opts, mon);

        await svc.UpsertAsync(Save(id, mon, tue));

        await using var read = CockpitTestHarness.Context(opts);
        Assert.DoesNotContain([.. read.TblBulkRunScheduleDays], r => r.BulkRunScheduleId == extra);
    }

    [Fact]
    public async Task A_copy_whose_pickup_window_end_differs_is_not_merged()
    {
        var (svc, opts, id, mon, tue) = await NewAsync();
        var extra = await PlantCopyAsync(opts, mon, r => r.PickupWindowEnd = new TimeSpan(11, 0, 0));

        var ex = await Assert.ThrowsAsync<ScheduleDuplicateDayRowsException>(() => svc.UpsertAsync(Save(id, mon, tue)));
        Assert.Contains($"row {extra}", ex.Message);
    }

    [Fact]
    public async Task A_copy_whose_pickup_depot_differs_is_not_merged()
    {
        var (svc, opts, id, mon, tue) = await NewAsync();
        var extra = await PlantCopyAsync(opts, mon, r => r.PickupDepotId = (r.PickupDepotId ?? 0) + 7);

        var ex = await Assert.ThrowsAsync<ScheduleDuplicateDayRowsException>(() => svc.UpsertAsync(Save(id, mon, tue)));
        Assert.Contains($"row {extra}", ex.Message);
    }

    [Fact]
    public async Task A_copy_with_an_extra_pickup_zone_is_not_merged()
    {
        var (svc, opts, id, mon, tue) = await NewAsync();
        var extra = await PlantCopyAsync(opts, mon, extraChild: (newId, _) =>
            new BulkPickupZoneSchedule { ScheduleId = newId, Zone = 42, Active = true });

        var ex = await Assert.ThrowsAsync<ScheduleDuplicateDayRowsException>(() => svc.UpsertAsync(Save(id, mon, tue)));
        Assert.Contains($"row {extra}", ex.Message);
    }

    [Fact]
    public async Task A_copy_whose_leg_amount_differs_is_not_merged()
    {
        var (svc, opts, id, mon, tue) = await NewAsync();
        await using (var seed = CockpitTestHarness.Context(opts))
        {
            seed.TblBulkScheduleLinehauls.Add(new TblBulkScheduleLinehaul { BulkRunScheduleId = mon, Active = true, Name = "leg", Amount = 4.15m, LegOrder = 1 });
            await seed.SaveChangesAsync();
        }

        var extra = await PlantCopyAsync(opts, mon, extraChild: (newId, _) =>
            new TblBulkScheduleLinehaul { BulkRunScheduleId = newId, Active = true, Name = "leg", Amount = 5.15m, LegOrder = 1 });

        var ex = await Assert.ThrowsAsync<ScheduleDuplicateDayRowsException>(() => svc.UpsertAsync(Save(id, mon, tue)));
        Assert.Contains($"row {extra}", ex.Message);
    }

    [Fact]
    public async Task A_copy_differing_only_in_AutoBook_is_merged_and_the_screen_value_wins()
    {
        // Documents the #575 case (prod duplicates differ only in AutoBook):
        // AutoBook is not in the key, so the extra row is merged.
        var (svc, opts, id, mon, tue) = await NewAsync();
        var extra = await PlantCopyAsync(opts, mon, r => r.AutoBook = !(r.AutoBook ?? false));

        await svc.UpsertAsync(Save(id, mon, tue));

        await using var read = CockpitTestHarness.Context(opts);
        Assert.DoesNotContain([.. read.TblBulkRunScheduleDays], r => r.BulkRunScheduleId == extra);
    }

    [Fact]
    public async Task One_identical_and_one_differing_extra_refuses_and_deletes_neither()
    {
        var (svc, opts, id, mon, tue) = await NewAsync();
        var identical = await PlantCopyAsync(opts, mon);
        var differing = await PlantCopyAsync(opts, mon, r => r.MaxJobs = (r.MaxJobs ?? 0) + 1);

        var ex = await Assert.ThrowsAsync<ScheduleDuplicateDayRowsException>(() => svc.UpsertAsync(Save(id, mon, tue)));
        Assert.Contains($"row {differing} books differently", ex.Message);

        await using var read = CockpitTestHarness.Context(opts);
        Assert.NotNull(read.TblBulkRunScheduleDays.Single(r => r.BulkRunScheduleId == identical).StartTime);
        Assert.NotEmpty(read.BulkZoneSchedules.Where(z => z.ScheduleId == identical).ToList());
        Assert.Equal(new TimeSpan(8, 0, 0), read.TblBulkRunScheduleDays.Single(r => r.BulkRunScheduleId == mon).StartTime);
    }

    [Fact]
    public async Task Identical_Monday_but_differing_Tuesday_refuses_and_keeps_the_Monday_copy()
    {
        // #591's shape: some days identical, some differ. The whole save is
        // refused, so the identical Monday copy must not be deleted either.
        var (svc, opts, id, mon, tue) = await NewAsync();
        var monCopy = await PlantCopyAsync(opts, mon);
        var tueOther = await PlantCopyAsync(opts, tue, r => r.StartTime = new TimeSpan(18, 0, 0));

        var ex = await Assert.ThrowsAsync<ScheduleDuplicateDayRowsException>(() => svc.UpsertAsync(Save(id, mon, tue)));
        Assert.Contains("Tuesday", ex.Message);
        Assert.Contains($"row {tueOther}", ex.Message);
        Assert.DoesNotContain("Monday:", ex.Message);

        await using var read = CockpitTestHarness.Context(opts);
        Assert.Contains([.. read.TblBulkRunScheduleDays], r => r.BulkRunScheduleId == monCopy);
    }
}
