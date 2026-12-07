using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging.Abstractions;
using RoutedOperations.Core.Application.Services.Schedule;
using RoutedOperations.Core.Application.Utilities;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.Schedule;

/// <summary>
/// PreviewOccurrencesAsync decision branches: not found / retired, no day
/// rows, count resolution (asked-for, detail, distinct weekdays), clamping,
/// weekday filtering, holiday blocking, closed cutoffs and absolute cutoffs.
/// InMemory provider, so "now" is UTC; schedules use a huge cutoff window so
/// "today" is open whenever the suite runs.
/// </summary>
public class SchedulePreviewOccurrencesTests
{
    private static ScheduleService NewSvc(out DynamicDespatchDbContext seed)
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        seed = CockpitTestHarness.Context(opts);
        var accessor = new HttpContextAccessor();
        var cache = new TenantScopedCache(new MemoryCache(new MemoryCacheOptions()), accessor);
        return new ScheduleService(CockpitTestHarness.Factory(opts),
            NullLogger<ScheduleService>.Instance, cache,
            Substitute.For<IScheduleConverter>(), accessor);
    }

    private static void Header(DynamicDespatchDbContext s, int id, bool retired = false) =>
        s.BulkRunScheduleHeaders.Add(new BulkRunScheduleHeader
        {
            ScheduleId = id, Name = "S" + id, IsActive = true, CreatedUtc = DateTime.UtcNow,
            CreatedBy = "seed", RetiredUtc = retired ? DateTime.UtcNow : null
        });

    private static void Day(DynamicDespatchDbContext s, int id, int dow, string? start = "10:00",
        int cutoffHours = -100000, byte? cutoffDay = null, TimeSpan? cutoffTime = null) =>
        s.TblBulkRunSchedules.Add(new TblBulkRunSchedule
        {
            Name = "S" + id, ScheduleId = id, DayOfWeek = (short)dow,
            StartTime = start == null ? null : TimeSpan.Parse(start),
            CutoffHours = cutoffHours, CutoffDay = cutoffDay, CutoffTime = cutoffTime
        });

    private static int Iso(string date)
    {
        var d = DateTime.Parse(date).DayOfWeek;
        return d == DayOfWeek.Sunday ? 7 : (int)d;
    }

    [Fact]
    public async Task Unknown_schedule_throws()
    {
        var svc = NewSvc(out _);
        await Assert.ThrowsAsync<InvalidOperationException>(() => svc.PreviewOccurrencesAsync(99, null));
    }

    [Fact]
    public async Task Retired_schedule_throws()
    {
        var svc = NewSvc(out var s);
        Header(s, 1, retired: true); Day(s, 1, 1);
        await s.SaveChangesAsync(TestContext.Current.CancellationToken);
        await Assert.ThrowsAsync<InvalidOperationException>(() => svc.PreviewOccurrencesAsync(1, null));
    }

    [Fact]
    public async Task No_day_rows_returns_empty()
    {
        var svc = NewSvc(out var s);
        Header(s, 1);
        await s.SaveChangesAsync(TestContext.Current.CancellationToken);
        Assert.Empty(await svc.PreviewOccurrencesAsync(1, 5));
    }

    [Theory]
    [InlineData(0)]
    [InlineData(-3)]
    public async Task Count_below_one_returns_empty(int count)
    {
        var svc = NewSvc(out var s);
        Header(s, 1); Day(s, 1, 1);
        await s.SaveChangesAsync(TestContext.Current.CancellationToken);
        Assert.Empty(await svc.PreviewOccurrencesAsync(1, count));
    }

    [Fact]
    public async Task Null_count_with_no_detail_defaults_to_distinct_weekday_count()
    {
        var svc = NewSvc(out var s);
        Header(s, 1);
        Day(s, 1, 2); Day(s, 1, 2, "09:00"); Day(s, 1, 4); // two weekdays, three rows
        await s.SaveChangesAsync(TestContext.Current.CancellationToken);
        var r = await svc.PreviewOccurrencesAsync(1, null);
        Assert.Equal(2, r.Count);
    }

    [Fact]
    public async Task Null_count_uses_detail_occurrences_ahead()
    {
        var svc = NewSvc(out var s);
        Header(s, 1);
        for (var d = 1; d <= 7; d++) Day(s, 1, d);
        s.BulkRunScheduleDetails.Add(new BulkRunScheduleDetail
        {
            ScheduleId = 1, WeekDays = "1111111", OccurrencesAhead = 4,
            CreatedUtc = DateTime.UtcNow, CreatedBy = "seed"
        });
        await s.SaveChangesAsync(TestContext.Current.CancellationToken);
        Assert.Equal(4, (await svc.PreviewOccurrencesAsync(1, null)).Count);
    }

    [Fact]
    public async Task Explicit_count_beats_detail()
    {
        var svc = NewSvc(out var s);
        Header(s, 1);
        for (var d = 1; d <= 7; d++) Day(s, 1, d);
        s.BulkRunScheduleDetails.Add(new BulkRunScheduleDetail
        {
            ScheduleId = 1, WeekDays = "1111111", OccurrencesAhead = 4,
            CreatedUtc = DateTime.UtcNow, CreatedBy = "seed"
        });
        await s.SaveChangesAsync(TestContext.Current.CancellationToken);
        Assert.Equal(2, (await svc.PreviewOccurrencesAsync(1, 2)).Count);
    }

    [Fact]
    public async Task Count_is_clamped_to_the_horizon()
    {
        var svc = NewSvc(out var s);
        Header(s, 1);
        for (var d = 1; d <= 7; d++) Day(s, 1, d);
        await s.SaveChangesAsync(TestContext.Current.CancellationToken);
        var r = await svc.PreviewOccurrencesAsync(1, 500);
        Assert.Equal(60, r.Count); // MaxOccurrencesAhead, daily schedule
        Assert.Equal(r.Select(o => o.Date).Distinct().Count(), r.Count);
    }

    [Fact]
    public async Task Only_scheduled_weekdays_are_offered_in_date_order()
    {
        var svc = NewSvc(out var s);
        Header(s, 1);
        Day(s, 1, 1, "08:30"); Day(s, 1, 5, "14:00");
        await s.SaveChangesAsync(TestContext.Current.CancellationToken);
        var r = await svc.PreviewOccurrencesAsync(1, 6);
        Assert.Equal(6, r.Count);
        Assert.All(r, o => Assert.True(o.DayOfWeek is 1 or 5));
        Assert.All(r, o => Assert.Equal(o.DayOfWeek, Iso(o.Date)));
        Assert.All(r, o => Assert.Equal(o.DayOfWeek == 1 ? "08:30" : "14:00", o.StartTime));
        Assert.Equal(r.Select(o => o.Date).OrderBy(x => x), r.Select(o => o.Date));
    }

    [Fact]
    public async Task Rows_without_start_time_or_valid_day_are_ignored()
    {
        var svc = NewSvc(out var s);
        Header(s, 1);
        Day(s, 1, 3, start: null); Day(s, 1, 9); Day(s, 1, 0);
        await s.SaveChangesAsync(TestContext.Current.CancellationToken);
        Assert.Empty(await svc.PreviewOccurrencesAsync(1, 5));
    }

    [Fact]
    public async Task Two_rows_for_a_weekday_offer_the_date_once_with_earliest_start()
    {
        var svc = NewSvc(out var s);
        Header(s, 1);
        Day(s, 1, 2, "11:00"); Day(s, 1, 2, "07:15");
        await s.SaveChangesAsync(TestContext.Current.CancellationToken);
        var r = await svc.PreviewOccurrencesAsync(1, 3);
        Assert.Equal(3, r.Count);
        Assert.All(r, o => Assert.Equal("07:15", o.StartTime));
        Assert.Equal(3, r.Select(o => o.Date).Distinct().Count());
    }

    [Fact]
    public async Task Blocking_holiday_skips_date_but_bookable_holiday_does_not()
    {
        var svc = NewSvc(out var s);
        Header(s, 1);
        for (var d = 1; d <= 7; d++) Day(s, 1, d);
        var today = DateTime.UtcNow.Date;
        s.TblHolidays.Add(new TblHoliday { Date = today.AddDays(1), CanBook = false });
        s.TblHolidays.Add(new TblHoliday { Date = today.AddDays(2), CanBook = true });
        await s.SaveChangesAsync(TestContext.Current.CancellationToken);
        var dates = (await svc.PreviewOccurrencesAsync(1, 4)).Select(o => o.Date).ToList();
        Assert.DoesNotContain(today.AddDays(1).ToString("yyyy-MM-dd"), dates);
        Assert.Contains(today.AddDays(2).ToString("yyyy-MM-dd"), dates);
    }

    [Fact]
    public async Task Run_whose_cutoff_has_passed_is_skipped()
    {
        var svc = NewSvc(out var s);
        Header(s, 1);
        // Cutoff is start minus 1 million hours: always closed.
        for (var d = 1; d <= 7; d++) Day(s, 1, d, cutoffHours: 1_000_000);
        await s.SaveChangesAsync(TestContext.Current.CancellationToken);
        // 1_000_000h before start is ~114 years ago, so cutoff < now: skipped everywhere.
        Assert.Empty(await svc.PreviewOccurrencesAsync(1, 5));
    }

    [Fact]
    public async Task Cutoff_hours_are_taken_back_from_start()
    {
        var svc = NewSvc(out var s);
        Header(s, 1);
        for (var d = 1; d <= 7; d++) Day(s, 1, d, "10:00", cutoffHours: 48);
        await s.SaveChangesAsync(TestContext.Current.CancellationToken);
        var r = await svc.PreviewOccurrencesAsync(1, 3);
        Assert.NotEmpty(r);
        foreach (var o in r)
        {
            var start = DateTime.Parse(o.Date + " " + o.StartTime);
            Assert.Equal(start.AddHours(-48).ToString("yyyy-MM-dd HH:mm"), o.CutoffAt);
        }
    }

    [Fact]
    public async Task Absolute_cutoff_pair_wins_over_hours()
    {
        var svc = NewSvc(out var s);
        Header(s, 1);
        // Cutoff the same ISO day at 03:00 for every weekday row.
        for (var d = 1; d <= 7; d++)
            Day(s, 1, d, "10:00", cutoffHours: 1_000_000, cutoffDay: (byte)d, cutoffTime: TimeSpan.Parse("03:00"));
        await s.SaveChangesAsync(TestContext.Current.CancellationToken);
        var r = await svc.PreviewOccurrencesAsync(1, 3);
        Assert.NotEmpty(r);
        Assert.All(r, o => Assert.EndsWith(" 03:00", o.CutoffAt));
        Assert.All(r, o => Assert.StartsWith(o.Date, o.CutoffAt));
    }
}
