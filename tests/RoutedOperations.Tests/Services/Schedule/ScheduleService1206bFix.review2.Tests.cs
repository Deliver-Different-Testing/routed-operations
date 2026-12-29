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
/// Independent re-review of the UC #1206 (b) fix round (F3 kept-row remap,
/// F4 untick, F2 banner). Each test pins a rule the fix round claims.
/// </summary>
public class ScheduleService1206bFixReview2Tests : IDisposable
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
        Name = "Review2 1206b",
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

    private static async Task<int> PlantCopyAsync(DbContextOptions<DespatchContext> opts, int sourceId,
        Action<TblBulkRunScheduleDay> tweak = null)
    {
        await using var seed = CockpitTestHarness.Context(opts);
        var ctx = (DespatchContext)seed;
        var src = ctx.TblBulkRunScheduleDays.AsNoTracking().Single(r => r.BulkRunScheduleId == sourceId);
        var copy = (TblBulkRunScheduleDay)ctx.Entry(src).CurrentValues.ToObject();
        copy.BulkRunScheduleId = 0;
        tweak?.Invoke(copy);
        ctx.TblBulkRunScheduleDays.Add(copy);
        await ctx.SaveChangesAsync();
        foreach (var z in ctx.BulkZoneSchedules.AsNoTracking().Where(z => z.ScheduleId == sourceId).ToList())
        {
            ctx.BulkZoneSchedules.Add(new BulkZoneSchedule { ScheduleId = copy.BulkRunScheduleId, Zone = z.Zone, Active = z.Active });
        }

        await ctx.SaveChangesAsync();
        return copy.BulkRunScheduleId;
    }

    private static async Task JobOnAsync(DbContextOptions<DespatchContext> opts, string no, int dayRowId)
    {
        await using var seed = CockpitTestHarness.Context(opts);
        var ctx = (DespatchContext)seed;
        var date = new DateTime(2026, 12, 15);
        ctx.TblBulkJobs.Add(new TblBulkJob
        {
            JobNumber = no, ClientId = 1, ClientCode = "C", BookDate = date, BookTime = date,
            JobStatus = 0, Speed = 1, FromAddress = "F", ToAddress = "T", RunOrder = 1, ScheduleId = dayRowId
        });
        await ctx.SaveChangesAsync();
    }

    private async Task<(ScheduleService Svc, DbContextOptions<DespatchContext> Opts, int Id, int Mon, int Tue)> NewAsync()
    {
        var svc = NewSvc(out var opts);
        var created = await svc.UpsertAsync(Create());
        await using var read = CockpitTestHarness.Context(opts);
        var rows = read.TblBulkRunScheduleDays.AsNoTracking().Where(r => r.ScheduleId == created.ScheduleId).ToList();
        return (svc, opts, created.ScheduleId, rows.Single(r => r.DayOfWeek == 1).BulkRunScheduleId,
            rows.Single(r => r.DayOfWeek == 2).BulkRunScheduleId);
    }

    [Fact]
    public async Task Remap_keeps_one_set_of_zones_on_the_referenced_copy_and_returns_its_id()
    {
        // If the remap re-added the request's zones beside the copy's own,
        // the kept row would book with doubled zones.
        var (svc, opts, id, mon, tue) = await NewAsync();
        var copy = await PlantCopyAsync(opts, mon);
        await JobOnAsync(opts, "R2-1", copy);

        var dto = await svc.UpsertAsync(Save(id, mon, tue));

        await using var read = CockpitTestHarness.Context(opts);
        Assert.DoesNotContain([.. read.TblBulkRunScheduleDays], r => r.BulkRunScheduleId == mon);
        Assert.Equal(new TimeSpan(9, 0, 0), read.TblBulkRunScheduleDays.Single(r => r.BulkRunScheduleId == copy).StartTime);
        Assert.Single([.. read.BulkZoneSchedules.Where(z => z.ScheduleId == copy)]);
        Assert.Empty(read.BulkZoneSchedules.Where(z => z.ScheduleId == mon).ToList());
        Assert.Equal([copy], dto.DayWindows.Where(d => d.DayOfWeek == 1).Select(d => d.Id ?? 0).ToArray());
    }

    [Fact]
    public async Task A_referenced_copy_that_differs_is_never_chosen_and_the_save_refuses()
    {
        var (svc, opts, id, mon, tue) = await NewAsync();
        var differing = await PlantCopyAsync(opts, mon, r => r.StartTime = new TimeSpan(18, 0, 0));
        await JobOnAsync(opts, "R2-2", differing);

        var ex = await Assert.ThrowsAsync<ScheduleDuplicateDayRowsException>(() => svc.UpsertAsync(Save(id, mon, tue)));

        Assert.Contains($"Monday: this screen shows row {mon}; row {differing} books differently.", ex.Message);
        await using var read = CockpitTestHarness.Context(opts);
        Assert.Equal(new TimeSpan(8, 0, 0), read.TblBulkRunScheduleDays.Single(r => r.BulkRunScheduleId == mon).StartTime);
        Assert.Equal(new TimeSpan(18, 0, 0), read.TblBulkRunScheduleDays.Single(r => r.BulkRunScheduleId == differing).StartTime);
    }

    [Fact]
    public async Task Remap_plus_a_differing_third_row_refuses_and_writes_nothing()
    {
        var (svc, opts, id, mon, tue) = await NewAsync();
        var copy = await PlantCopyAsync(opts, mon);
        await JobOnAsync(opts, "R2-3", copy);
        var differing = await PlantCopyAsync(opts, mon, r => r.StartTime = new TimeSpan(18, 0, 0));

        await Assert.ThrowsAsync<ScheduleDuplicateDayRowsException>(() => svc.UpsertAsync(Save(id, mon, tue)));

        await using var read = CockpitTestHarness.Context(opts);
        foreach (var rowId in new[] { mon, copy, differing })
        {
            Assert.Single([.. read.TblBulkRunScheduleDays.Where(r => r.BulkRunScheduleId == rowId)]);
            Assert.Single([.. read.BulkZoneSchedules.Where(z => z.ScheduleId == rowId)]);
        }

        Assert.Equal(new TimeSpan(8, 0, 0), read.TblBulkRunScheduleDays.Single(r => r.BulkRunScheduleId == copy).StartTime);
    }

    [Fact]
    public async Task Unticking_a_day_of_identical_unreferenced_copies_deletes_both()
    {
        var (svc, opts, id, mon, tue) = await NewAsync();
        var copy = await PlantCopyAsync(opts, mon);
        var save = Save(id, mon, tue);
        save.DayWindows = [.. save.DayWindows.Where(w => w.DayOfWeek == 2)];

        await svc.UpsertAsync(save);

        await using var read = CockpitTestHarness.Context(opts);
        Assert.Empty(read.TblBulkRunScheduleDays.Where(r => r.BulkRunScheduleId == mon || r.BulkRunScheduleId == copy).ToList());
    }

    [Fact]
    public void F2_real_convert_reasons_include_a_cutoff_exception_for_the_blank_row_and_the_plain_banner_still_fires()
    {
        // Reason string uspScheduleConvert really returned on local NZ for
        // #185 with Thursday's referenced copy blanked beside the live row
        // (review1206bfix/f2_185.out), moved to Monday. The blank row has a
        // NULL cutoff, so section 11 adds CutoffExceptionNotExpressible for
        // its day. N1: ExplainedByKeptBlankRows accepts that token for a
        // DuplicateDay weekday whose blank row has no cutoff.
        const string real =
            "DuplicateDay:1:distinct-windows-needs-split;WindowVariesByDay;PayloadVaries:AutoBook;"
            + "PayloadVaries:Description;PayloadVaries:MaxJobs;PayloadVaries:Region;PayloadVaries:SpeedId;"
            + "CutoffExceptionNotExpressible:1;";
        var live1 = new TblBulkRunScheduleDay { BulkRunScheduleId = 1, DayOfWeek = 1, StartTime = new TimeSpan(9, 0, 0), EndTime = new TimeSpan(17, 0, 0), Region = 1, MaxJobs = 5, SpeedId = 1, CutoffDay = 1, CutoffTime = new TimeSpan(15, 0, 0) };
        var blank1 = new TblBulkRunScheduleDay { BulkRunScheduleId = 2, DayOfWeek = 1, MaxJobs = 0 };
        var live2 = new TblBulkRunScheduleDay { BulkRunScheduleId = 3, DayOfWeek = 2, StartTime = new TimeSpan(9, 0, 0), EndTime = new TimeSpan(17, 0, 0), Region = 1, MaxJobs = 5, SpeedId = 1, CutoffDay = 2, CutoffTime = new TimeSpan(15, 0, 0) };

        var withoutCutoffToken = ScheduleService.ExplainedByKeptBlankRows(
            real.Replace("CutoffExceptionNotExpressible:1;", ""), [live1, blank1, live2], out _);
        var withReal = ScheduleService.ExplainedByKeptBlankRows(real, [live1, blank1, live2], out _);

        Assert.True(withoutCutoffToken);
        Assert.True(withReal);

        // Fails closed: the live row itself has no cutoff, or the weekday is
        // not a duplicate day.
        var liveNoCutoff = new TblBulkRunScheduleDay { BulkRunScheduleId = 1, DayOfWeek = 1, StartTime = new TimeSpan(9, 0, 0), EndTime = new TimeSpan(17, 0, 0), Region = 1, MaxJobs = 5, SpeedId = 1 };
        Assert.False(ScheduleService.ExplainedByKeptBlankRows(real, [liveNoCutoff, blank1, live2], out _));
        Assert.False(ScheduleService.ExplainedByKeptBlankRows(real + "CutoffExceptionNotExpressible:2;", [live1, blank1, live2], out _));
    }
}
