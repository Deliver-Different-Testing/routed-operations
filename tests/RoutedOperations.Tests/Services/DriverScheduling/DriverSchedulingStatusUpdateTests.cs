using RoutedOperations.Tests.Services.DriverScheduling;
using static RoutedOperations.Tests.Services.DriverScheduling.StatusUpdateHarness;

namespace RoutedOperations.Tests.Services.DriverScheduling;

/// <summary>ScheduleResponseStatusUpdateAsync: not-found, and the Available
/// conflict guard (existing availability + batch peers).</summary>
public class DriverSchedulingStatusUpdateTests
{
    [Fact]
    public async Task Unknown_response_id_is_rejected()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedAsync(opts, new[] { Cour(1) }, new[] { Sched(1, Future, 8, 17) }, new[] { Resp(10, 1, 1, 3) });

        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() => UpdateAsync(NewSvc(opts), 1, 10, 999));
        Assert.Contains("not found", ex.Message);
        Assert.Equal(3, (await ReadAsync(opts)).Responses.Single().StatusId);
    }

    [Fact]
    public async Task Available_is_rejected_when_courier_already_available_on_overlapping_notified_schedule()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedAsync(opts, new[] { Cour(1) },
            new[] { Sched(1, Future, 8, 12), Sched(2, Future, 10, 14) },
            new[] { Resp(10, 1, 1, 1), Resp(11, 2, 1, 3) });

        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() => UpdateAsync(NewSvc(opts), 1, 11));
        Assert.Contains("Conflicting schedule", ex.Message);
        Assert.Equal(3, (await ReadAsync(opts)).Responses.Single(r => r.Id == 11).StatusId);
    }

    [Fact]
    public async Task Available_is_allowed_when_overlapping_availability_is_on_an_unnotified_schedule()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedAsync(opts, new[] { Cour(1) },
            new[] { Sched(1, Future, 8, 12, notified: false), Sched(2, Future, 10, 14) },
            new[] { Resp(10, 1, 1, 1), Resp(11, 2, 1, 3) });

        await UpdateAsync(NewSvc(opts), 1, 11);

        Assert.Equal(1, (await ReadAsync(opts)).Responses.Single(r => r.Id == 11).StatusId);
    }

    [Fact]
    public async Task Available_is_allowed_when_schedules_do_not_overlap()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedAsync(opts, new[] { Cour(1) },
            new[] { Sched(1, Future, 8, 10), Sched(2, Future, 12, 14) },
            new[] { Resp(10, 1, 1, 1), Resp(11, 2, 1, 3) });

        await UpdateAsync(NewSvc(opts), 1, 11);

        Assert.Equal(1, (await ReadAsync(opts)).Responses.Single(r => r.Id == 11).StatusId);
    }

    [Fact]
    public async Task Available_overlap_on_a_different_courier_is_not_a_conflict()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedAsync(opts, new[] { Cour(1), Cour(2) },
            new[] { Sched(1, Future, 8, 12), Sched(2, Future, 10, 14) },
            new[] { Resp(10, 1, 1, 1), Resp(11, 2, 2, 3) });

        await UpdateAsync(NewSvc(opts), 1, 11);

        Assert.Equal(1, (await ReadAsync(opts)).Responses.Single(r => r.Id == 11).StatusId);
    }

    [Fact]
    public async Task Batch_of_non_overlapping_schedules_for_one_courier_is_allowed()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedAsync(opts, new[] { Cour(1) },
            new[] { Sched(1, Future, 8, 10), Sched(2, Future, 12, 14) },
            new[] { Resp(10, 1, 1, 3), Resp(11, 2, 1, 3) });

        await UpdateAsync(NewSvc(opts), 1, 10, 11);

        Assert.All((await ReadAsync(opts)).Responses, r => Assert.Equal(1, r.StatusId));
    }

    [Fact]
    public async Task Rows_already_available_are_excluded_from_the_conflict_check()
    {
        // Row 10 is already Available and overlaps row 11, but only the
        // non-Available row (11) is being flipped; 10 is a no-op and 11
        // conflicts with it through the "existing available" path.
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await SeedAsync(opts, new[] { Cour(1) },
            new[] { Sched(1, Future, 8, 12), Sched(2, Future, 10, 14) },
            new[] { Resp(10, 1, 1, 1), Resp(11, 2, 1, 3) });

        await Assert.ThrowsAsync<InvalidOperationException>(() => UpdateAsync(NewSvc(opts), 1, 10, 11));
    }
}
