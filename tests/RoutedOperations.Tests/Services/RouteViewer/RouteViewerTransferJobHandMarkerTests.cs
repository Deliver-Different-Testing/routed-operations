// Route roster reaches jobs, fix round 2 (review N1). Spec D1: a job a person
// assigned by hand is never re-pointed by the roster apply. The Route Viewer
// single-job transfer (legacy RVW_stpTransferJob, by courier CODE) is a hand
// assignment, so after the proc it must leave a 'Hand' RouteAutoAssignLog row
// (dbo.UTL_stpRouteRoster_MarkHandAssigned) naming the courier the job really
// ended on. These tests pin the order, that a failed transfer writes no
// marker, and that a failed marker does not fail a transfer that happened.
//
// InMemory cannot run stored procedures, so a subclass replaces the two SP
// seams and records what would have run, in order.
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using RoutedOperations.Core.Application.Services.Np;
using RoutedOperations.Core.Application.Services.RouteViewer;
using RoutedOperations.Core.Domain;

namespace RoutedOperations.Tests.Services.RouteViewer;

public class RouteViewerTransferJobHandMarkerTests
{
    private sealed class RecordingService(
        IDbContextFactory<DynamicDespatchDbContext> factory, INpScopeResolver resolver, INpScopeGuard guard,
        IHttpContextAccessor accessor)
        : RouteViewerJobActionService(factory, resolver, guard, accessor,
            NullLogger<RouteViewerJobActionService>.Instance)
    {
        public List<string> Calls { get; } = [];
        public bool TransferThrows { get; set; }
        public bool MarkerThrows { get; set; }

        protected override Task TransferJobProcAsync(int jobId, string fromCourierCode, string toCourierCode)
        {
            if (TransferThrows)
            {
                throw new InvalidOperationException("transfer blew up");
            }

            Calls.Add($"transfer:{jobId}:{fromCourierCode}->{toCourierCode}");
            return Task.CompletedTask;
        }

        protected override Task MarkHandAssignedToCurrentCourierAsync(int jobId)
        {
            if (MarkerThrows)
            {
                throw new InvalidOperationException("marker blew up");
            }

            Calls.Add($"mark:{jobId}");
            return Task.CompletedTask;
        }
    }

    private static RecordingService NewSvc()
    {
        var opts = RouteViewerTestHarness.NewOptions();
        var accessor = Substitute.For<IHttpContextAccessor>();
        accessor.HttpContext.Returns(new DefaultHttpContext());
        return new RecordingService(RouteViewerTestHarness.Factory(opts), Substitute.For<INpScopeResolver>(),
            Substitute.For<INpScopeGuard>(), accessor);
    }

    [Fact]
    public async Task Transfer_marks_the_job_as_hand_assigned_after_the_proc()
    {
        var svc = NewSvc();

        await svc.TransferJobAsync(7, "22", "2");

        // Marker last: it reads the courier the proc left on the job, or the
        // nightly roster apply would move the dispatcher's pick back.
        Assert.Equal(new[] { "transfer:7:22->2", "mark:7" }, svc.Calls);
    }

    [Fact]
    public async Task Failed_transfer_writes_no_marker_and_still_fails()
    {
        var svc = NewSvc();
        svc.TransferThrows = true;

        await Assert.ThrowsAsync<InvalidOperationException>(() => svc.TransferJobAsync(7, "22", "2"));

        Assert.Empty(svc.Calls);
    }

    [Fact]
    public async Task Marker_failure_does_not_fail_a_transfer_that_happened()
    {
        var svc = NewSvc();
        svc.MarkerThrows = true;

        // The job is on the new courier; turning that into an error would make
        // the dispatcher retry a transfer that already went through.
        await svc.TransferJobAsync(7, "22", "2");

        Assert.Equal(new[] { "transfer:7:22->2" }, svc.Calls);
    }
}
