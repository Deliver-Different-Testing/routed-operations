// Route roster reaches jobs, fix round 2 (review N1). Spec D1: a job a person
// assigned by hand is never re-pointed by the roster apply
// (dbo.UTL_stpRouteRoster_ApplyToJobs). The apply tells a hand pick apart by
// a 'Hand' RouteAutoAssignLog row, written by
// dbo.UTL_stpRouteRoster_MarkHandAssigned. These tests pin that the Route
// Viewer courier move writes that row AFTER the despatch succeeded (so the
// row names the courier the job really has), never for a job that failed,
// and that a failed marker write does not turn a good move into a failure.
//
// InMemory cannot run stored procedures, so a subclass replaces the three SP
// seams and records what would have run, in order.
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using RoutedOperations.Core.Application.Dtos.RouteViewer;
using RoutedOperations.Core.Application.Services.Np;
using RoutedOperations.Core.Application.Services.RouteViewer;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.RouteViewer;

public class RouteViewerAssignmentHandMarkerTests
{
    // Test values only, not real couriers.
    private const int FromCourier = 2, Target = 9;

    private sealed class RecordingService(
        IDbContextFactory<DynamicDespatchDbContext> factory, INpScopeResolver resolver, INpScopeGuard guard)
        : RouteViewerAssignmentService(factory, resolver, guard,
            Branches.BranchTestDoubles.Unrestricted(),
            NullLogger<RouteViewerAssignmentService>.Instance)
    {
        public List<string> Calls { get; } = [];
        public HashSet<int> DespatchThrowsFor { get; } = [];
        public bool MarkerThrows { get; set; }

        protected override Task RestoreJobAsync(int jobId)
        {
            Calls.Add($"restore:{jobId}");
            return Task.CompletedTask;
        }

        protected override Task DespatchJobToCourierAsync(int jobId, int courierId)
        {
            if (DespatchThrowsFor.Contains(jobId))
            {
                throw new InvalidOperationException("despatch blew up");
            }

            Calls.Add($"despatch:{jobId}->{courierId}");
            return Task.CompletedTask;
        }

        protected override Task MarkHandAssignedAsync(int jobId, int courierId)
        {
            if (MarkerThrows)
            {
                throw new InvalidOperationException("marker blew up");
            }

            Calls.Add($"mark:{jobId}->{courierId}");
            return Task.CompletedTask;
        }
    }

    private static (RecordingService svc, DynamicDespatchDbContext seed) NewSvc()
    {
        var opts = RouteViewerTestHarness.NewOptions();
        var seed = RouteViewerTestHarness.Context(opts);
        seed.TucCouriers.Add(new TucCourier { UccrId = FromCourier, Code = "22", Active = true });
        seed.TucCouriers.Add(new TucCourier { UccrId = Target, Code = "2", Active = true });
        var resolver = Substitute.For<INpScopeResolver>();
        resolver.ResolveAsync().Returns(new NpScope(true, null));
        var svc = new RecordingService(RouteViewerTestHarness.Factory(opts), resolver, Substitute.For<INpScopeGuard>());
        return (svc, seed);
    }

    private static void Job(DynamicDespatchDbContext seed, int id, int? courierId) =>
        seed.TucJobs.Add(new TucJob { UcjbId = id, UcjbNumber = $"J{id}", UcjbCourierId = courierId });

    private static BulkAssignRequest ToTarget(params int[] ids) =>
        new() { JobIds = [.. ids], TargetType = "Courier", TargetId = Target };

    [Fact]
    public async Task Hand_move_marks_the_job_as_hand_assigned_after_the_despatch()
    {
        var (svc, seed) = NewSvc();
        Job(seed, 1, FromCourier);
        Job(seed, 2, null);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        await svc.AssignAsync(ToTarget(1, 2));

        // Marker last: it must name the courier the job actually ended on, or
        // the nightly roster apply would move the dispatcher's pick back.
        Assert.Equal(new[]
        {
            "restore:1", $"despatch:1->{Target}", $"mark:1->{Target}",
            $"despatch:2->{Target}", $"mark:2->{Target}"
        }, svc.Calls);
    }

    [Fact]
    public async Task Failed_move_writes_no_marker()
    {
        var (svc, seed) = NewSvc();
        Job(seed, 1, FromCourier);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);
        svc.DespatchThrowsFor.Add(1);

        var result = await svc.AssignAsync(ToTarget(1));

        // The job is on nobody now; a Hand row would wrongly pin it to Target.
        Assert.Equal(new[] { "restore:1" }, svc.Calls);
        Assert.Equal(1, result.Failed);
    }

    [Fact]
    public async Task Marker_failure_does_not_fail_a_move_that_already_happened()
    {
        var (svc, seed) = NewSvc();
        Job(seed, 1, FromCourier);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);
        svc.MarkerThrows = true;

        var result = await svc.AssignAsync(ToTarget(1));

        // The job is despatched to Target; reporting it as failed or "now
        // unassigned" would be false. A despatched job is also not one the
        // apply's release-backlog rule (status 0 only) can touch.
        Assert.Equal(1, result.Succeeded);
        Assert.Equal(0, result.Failed);
        Assert.Empty(result.FailedJobs);
    }
}
