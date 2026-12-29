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
/// UC #1206 retest (2026-12-24). A schedule whose weekdays carry two live
/// day rows that book differently could not be saved at all: the N2 guard
/// refused and told the operator to ask support. Decisions D1-D7: the refusal
/// stays (nothing written without a choice), but it now carries the row sets
/// so the modal can let the operator pick ONE whole set, and the server
/// checks the pick itself before it drops anything. Prod shape: #1139-style
/// two copies of every weekday whose linehaul leg Amount differs
/// (21.7877 vs 20.2055).
/// </summary>
public sealed class ScheduleServiceRowPickTests : IDisposable
{
    private const decimal AmountA = 21.7877m;
    private const decimal AmountB = 20.2055m;

    private readonly List<DbConnection> _connections = [];

    public void Dispose()
    {
        foreach (var c in _connections)
        {
            c.Dispose();
        }
    }

    private ScheduleService NewSvc(out DbContextOptions<DespatchContext> opts)
    {
        var (sqliteOpts, connection) = CockpitTestHarness.NewSqliteOptions();
        _connections.Add(connection);
        opts = sqliteOpts;
        return SvcOver(opts);
    }

    /// <summary>A service on an existing database: what a second HTTP
    /// request gets (the service and its context are per request).</summary>
    private static ScheduleService SvcOver(DbContextOptions<DespatchContext> opts)
    {
        var accessor = new HttpContextAccessor();
        return new ScheduleService(
            CockpitTestHarness.Factory(opts),
            NullLogger<ScheduleService>.Instance,
            new TenantScopedCache(new MemoryCache(new MemoryCacheOptions()), accessor),
            Substitute.For<IScheduleConverter>(),
            accessor);
    }

    // No tenant claim in tests, so the service's "today" is the UTC date.
    private static DateTime Today => DateTime.UtcNow.Date;

    private sealed record TwoSets(
        ScheduleService Svc, DbContextOptions<DespatchContext> Opts, int ScheduleId,
        int AMon, int ATue, int BMon, int BTue);

