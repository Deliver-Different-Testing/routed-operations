// M8 (rostered partners, 2026-12-09). Route Viewer's Agent / Network Partner
// assign used to be one multi-row EF ExecuteUpdate (tucJob triggers are not
// multi-row safe, stamps were UTC, the courier was left on the job). It now
// runs dbo.UTL_stpJob_AssignAgent once per job and maps the proc's Outcome
// onto the result, so a job the proc refused (picked up, done, void,
// inactive partner) is named in the toast instead of being counted as
// assigned. After each Assigned job it writes the 'Hand' marker with the
// agent ids, so the roster apply (Steve D1) never moves the dispatcher's
// pick back to the rostered partner or driver.
//
// InMemory cannot run stored procedures, so a subclass replaces the proc
// seams and records what would have run, in order.
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using RoutedOperations.Core.Application.Dtos.RouteViewer;
using RoutedOperations.Core.Application.Services.Np;
using RoutedOperations.Core.Application.Services.RouteViewer;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.RouteViewer;

public class RouteViewerAssignmentAgentTests
{
    // Test values only, not real agents.
    private const int PlainAgent = 10, Partner = 20;

    private sealed class RecordingService(
        IDbContextFactory<DynamicDespatchDbContext> factory, INpScopeResolver resolver, INpScopeGuard guard)
        : RouteViewerAssignmentService(factory, resolver, guard,
            Branches.BranchTestDoubles.Unrestricted(),
            NullLogger<RouteViewerAssignmentService>.Instance)
    {
        public List<string> Calls { get; } = [];
        public Dictionary<int, string> OutcomeFor { get; } = [];
        public HashSet<int> AssignThrowsFor { get; } = [];
        public bool MarkerThrows { get; set; }

        protected override Task<string> AssignAgentToJobAsync(int jobId, int agentId, bool isNetworkPartner)
        {
            if (AssignThrowsFor.Contains(jobId))
            {
                throw new InvalidOperationException("assign blew up");
            }

            Calls.Add($"assign:{jobId}->{agentId}:{(isNetworkPartner ? "np" : "agent")}");
            return Task.FromResult(OutcomeFor.TryGetValue(jobId, out var o) ? o : "Assigned");
        }

        protected override Task MarkAgentHandAssignedAsync(int jobId, int agentId, int? npAgentId)
        {
            if (MarkerThrows)
            {
                throw new InvalidOperationException("marker blew up");
            }

            Calls.Add($"mark:{jobId}->agent {agentId}, np {npAgentId?.ToString() ?? "null"}");
            return Task.CompletedTask;
        }
    }

    private static (RecordingService svc, DynamicDespatchDbContext seed, INpScopeGuard guard) NewSvc()
    {
        var opts = RouteViewerTestHarness.NewOptions();
        var seed = RouteViewerTestHarness.Context(opts);
        seed.TucAgents.Add(new TucAgent { UcagId = PlainAgent, UcagName = "Plain Agent", IsNetworkPartner = false });
        seed.TucAgents.Add(new TucAgent { UcagId = Partner, UcagName = "Coastal Medical", IsNetworkPartner = true });
        var resolver = Substitute.For<INpScopeResolver>();
        resolver.ResolveAsync().Returns(new NpScope(true, null));
        var guard = Substitute.For<INpScopeGuard>();
        var svc = new RecordingService(RouteViewerTestHarness.Factory(opts), resolver, guard);
        return (svc, seed, guard);
    }

    private static void Job(DynamicDespatchDbContext seed, int id, int? parentId = null) =>
        seed.TucJobs.Add(new TucJob { UcjbId = id, UcjbNumber = $"J{id}", ParentId = parentId });

    private static BulkAssignRequest To(string type, int target, params int[] ids) =>
        new() { JobIds = [.. ids], TargetType = type, TargetId = target };

    [Fact]
    public async Task Partner_assign_runs_the_proc_per_job_and_marks_each_as_hand_assigned_with_both_agent_ids()
    {
        var (svc, seed, _) = NewSvc();
        Job(seed, 1);
        Job(seed, 2);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var result = await svc.AssignAsync(To("NetworkPartner", Partner, 1, 2));

        // One proc call per job (tucJob triggers are single-row), marker after
        // the proc said Assigned so the 'Hand' row names what the job now has.
        Assert.Equal(new[]
        {
            $"assign:1->{Partner}:np", $"mark:1->agent {Partner}, np {Partner}",
            $"assign:2->{Partner}:np", $"mark:2->agent {Partner}, np {Partner}",
        }, svc.Calls);
        Assert.Equal(2, result.Succeeded);
        Assert.Equal(0, result.Failed);
    }

    [Fact]
    public async Task Plain_agent_assign_marks_with_the_agent_and_no_partner_id()
    {
        var (svc, seed, _) = NewSvc();
        Job(seed, 1);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var result = await svc.AssignAsync(To("Agent", PlainAgent, 1));

        // NpAgentId NULL for a plain agent, as the proc writes it: a non-NULL
        // NpAgentId would make the job visible in a partner's portal.
        Assert.Equal(new[] { $"assign:1->{PlainAgent}:agent", $"mark:1->agent {PlainAgent}, np null" }, svc.Calls);
        Assert.Equal(1, result.Succeeded);
    }

    [Fact]
    public async Task One_level_children_of_a_picked_job_are_assigned_too_but_not_grandchildren()
    {
        var (svc, seed, _) = NewSvc();
        Job(seed, 1);
        Job(seed, 11, parentId: 1);
        Job(seed, 12, parentId: 1);
        Job(seed, 111, parentId: 11);
        Job(seed, 5); // not picked, not a child
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var result = await svc.AssignAsync(To("NetworkPartner", Partner, 1));

        // Same job set as the old EF update: picked jobs + one level of children.
        var assigned = svc.Calls.Where(c => c.StartsWith("assign:")).ToList();
        Assert.Equal(new[] { $"assign:1->{Partner}:np", $"assign:11->{Partner}:np", $"assign:12->{Partner}:np" }, assigned);
        Assert.Equal(3, result.Succeeded);
    }

