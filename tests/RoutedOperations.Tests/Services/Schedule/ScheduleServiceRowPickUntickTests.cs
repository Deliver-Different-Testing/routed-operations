using System.Data.Common;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging.Abstractions;
using NSubstitute;
using RoutedOperations.Core.Application.Dtos.Schedule;
using RoutedOperations.Core.Application.Services.Schedule;
using RoutedOperations.Core.Application.Utilities;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;
using RoutedOperations.Tests.Services;

namespace RoutedOperations.Tests.Services.Schedule;

/// <summary>
/// UC #1206 retest row pick: unticking a day after the pick.
/// D4 says the server checks that the picked rows "cover the days being
/// kept". The picker sends one row id for EVERY day of the chosen set, so an
/// operator who loads set B and then unticks a day that has no conflict
/// (here Wednesday, which only set B has) must still be able to save: the pick does
/// cover every day being kept and nothing else is wrong.
/// </summary>
public sealed class ScheduleServiceRowPickUntickTests : IDisposable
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

    private static DayWindowUpsertRequest Day(short d, int? id = null) => new()
    {
        Id = id, DayOfWeek = d, StartTime = "08:00", EndTime = "17:00", CutoffDay = d, CutoffTime = "15:00"
    };

    [Fact]
    public async Task Unticking_a_day_without_a_conflict_after_picking_a_set_still_saves()
    {
        var svc = NewSvc(out var opts);
        var created = await svc.UpsertAsync(new ScheduleGroupUpsertRequest
        {
            Name = "Review Pick", RegionId = 1,
            DayWindows = [Day(1), Day(2), Day(3)],
            Zones = [new ScheduleZoneUpsertRequest { Zone = 1, Active = true }],
            Linehauls = []
        });

        int bMon, bTue, bWed, aMon, aTue;
        await using (var seed = CockpitTestHarness.Context(opts))
        {
            var rows = seed.TblBulkRunScheduleDays.Where(r => r.ScheduleId == created.ScheduleId).ToList();
            bMon = rows.Single(r => r.DayOfWeek == 1).BulkRunScheduleId;
            bTue = rows.Single(r => r.DayOfWeek == 2).BulkRunScheduleId;
            bWed = rows.Single(r => r.DayOfWeek == 3).BulkRunScheduleId;
            foreach (var id in new[] { bMon, bTue, bWed })
                seed.TblBulkScheduleLinehauls.Add(new TblBulkScheduleLinehaul
                {
                    BulkRunScheduleId = id, Active = true, InsertToBulk = true,
                    Name = "Akl - Ham", LegOrder = 1, Amount = 20.2055m
                });
            await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

            // Set A: Mon + Tue only, leg Amount differs.
            int Copy(int src)
            {
                var s = seed.TblBulkRunScheduleDays.Single(r => r.BulkRunScheduleId == src);
                var c = (TblBulkRunScheduleDay)seed.Entry(s).CurrentValues.ToObject();
                c.BulkRunScheduleId = 0;
                seed.TblBulkRunScheduleDays.Add(c);
                seed.SaveChanges();
                seed.BulkZoneSchedules.Add(new BulkZoneSchedule { ScheduleId = c.BulkRunScheduleId, Zone = 1, Active = true });
                seed.TblBulkScheduleLinehauls.Add(new TblBulkScheduleLinehaul
                {
                    BulkRunScheduleId = c.BulkRunScheduleId, Active = true, InsertToBulk = true,
                    Name = "Akl - Ham", LegOrder = 1, Amount = 21.7877m
                });
                seed.SaveChanges();
                return c.BulkRunScheduleId;
            }
            aMon = Copy(bMon);
            aTue = Copy(bTue);
        }

        // The modal shows rows[0] per day; first save is refused with the sets.
        var refused = await Assert.ThrowsAsync<ScheduleDuplicateDayRowsException>(() => svc.UpsertAsync(
            new ScheduleGroupUpsertRequest
            {
                ScheduleId = created.ScheduleId, Name = "Review Pick", RegionId = 1,
                DayWindows = [Day(1, bMon), Day(2, bTue), Day(3, bWed)]
            }));
        var setB = refused.Conflict.Sets.Single(s => s.CoversAllDays);
        // What DuplicateRowPicker sends: one id per day of the chosen set.
        var pickIds = setB.Rows.Select(r => r.Id).ToList();
        Assert.Equal(new[] { bMon, bTue, bWed }.Order(), pickIds.Order());

        // Operator loads set B, unticks Wednesday (no conflict there), saves.
        await svc.UpsertAsync(new ScheduleGroupUpsertRequest
        {
            ScheduleId = created.ScheduleId, Name = "Review Pick", RegionId = 1,
            DayWindows = [Day(1, bMon), Day(2, bTue)],
            RowPick = new DuplicateDayRowPickRequest { RowIds = pickIds, Token = refused.Conflict.Token }
        });

        await using var read = CockpitTestHarness.Context(opts);
        var live = read.TblBulkRunScheduleDays
            .Where(r => r.ScheduleId == created.ScheduleId && r.StartTime != null)
            .Select(r => r.BulkRunScheduleId).OrderBy(i => i).ToArray();
        Assert.Equal(new[] { bMon, bTue }, live);
        _ = aMon; _ = aTue;
    }
}