    /// <summary>Mon + Tue schedule (set A: leg Amount 21.7877), then a copy
    /// of each row whose leg Amount is 20.2055 (set B). Every weekday now
    /// has two live rows that book differently.</summary>
    private async Task<TwoSets> NewScheduleWithTwoSetsAsync()
    {
        var svc = NewSvc(out var opts);
        var created = await svc.UpsertAsync(ValidRequest());
        int aMon, aTue;
        await using (var seed = CockpitTestHarness.Context(opts))
        {
            var rows = seed.TblBulkRunScheduleDays.Where(r => r.ScheduleId == created.ScheduleId).ToList();
            aMon = rows.Single(r => r.DayOfWeek == 1).BulkRunScheduleId;
            aTue = rows.Single(r => r.DayOfWeek == 2).BulkRunScheduleId;
            foreach (var id in new[] { aMon, aTue })
                seed.TblBulkScheduleLinehauls.Add(new TblBulkScheduleLinehaul
                {
                    BulkRunScheduleId = id, Active = true, InsertToBulk = true,
                    Name = "Akl - Ham", LegOrder = 1, Amount = AmountA
                });
            await seed.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        var bMon = await AddCopyAsync(opts, aMon, AmountB);
        var bTue = await AddCopyAsync(opts, aTue, AmountB);
        await EnforceDayRowForeignKeysAsync(opts);
        return new TwoSets(svc, opts, created.ScheduleId, aMon, aTue, bMon, bTue);
    }

    /// <summary>Copies a day row with its zones and legs; optionally changes
    /// the copy's leg Amount or its CutoffTime.</summary>
    private static async Task<int> AddCopyAsync(
        DbContextOptions<DespatchContext> opts, int sourceRowId, decimal? amount = null, TimeSpan? cutoffTime = null)
    {
        await using var seed = CockpitTestHarness.Context(opts);
        var source = seed.TblBulkRunScheduleDays.Single(r => r.BulkRunScheduleId == sourceRowId);
        var copy = (TblBulkRunScheduleDay)seed.Entry(source).CurrentValues.ToObject();
        copy.BulkRunScheduleId = 0;
        if (cutoffTime.HasValue)
        {
            copy.CutoffTime = cutoffTime;
        }
        seed.TblBulkRunScheduleDays.Add(copy);
        await seed.SaveChangesAsync();
        foreach (var z in seed.BulkZoneSchedules.AsNoTracking().Where(z => z.ScheduleId == sourceRowId).ToList())
            seed.BulkZoneSchedules.Add(new BulkZoneSchedule { ScheduleId = copy.BulkRunScheduleId, Zone = z.Zone, Active = z.Active });
        foreach (var l in seed.TblBulkScheduleLinehauls.AsNoTracking().Where(l => l.BulkRunScheduleId == sourceRowId).ToList())
        {
            l.Id = 0;
            l.BulkRunScheduleId = copy.BulkRunScheduleId;
            if (amount.HasValue)
            {
                l.Amount = amount;
            }
            seed.TblBulkScheduleLinehauls.Add(l);
        }
        await seed.SaveChangesAsync();
        return copy.BulkRunScheduleId;
    }

    /// <summary>Real SQL Server has NO ACTION foreign keys from the legs and
    /// the zones to tblBulkRunScheduleDay. The EF model does not map them, so
    /// SQLite has none and EF does not order the deletes. These triggers
    /// refuse a day row delete while a child row is left, as SQL Server does.</summary>
    private static async Task EnforceDayRowForeignKeysAsync(DbContextOptions<DespatchContext> opts)
    {
        await using var ctx = CockpitTestHarness.Context(opts);
        await ctx.Database.ExecuteSqlRawAsync("""
            CREATE TRIGGER fk_leg_day BEFORE DELETE ON tblBulkRunScheduleDay
            WHEN EXISTS (SELECT 1 FROM tblBulkScheduleLinehaul l WHERE l.BulkRunScheduleId = OLD.BulkRunScheduleId)
            BEGIN SELECT RAISE(ABORT, 'FK tblBulkScheduleLinehaul'); END;
            CREATE TRIGGER fk_zone_day BEFORE DELETE ON tblBulkRunScheduleDay
            WHEN EXISTS (SELECT 1 FROM BulkZoneSchedule z WHERE z.ScheduleId = OLD.BulkRunScheduleId)
            BEGIN SELECT RAISE(ABORT, 'FK BulkZoneSchedule'); END;
            """, TestContext.Current.CancellationToken);
    }

    [Fact]
    public async Task UntickedDay_WithLinehaulLeg_DeletesTheLegBeforeTheDayRow()
    {
        var svc = NewSvc(out var opts);
        var created = await svc.UpsertAsync(ValidRequest());
        int mon, tue;
        await using (var seed = CockpitTestHarness.Context(opts))
        {
            var rows = seed.TblBulkRunScheduleDays.Where(r => r.ScheduleId == created.ScheduleId).ToList();
            mon = rows.Single(r => r.DayOfWeek == 1).BulkRunScheduleId;
            tue = rows.Single(r => r.DayOfWeek == 2).BulkRunScheduleId;
            foreach (var id in new[] { mon, tue })
                seed.TblBulkScheduleLinehauls.Add(new TblBulkScheduleLinehaul
                {
                    BulkRunScheduleId = id, Active = true, InsertToBulk = true,
                    Name = "Akl - Ham", LegOrder = 1, Amount = AmountA
                });
            await seed.SaveChangesAsync(TestContext.Current.CancellationToken);
        }
        await EnforceDayRowForeignKeysAsync(opts);

        var save = ValidRequest();
        save.ScheduleId = created.ScheduleId;
        save.Linehauls = null;
        save.DayWindows = [.. save.DayWindows.Where(w => w.DayOfWeek == 1)];
        save.DayWindows[0].Id = mon;
        await SvcOver(opts).UpsertAsync(save);

        await using var read = CockpitTestHarness.Context(opts);
        Assert.Equal([mon], read.TblBulkRunScheduleDays.Where(r => r.ScheduleId == created.ScheduleId).Select(r => r.BulkRunScheduleId).ToList());
        Assert.Empty(read.TblBulkScheduleLinehauls.Where(l => l.BulkRunScheduleId == tue).ToList());
        Assert.Equal(AmountA, read.TblBulkScheduleLinehauls.Single(l => l.BulkRunScheduleId == mon).Amount);
    }

    [Fact]
    public async Task PickForADaySavedWithAnotherRow_IsRefused()
    {
        var s = await NewScheduleWithTwoSetsAsync();
        var conflict = await ConflictOf(s.Svc, Save(s.ScheduleId, s.AMon, s.ATue));

        var ex = await Assert.ThrowsAsync<ScheduleDuplicateDayRowsException>(() => s.Svc.UpsertAsync(
            Save(s.ScheduleId, s.AMon, s.BTue,
                new DuplicateDayRowPickRequest { RowIds = [s.BMon, s.BTue], Token = conflict.Token })));

        Assert.Contains($"Monday row {s.BMon}, but the save does not", ex.Message);
        Assert.NotEmpty(ex.Conflict.Sets);
        AssertNothingWritten(s.Opts, s.AMon, s.ATue, s.BMon, s.BTue);
    }

    private static ScheduleGroupUpsertRequest ValidRequest() => new()
    {
        Name = "Pick Test",
        RegionId = 1,
        DayWindows =
        [
            new DayWindowUpsertRequest { DayOfWeek = 1, StartTime = "08:00", EndTime = "17:00", CutoffDay = 1, CutoffTime = "15:00" },
            new DayWindowUpsertRequest { DayOfWeek = 2, StartTime = "08:00", EndTime = "17:00", CutoffDay = 2, CutoffTime = "15:00" }
        ],
        Zones = [new ScheduleZoneUpsertRequest { Zone = 1, Active = true }],
        Linehauls = []
    };

    /// <summary>What the modal sends after the operator picked a set: the
    /// form was reloaded from that set, so the picked rows' ids are on the
    /// windows and zones / legs are left alone (null), keeping each kept
    /// row's own.</summary>
    private static ScheduleGroupUpsertRequest Save(int scheduleId, int monId, int tueId,
        DuplicateDayRowPickRequest? pick = null, string cutoffMon = "15:00")
    {
        var save = ValidRequest();
        save.ScheduleId = scheduleId;
        save.Zones = null;
        save.Linehauls = null;
        save.RowPick = pick;
        save.DayWindows =
        [
            new DayWindowUpsertRequest { Id = monId, DayOfWeek = 1, StartTime = "09:00", EndTime = "17:00", CutoffDay = 1, CutoffTime = cutoffMon },
            new DayWindowUpsertRequest { Id = tueId, DayOfWeek = 2, StartTime = "09:00", EndTime = "17:00", CutoffDay = 2, CutoffTime = "15:00" }
        ];
        return save;
    }

    /// <summary>The refusal the modal gets when it saves without a pick.</summary>
    private static async Task<DuplicateDayRowConflictDto> ConflictOf(ScheduleService svc, ScheduleGroupUpsertRequest save)
    {
        var ex = await Assert.ThrowsAsync<ScheduleDuplicateDayRowsException>(() => svc.UpsertAsync(save));
        return ex.Conflict;
    }

    private static void AssertNothingWritten(DbContextOptions<DespatchContext> opts, params int[] rowIds)
    {
        using var read = CockpitTestHarness.Context(opts);
        foreach (var id in rowIds)
        {
            var row = read.TblBulkRunScheduleDays.Single(r => r.BulkRunScheduleId == id);
            Assert.Equal(new TimeSpan(8, 0, 0), row.StartTime);
            Assert.Single([.. read.TblBulkScheduleLinehauls.Where(l => l.BulkRunScheduleId == id)]);
        }
    }

    // (a) D3: the form showed set A, the operator picked set B, the form was
    // reloaded from B and saved. Every kept day books B's leg Amount and the
    // A rows are gone. Before this the save could only be refused.
    [Fact]
    public async Task Picking_set_B_after_the_form_showed_set_A_saves_B_on_every_kept_day()
    {
        var s = await NewScheduleWithTwoSetsAsync();
        var conflict = await ConflictOf(s.Svc, Save(s.ScheduleId, s.AMon, s.ATue));

        await s.Svc.UpsertAsync(Save(s.ScheduleId, s.BMon, s.BTue,
            new DuplicateDayRowPickRequest { RowIds = [s.BMon, s.BTue], Token = conflict.Token }));

        await using var read = CockpitTestHarness.Context(s.Opts);
        var live = read.TblBulkRunScheduleDays.Where(r => r.ScheduleId == s.ScheduleId && r.StartTime != null)
            .Select(r => r.BulkRunScheduleId).OrderBy(i => i).ToArray();
        Assert.Equal(new[] { s.BMon, s.BTue }, live);
        foreach (var id in live)
        {
            Assert.Equal(AmountB, read.TblBulkScheduleLinehauls.Single(l => l.BulkRunScheduleId == id).Amount);
            Assert.Equal(new TimeSpan(9, 0, 0), read.TblBulkRunScheduleDays.Single(r => r.BulkRunScheduleId == id).StartTime);
        }
        // Unreferenced, so the A rows go through the drop path as deletes.
        Assert.DoesNotContain([.. read.TblBulkRunScheduleDays], r => r.BulkRunScheduleId == s.AMon || r.BulkRunScheduleId == s.ATue);
        Assert.Empty(read.TblBulkScheduleLinehauls.Where(l => l.BulkRunScheduleId == s.AMon || l.BulkRunScheduleId == s.ATue).ToList());
    }

    // (b) D1 + D2: no pick means refused, nothing written, and the refusal
    // carries the sets, the rows per weekday and what differs (the Amount),
    // so the operator can choose instead of asking support.
    [Fact]
    public async Task Save_without_a_pick_is_refused_writes_nothing_and_returns_the_sets()
    {
        var s = await NewScheduleWithTwoSetsAsync();

        var ex = await Assert.ThrowsAsync<ScheduleDuplicateDayRowsException>(
            () => s.Svc.UpsertAsync(Save(s.ScheduleId, s.AMon, s.ATue)));

        Assert.Contains("Nothing was saved.", ex.Message);
        var c = ex.Conflict;
        Assert.Equal(s.ScheduleId, c.ScheduleId);
        Assert.False(string.IsNullOrEmpty(c.Token));
        Assert.Equal(new short[] { 1, 2 }, c.ConflictDays);
        Assert.False(c.PickPerDay);
        Assert.Equal(2, c.Sets.Count);
        var a = c.Sets.Single(x => x.Rows.Any(r => r.Id == s.AMon));
        var b = c.Sets.Single(x => x.Rows.Any(r => r.Id == s.BMon));
        Assert.Equal(new[] { s.AMon, s.ATue }, a.Rows.Select(r => r.Id).ToArray());
        Assert.Equal(new[] { s.BMon, s.BTue }, b.Rows.Select(r => r.Id).ToArray());
        Assert.All(c.Sets, x => Assert.True(x.CoversAllDays));
        Assert.All(c.Sets, x => Assert.Null(x.NotPickableReason));
        Assert.All(c.Sets, x => Assert.NotNull(x.Detail));
        // Only what differs: the leg Amount, nothing the two sets share.
        Assert.Contains(a.Differences, d => d.Value.Contains("21.7877"));
        Assert.Contains(b.Differences, d => d.Value.Contains("20.2055"));
        Assert.DoesNotContain(a.Differences, d => d.Field.Contains("Region", StringComparison.OrdinalIgnoreCase));
        // The Detail is what the form reloads from: B's legs carry B's Amount.
        Assert.Equal(AmountB, b.Detail!.Linehauls.Single().Amount);

        AssertNothingWritten(s.Opts, s.AMon, s.ATue, s.BMon, s.BTue);
    }

    // (c) D4: the server does not trust the pick. A token from before the
    // rows changed, or a row id from another schedule, is refused and
    // nothing is written.
    [Fact]
    public async Task A_pick_whose_rows_changed_since_the_list_was_shown_is_refused()
    {
        var s = await NewScheduleWithTwoSetsAsync();
        var conflict = await ConflictOf(s.Svc, Save(s.ScheduleId, s.AMon, s.ATue));
        await using (var edit = CockpitTestHarness.Context(s.Opts))
        {
            edit.TblBulkScheduleLinehauls.Single(l => l.BulkRunScheduleId == s.BTue).Amount = 99m;
            await edit.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        var ex = await Assert.ThrowsAsync<ScheduleDuplicateDayRowsException>(() => SvcOver(s.Opts).UpsertAsync(
            Save(s.ScheduleId, s.BMon, s.BTue,
                new DuplicateDayRowPickRequest { RowIds = [s.BMon, s.BTue], Token = conflict.Token })));

        Assert.Contains("changed", ex.Message);
        Assert.NotEqual(conflict.Token, ex.Conflict.Token);
        AssertNothingWritten(s.Opts, s.AMon, s.ATue, s.BMon);
    }

    [Fact]
    public async Task A_pick_naming_a_row_of_another_schedule_is_refused()
    {
        var s = await NewScheduleWithTwoSetsAsync();
        var conflict = await ConflictOf(s.Svc, Save(s.ScheduleId, s.AMon, s.ATue));
        var other = ValidRequest();
        other.Name = "Other schedule";
        var foreign = (await s.Svc.UpsertAsync(other)).DayWindows.First(d => d.DayOfWeek == 2).Id!.Value;

        var ex = await Assert.ThrowsAsync<ScheduleDuplicateDayRowsException>(() => s.Svc.UpsertAsync(
            Save(s.ScheduleId, s.BMon, s.BTue,
                new DuplicateDayRowPickRequest { RowIds = [s.BMon, foreign], Token = conflict.Token })));
        Assert.NotEmpty(ex.Conflict.Sets);

        Assert.Contains($"row {foreign}", ex.Message);
        AssertNothingWritten(s.Opts, s.AMon, s.ATue, s.BMon, s.BTue);
    }

    // (d) D7: a pick must not drop a row that still books or shows
    // something from today on. One case per holder. The message names the
    // row, the weekday and what holds it.
    [Theory]
    [InlineData("bulkjob", "a booked job")]
    [InlineData("shopwindow", "a shop delivery window")]
    [InlineData("route", "a route")]
    [InlineData("booking", "a recurring booking")]
    public async Task A_pick_that_would_drop_a_row_still_in_use_is_refused(string holder, string named)
    {
        var s = await NewScheduleWithTwoSetsAsync();
        await HoldRowAsync(s.Opts, holder, s.AMon, Today.AddDays(1));
        var conflict = await ConflictOf(s.Svc, Save(s.ScheduleId, s.AMon, s.ATue));

        var ex = await Assert.ThrowsAsync<ScheduleDuplicateDayRowsException>(() => s.Svc.UpsertAsync(
            Save(s.ScheduleId, s.BMon, s.BTue,
                new DuplicateDayRowPickRequest { RowIds = [s.BMon, s.BTue], Token = conflict.Token })));
        Assert.NotEmpty(ex.Conflict.Sets);

        // The refusal carries the sets again, so the modal can offer the
        // other one instead of leaving the operator without the picker.
        Assert.Equal(2, Assert.IsType<ScheduleDuplicateDayRowsException>(ex).Conflict.Sets.Count);
        Assert.Contains($"row {s.AMon}", ex.Message);
        Assert.Contains("Monday", ex.Message);
        Assert.Contains(named, ex.Message);
        Assert.Contains("Nothing was saved.", ex.Message);
        AssertNothingWritten(s.Opts, s.AMon, s.ATue, s.BMon, s.BTue);
    }

    private static async Task HoldRowAsync(DbContextOptions<DespatchContext> opts, string holder, int rowId, DateTime date)
    {
        await using var seed = CockpitTestHarness.Context(opts);
        switch (holder)
        {
            case "bulkjob":
                seed.TblBulkJobs.Add(NewBulkJob("J-HOLD", rowId, date));
                break;
            case "shopwindow":
                // Not in the EF model; the save path checks it by name.
                await seed.Database.ExecuteSqlRawAsync(
                    "CREATE TABLE IF NOT EXISTS ShopWindow (ShopWindowId INTEGER PRIMARY KEY, ScheduleId INT)");
                await seed.Database.ExecuteSqlRawAsync($"INSERT INTO ShopWindow (ScheduleId) VALUES ({rowId})");
                break;
            case "route":
                await seed.Database.ExecuteSqlRawAsync(
                    $"INSERT INTO tblRouteSchedule (RouteId, ScheduleId) VALUES (1, {rowId})");
                break;
            case "booking":
                seed.TucJobBookings.Add(new TucJobBooking
                {
                    UcbkId = 900, UcbkJobNumber = "B-HOLD", UcbkActive = true, ScheduleId = rowId
                });
                break;
        }
        await seed.SaveChangesAsync();
    }

    private static TblBulkJob NewBulkJob(string jobNumber, int rowId, DateTime date, bool isVoid = false) => new()
    {
        JobNumber = jobNumber, ClientId = 1, ClientCode = "C",
        BookDate = date, BookTime = date, JobStatus = 0, Speed = 1,
        FromAddress = "F", ToAddress = "T", RunOrder = 1,
        ScheduleId = rowId, Void = isVoid
    };

    // (e) D5: rows that differ only in a per-day field (here the cutoff)
    // are one set, and the pick is per weekday. Picking Monday's other row
    // saves and the row not picked is dropped.
    [Fact]
    public async Task Rows_differing_only_in_cutoff_are_picked_per_weekday_and_save()
    {
        var svc = NewSvc(out var opts);
        var created = await svc.UpsertAsync(ValidRequest());
        int mon, tue;
        await using (var seed = CockpitTestHarness.Context(opts))
        {
            var rows = seed.TblBulkRunScheduleDays.Where(r => r.ScheduleId == created.ScheduleId).ToList();
            mon = rows.Single(r => r.DayOfWeek == 1).BulkRunScheduleId;
            tue = rows.Single(r => r.DayOfWeek == 2).BulkRunScheduleId;
        }
        var monLate = await AddCopyAsync(opts, mon, cutoffTime: new TimeSpan(14, 0, 0));
        var conflict = await ConflictOf(svc, Save(created.ScheduleId, mon, tue));
        Assert.True(conflict.PickPerDay);
        Assert.Equal(new short[] { 1 }, conflict.ConflictDays);
        var row = conflict.Sets.Single().Rows.Single(r => r.Id == monLate);
        Assert.Contains(row.DayDifferences, d => d.Value.Contains("14:00"));

        await svc.UpsertAsync(Save(created.ScheduleId, monLate, tue,
            new DuplicateDayRowPickRequest { RowIds = [monLate, tue], Token = conflict.Token }, cutoffMon: "14:00"));

        await using var read = CockpitTestHarness.Context(opts);
        Assert.DoesNotContain([.. read.TblBulkRunScheduleDays], r => r.BulkRunScheduleId == mon);
        Assert.Equal(new TimeSpan(14, 0, 0), read.TblBulkRunScheduleDays.Single(r => r.BulkRunScheduleId == monLate).CutoffTime);
    }

    // (f) D5: set B exists only on Monday, so it does not cover the
    // schedule's days. It is listed with the reason and cannot be picked,
    // neither mixed with A's Tuesday nor with Tuesday dropped.
    [Fact]
    public async Task A_set_that_does_not_cover_every_day_cannot_be_picked()
    {
        var s = await NewScheduleWithTwoSetsAsync();
        await using (var del = CockpitTestHarness.Context(s.Opts))
        {
            del.TblBulkScheduleLinehauls.RemoveRange(del.TblBulkScheduleLinehauls.Where(l => l.BulkRunScheduleId == s.BTue));
            del.BulkZoneSchedules.RemoveRange(del.BulkZoneSchedules.Where(z => z.ScheduleId == s.BTue));
            await del.SaveChangesAsync(TestContext.Current.CancellationToken);
            del.TblBulkRunScheduleDays.Remove(del.TblBulkRunScheduleDays.Single(r => r.BulkRunScheduleId == s.BTue));
            await del.SaveChangesAsync(TestContext.Current.CancellationToken);
        }
        var conflict = await ConflictOf(s.Svc, Save(s.ScheduleId, s.AMon, s.ATue));
        var b = conflict.Sets.Single(x => x.Rows.Any(r => r.Id == s.BMon));
        Assert.False(b.CoversAllDays);
        Assert.Contains("Tuesday", b.NotPickableReason);
        Assert.Null(b.Detail);

        var mixed = await Assert.ThrowsAsync<ScheduleDuplicateDayRowsException>(() => s.Svc.UpsertAsync(
            Save(s.ScheduleId, s.BMon, s.ATue,
                new DuplicateDayRowPickRequest { RowIds = [s.BMon, s.ATue], Token = conflict.Token })));
        Assert.NotEmpty(mixed.Conflict.Sets);
        Assert.Contains("Nothing was saved.", mixed.Message);

        var mondayOnly = Save(s.ScheduleId, s.BMon, s.ATue,
            new DuplicateDayRowPickRequest { RowIds = [s.BMon], Token = conflict.Token });
        mondayOnly.DayWindows = [.. mondayOnly.DayWindows.Where(w => w.DayOfWeek == 1)];
        var dropped = await Assert.ThrowsAsync<ScheduleDuplicateDayRowsException>(() => s.Svc.UpsertAsync(mondayOnly));
        Assert.NotEmpty(dropped.Conflict.Sets);
        Assert.Contains("Tuesday", dropped.Message);

        AssertNothingWritten(s.Opts, s.AMon, s.ATue, s.BMon);
    }

    // Unticking a weekday that HAS a conflict, after the pick: the operator
    // has seen both rows, so the day goes; but the row not picked still may
    // not be dropped while a future job uses it (D7).
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Unticking_a_conflicting_day_after_the_pick_drops_it_unless_the_other_row_is_in_use(bool held)
    {
        var s = await NewScheduleWithTwoSetsAsync();
        if (held)
        {
            await HoldRowAsync(s.Opts, "bulkjob", s.AMon, Today.AddDays(1));
        }

        var conflict = await ConflictOf(s.Svc, Save(s.ScheduleId, s.AMon, s.ATue));
        var save = Save(s.ScheduleId, s.BMon, s.BTue,
            new DuplicateDayRowPickRequest { RowIds = [s.BMon, s.BTue], Token = conflict.Token });
        save.DayWindows = [.. save.DayWindows.Where(w => w.DayOfWeek == 2)];

        if (held)
        {
            var ex = await Assert.ThrowsAsync<ScheduleDuplicateDayRowsException>(() => s.Svc.UpsertAsync(save));
            Assert.Contains($"Monday row {s.AMon}", ex.Message);
            AssertNothingWritten(s.Opts, s.AMon, s.ATue, s.BMon, s.BTue);
            return;
        }

        await s.Svc.UpsertAsync(save);
        await using var read = CockpitTestHarness.Context(s.Opts);
        Assert.Equal(new[] { s.BTue }, read.TblBulkRunScheduleDays
            .Where(r => r.ScheduleId == s.ScheduleId && r.StartTime != null).Select(r => r.BulkRunScheduleId).ToArray());
    }

    // (g) D6 + D7: a dropped row whose jobs are all in the past (or void)
    // does not block the pick; the existing drop path blanks it because the
    // jobs still point at it, and deletes the unreferenced one.
    [Fact]
    public async Task A_dropped_row_with_only_past_or_void_jobs_is_blanked_and_the_save_succeeds()
    {
        var s = await NewScheduleWithTwoSetsAsync();
        await using (var seed = CockpitTestHarness.Context(s.Opts))
        {
            seed.TblBulkJobs.Add(NewBulkJob("J-PAST", s.AMon, Today.AddDays(-1)));
            seed.TblBulkJobs.Add(NewBulkJob("J-VOID", s.AMon, Today.AddDays(3), isVoid: true));
            await seed.SaveChangesAsync(TestContext.Current.CancellationToken);
        }
        var conflict = await ConflictOf(s.Svc, Save(s.ScheduleId, s.AMon, s.ATue));
        Assert.Equal(Today.AddDays(-1),
            conflict.Sets.SelectMany(x => x.Rows).Single(r => r.Id == s.AMon).LastJobDate);

        await s.Svc.UpsertAsync(Save(s.ScheduleId, s.BMon, s.BTue,
            new DuplicateDayRowPickRequest { RowIds = [s.BMon, s.BTue], Token = conflict.Token }));

        await using var read = CockpitTestHarness.Context(s.Opts);
        var blanked = read.TblBulkRunScheduleDays.Single(r => r.BulkRunScheduleId == s.AMon);
        Assert.Null(blanked.StartTime);
        Assert.Empty(read.TblBulkScheduleLinehauls.Where(l => l.BulkRunScheduleId == s.AMon).ToList());
        Assert.DoesNotContain([.. read.TblBulkRunScheduleDays], r => r.BulkRunScheduleId == s.ATue);
        Assert.Equal(AmountB, read.TblBulkScheduleLinehauls.Single(l => l.BulkRunScheduleId == s.BMon).Amount);
    }
}