    [Theory]
    [InlineData("SkippedPickedUp", "Job is already picked up.")]
    [InlineData("SkippedVoid", "Job is void.")]
    [InlineData("NotFound", "Job not found (it may have been archived).")]
    [InlineData("RefusedInactiveAgent", "Coastal Medical is inactive.")]
    [InlineData("RefusedNotNetworkPartner", "Coastal Medical is not a Network Partner.")]
    public async Task A_job_the_proc_refused_is_named_with_the_reason_and_gets_no_marker(string outcome, string reason)
    {
        var (svc, seed, _) = NewSvc();
        Job(seed, 1);
        Job(seed, 2);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);
        svc.OutcomeFor[2] = outcome;

        var result = await svc.AssignAsync(To("NetworkPartner", Partner, 1, 2));

        // Counted as assigned before, so a picked-up job looked moved to the
        // partner when it was not. A 'Hand' row for it would also be a lie.
        Assert.Equal(1, result.Succeeded);
        var rejected = Assert.Single(result.Rejected);
        Assert.Equal(2, rejected.JobId);
        Assert.Equal("J2", rejected.JobNumber);
        Assert.Equal(reason, rejected.Reason);
        Assert.DoesNotContain(svc.Calls, c => c.StartsWith("mark:2"));
    }

    // The proc's SkippedDone covers every status >= 5 except 105, plus 18 and
    // the done flag, so a fixed list of statuses in the text is wrong for most
    // of them (15 Ready to Pickup was not in the round-1 text). The toast names
    // the job's real status so the dispatcher sees why. Status values and
    // names are the tucJobStatus rows on local NZ and US.
    [Theory]
    [InlineData(15, "Ready to Pickup", true, "Job status is Ready to Pickup, so it cannot be handed to a partner.")]
    [InlineData(100, "On Hold", false, "Job status is On Hold, so it cannot be handed to an agent.")]
    // No tucJobStatus row for the status: neutral text, never a blank name.
    [InlineData(16, null, true, "Job's status does not allow it to be handed to a partner.")]
    // Done flag on an allowed status (2): naming "Allocated" would be false.
    [InlineData(2, "Allocated", false, "Job's status does not allow it to be handed to an agent.")]
    public async Task SkippedDone_names_the_jobs_real_status(int status, string? statusName, bool partner, string reason)
    {
        var (svc, seed, _) = NewSvc();
        seed.TucJobs.Add(new TucJob { UcjbId = 1, UcjbNumber = "J1", UcjbStatus = status });
        if (statusName != null)
        {
            seed.TucJobStatuses.Add(new TucJobStatus { UcjsId = status, UcjsName = statusName });
        }

        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);
        svc.OutcomeFor[1] = "SkippedDone";

        var result = await svc.AssignAsync(partner ? To("NetworkPartner", Partner, 1) : To("Agent", PlainAgent, 1));

        Assert.Equal(0, result.Succeeded);
        Assert.Equal(reason, Assert.Single(result.Rejected).Reason);
    }

    [Fact]
    public async Task A_proc_error_fails_that_job_only_and_names_it()
    {
        var (svc, seed, _) = NewSvc();
        Job(seed, 1);
        Job(seed, 2);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);
        svc.AssignThrowsFor.Add(1);

        var result = await svc.AssignAsync(To("Agent", PlainAgent, 1, 2));

        Assert.Equal(1, result.Succeeded);
        Assert.Equal(1, result.Failed);
        var failed = Assert.Single(result.FailedJobs);
        Assert.Equal(1, failed.JobId);
        // The proc runs in one transaction, so a failure leaves the job as it
        // was; it is not "now unassigned".
        Assert.False(failed.NowUnassigned);
        Assert.Contains(result.Errors, e => e.Contains("J1") && e.Contains("assign blew up"));
        Assert.DoesNotContain(svc.Calls, c => c.StartsWith("mark:1"));
    }

    [Fact]
    public async Task An_unknown_outcome_is_a_failure_not_a_success()
    {
        var (svc, seed, _) = NewSvc();
        Job(seed, 1);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);
        svc.OutcomeFor[1] = "SomethingNew";

        var result = await svc.AssignAsync(To("Agent", PlainAgent, 1));

        Assert.Equal(0, result.Succeeded);
        Assert.Equal(1, result.Failed);
        Assert.Contains(result.Errors, e => e.Contains("SomethingNew"));
        Assert.Empty(svc.Calls.Where(c => c.StartsWith("mark:")));
    }

    [Fact]
    public async Task Marker_failure_does_not_fail_an_assign_that_already_happened()
    {
        var (svc, seed, _) = NewSvc();
        Job(seed, 1);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);
        svc.MarkerThrows = true;

        var result = await svc.AssignAsync(To("NetworkPartner", Partner, 1));

        Assert.Equal(1, result.Succeeded);
        Assert.Equal(0, result.Failed);
        Assert.Empty(result.FailedJobs);
    }

    [Fact]
    public async Task Np_check_still_refuses_a_non_partner_before_any_proc_call()
    {
        var (svc, seed, guard) = NewSvc();
        Job(seed, 1);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var result = await svc.AssignAsync(To("NetworkPartner", PlainAgent, 1));

        Assert.Equal(1, result.Failed);
        Assert.Contains(result.Errors, e => e.Contains("not a Network Partner"));
        Assert.Empty(svc.Calls);
        await guard.Received(1).EnsureTucJobInScopeAsync(1);
    }
}
