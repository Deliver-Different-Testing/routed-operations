using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.BulkImport.Bulk;
using RoutedOperations.Core.Application.Services.BulkImport;
using RoutedOperations.Core.Application.Services.Routing;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;
using RoutedOperations.Infrastructure;

namespace RoutedOperations.Tests.Services.BulkImport;

/// <summary>
/// BulkCompleteJobs: the routed branch (run creation, job-run linking, courier assignment, per-job
/// stored-proc outcome) and the on-demand gaps the Core tests leave (courier assignment, child skips,
/// partial failure reporting). The UTL_stpJob_InsertFromRunBuilder call goes through the protected
/// virtual InsertFromRunBuilderAsync, replaced here by a recording stub.
/// </summary>
public class BulkImportBulkCompleteTests
{
    private const int ClientId = 5;

    private sealed class TestSvc : BulkImportServiceV2
    {
        public TestSvc(IDbContextFactory<DynamicDespatchDbContext> f, IHttpContextAccessor a, AddressService addr)
            : base(f, Substitute.For<IHttpClientFactory>(), a, addr, new BulkClientScope(a),
                Substitute.For<IBulkTruckPreflight>(), Substitute.For<IBulkTruckInserter>(), Substitute.For<IBulkP2PItemInserter>()) { }

        public List<(int BulkJobId, int? CourierId, string RunName, int RunOrder)> Calls = [];
        public HashSet<int> Failing = [];

        protected override Task InsertFromRunBuilderAsync(int bulkJobId, int? courierId, string runName, int runOrder)
        {
            Calls.Add((bulkJobId, courierId, runName, runOrder));
            if (Failing.Contains(bulkJobId))
            {
                throw new InvalidOperationException("proc boom");
            }

            return Task.CompletedTask;
        }
    }

    private static (TestSvc svc, DynamicDespatchDbContext db) NewSvc(Action<DynamicDespatchDbContext> seedAction)
    {
        var opts = BulkImportTestHarness.NewOptions();
        using (var seed = BulkImportTestHarness.Context(opts))
        {
            seedAction(seed);
            seed.SaveChanges();
        }
        var accessor = BulkImportTestHarness.Accessor("NZ");
        var factory = BulkImportTestHarness.Factory(opts);
        var here = new HereGeocodeService(new HttpClient(), new AppSettings { HereMapsApiKey = string.Empty });
        var addr = new AddressService(factory, accessor, here, BulkImportTestHarness.Cache(accessor), new BulkClientScope(accessor));
        return (new TestSvc(factory, accessor, addr), BulkImportTestHarness.Context(opts));
    }

    private static TblBulkJob Bulk(int id, bool done = false, int clientId = ClientId) =>
        new() { BulkJobId = id, JobNumber = $"B{id}", ClientId = clientId, Done = done };

    private static BulkJobCompleteRequest Req(string type, params BulkJobCompleteItem[] items) =>
        new() { ClientId = ClientId, JobType = type, Jobs = [.. items] };

    private static BulkJobCompleteItem Item(int id, string courier = null, string number = null) =>
        new() { JobId = id, CourierCode = courier, JobNumber = number };

    // ---------------- routed ----------------

    [Fact]
    public async Task Routed_completes_each_job_through_the_proc_in_request_order_on_one_new_run()
    {
        var (svc, db) = NewSvc(s => s.TblBulkJobs.AddRange(Bulk(1), Bulk(2)));

        var resp = await svc.BulkCompleteJobs(1, Req("Routed", Item(2), Item(1)));

        Assert.True(resp.Success);
        Assert.Contains(resp.Messages, m => m.Message == "Successfully completed 2 job(s).");
        Assert.Equal([(2, 1), (1, 2)], svc.Calls.Select(c => (c.BulkJobId, c.RunOrder)));
        Assert.All(svc.Calls, c => Assert.Equal("BulkImportComplete", c.RunName));

        var run = Assert.Single(db.TblBulkRuns);
        Assert.Equal("BulkImportComplete", run.Name);
        var links = db.TblBulkJobRuns.OrderBy(r => r.PickRunOrder).ToList();
        Assert.Equal([2, 1], links.Select(l => l.BulkJobId!.Value));
        Assert.All(links, l => Assert.Equal(run.Id, l.RunId));
    }

    [Fact]
    public async Task Routed_existing_job_run_is_moved_to_the_new_run_not_duplicated()
    {
        var (svc, db) = NewSvc(s =>
        {
            s.TblBulkJobs.Add(Bulk(1));
            s.TblBulkJobRuns.Add(new TblBulkJobRun { Id = 50, RunId = 999, BulkJobId = 1, PickRunOrder = 9 });
        });

        var resp = await svc.BulkCompleteJobs(1, Req("routed", Item(1)));

        Assert.True(resp.Success);
        var link = Assert.Single(db.TblBulkJobRuns);
        Assert.Equal(50, link.Id);
        Assert.Equal(db.TblBulkRuns.Single().Id, link.RunId);
        Assert.Equal(1, link.PickRunOrder);
    }

    [Fact]
    public async Task Routed_known_courier_code_is_stored_on_the_job_and_passed_to_the_proc()
    {
        var (svc, db) = NewSvc(s =>
        {
            s.TblBulkJobs.Add(Bulk(1));
            s.TucCouriers.Add(new TucCourier { UccrId = 77, Code = "DRV1", Active = true });
        });

        await svc.BulkCompleteJobs(1, Req("routed", Item(1, courier: "DRV1")));

        Assert.Equal(77, db.TblBulkJobs.Single().CourierId);
        Assert.Equal(77, Assert.Single(svc.Calls).CourierId);
    }

    [Fact]
    public async Task Routed_unknown_or_inactive_courier_code_still_completes_without_a_courier()
    {
        var (svc, db) = NewSvc(s =>
        {
            s.TblBulkJobs.AddRange(Bulk(1), Bulk(2));
            s.TucCouriers.Add(new TucCourier { UccrId = 77, Code = "OLD", Active = false });
        });

        var resp = await svc.BulkCompleteJobs(1, Req("routed", Item(1, courier: "GHOST"), Item(2, courier: "OLD")));

        Assert.True(resp.Success);
        Assert.All(svc.Calls, c => Assert.Null(c.CourierId));
        Assert.All(db.TblBulkJobs, j => Assert.Null(j.CourierId));
    }

    [Fact]
    public async Task Routed_already_done_and_missing_jobs_are_reported_and_skip_the_proc()
    {
        var (svc, _) = NewSvc(s => s.TblBulkJobs.AddRange(Bulk(1, done: true), Bulk(2)));

        var resp = await svc.BulkCompleteJobs(1, Req("routed", Item(1), Item(2), Item(404, number: "GHOST"), Item(405)));

        Assert.Equal(2, Assert.Single(svc.Calls).BulkJobId);
        Assert.True(resp.Success); // 3 failures < 4 requested
        var msg = resp.Messages.Single().Message;
        Assert.Contains("Completed 1 job(s) successfully. Failed to complete 3 job(s)", msg);
        Assert.Contains("B1: Already completed", msg);
        Assert.Contains("GHOST: Not found", msg);
        Assert.Contains("JobID 405: Not found", msg);
    }

    [Fact]
    public async Task Routed_job_of_another_client_is_not_found()
    {
        var (svc, _) = NewSvc(s => s.TblBulkJobs.Add(Bulk(1, clientId: 999)));

        var resp = await svc.BulkCompleteJobs(1, Req("routed", Item(1)));

        Assert.False(resp.Success);
        Assert.Empty(svc.Calls);
        Assert.Contains(resp.Messages, m => m.Message == "No jobs found to complete.");
    }

    [Fact]
    public async Task Routed_proc_failure_is_reported_per_job_and_run_order_only_advances_on_success()
    {
        var (svc, _) = NewSvc(s => s.TblBulkJobs.AddRange(Bulk(1), Bulk(2), Bulk(3)));
        svc.Failing.Add(2);

        var resp = await svc.BulkCompleteJobs(1, Req("routed", Item(1), Item(2), Item(3)));

        Assert.True(resp.Success); // 1 failure < 3 requested
        Assert.Equal([(1, 1), (2, 2), (3, 2)], svc.Calls.Select(c => (c.BulkJobId, c.RunOrder)));
        var msg = resp.Messages.Single().Message;
        Assert.Contains("Completed 2 job(s) successfully. Failed to complete 1 job(s)", msg);
        Assert.Contains("B2: proc boom", msg);
    }

    [Fact]
    public async Task Routed_every_proc_failing_is_a_failed_response()
    {
        var (svc, _) = NewSvc(s => s.TblBulkJobs.Add(Bulk(1)));
        svc.Failing.Add(1);

        var resp = await svc.BulkCompleteJobs(1, Req("routed", Item(1, number: "REF-1")));

        Assert.False(resp.Success);
        Assert.Contains("REF-1: proc boom", resp.Messages.Single().Message);
    }

    // ---------------- on-demand gaps ----------------

    [Fact]
    public async Task OnDemand_known_courier_code_is_assigned_and_the_note_names_the_contact()
    {
        var (svc, db) = NewSvc(s =>
        {
            s.TucClientContacts.Add(new TucClientContact { UcctId = 1, Active = true, UcctFirstname = "Ann", UcctSurname = "Lee", UcctEmail = "a@b.c" });
            s.TucCouriers.Add(new TucCourier { UccrId = 77, Code = "DRV1", Active = true });
            s.TucJobs.Add(new TucJob { UcjbId = 10, UcjbNumber = "N1", UcjbClientId = ClientId, UcjbNotes = "existing" });
        });

        var resp = await svc.BulkCompleteJobs(1, Req("ondemand", Item(10, courier: "DRV1")));

        Assert.True(resp.Success);
        var job = db.TucJobs.Single();
        Assert.Equal(77, job.UcjbCourierId);
        Assert.Equal("Ann Lee (a@b.c)", job.UcjbPodname);
        Assert.StartsWith("existing\n[BulkImport] Job completed from client upload by Ann Lee (a@b.c)", job.UcjbNotes);
        Assert.Equal(6, job.UcjbStatus);
    }

    [Fact]
    public async Task OnDemand_unknown_contact_falls_back_to_the_contact_id_in_the_podname()
    {
        var (svc, db) = NewSvc(s => s.TucJobs.Add(new TucJob { UcjbId = 10, UcjbNumber = "N1", UcjbClientId = ClientId }));

        await svc.BulkCompleteJobs(42, Req("ondemand", Item(10)));

        Assert.Equal("ContactID: 42", db.TucJobs.Single().UcjbPodname);
    }

    [Fact]
    public async Task OnDemand_children_are_completed_but_done_or_void_children_are_left_alone()
    {
        var (svc, db) = NewSvc(s => s.TucJobs.AddRange(
            new TucJob { UcjbId = 10, UcjbNumber = "P", UcjbClientId = ClientId },
            new TucJob { UcjbId = 11, UcjbNumber = "C-open", UcjbClientId = ClientId, ParentId = 10 },
            new TucJob { UcjbId = 12, UcjbNumber = "C-done", UcjbClientId = ClientId, ParentId = 10, UcjbJobDone = true, UcjbStatus = 3 },
            new TucJob { UcjbId = 13, UcjbNumber = "C-void", UcjbClientId = ClientId, ParentId = 10, UcjbVoid = true, UcjbStatus = 4 },
            new TucJob { UcjbId = 14, UcjbNumber = "C-other-client", UcjbClientId = 999, ParentId = 10 }));

        var resp = await svc.BulkCompleteJobs(1, Req("ondemand", Item(10)));

        Assert.True(resp.Success);
        Assert.Contains(resp.Messages, m => m.Message == "Successfully completed 2 job(s).");
        var jobs = db.TucJobs.ToDictionary(j => j.UcjbId);
        Assert.True(jobs[11].UcjbJobDone);
        Assert.Equal(6, jobs[11].UcjbStatus);
        Assert.Equal(3, jobs[12].UcjbStatus);
        Assert.Equal(4, jobs[13].UcjbStatus);
        Assert.False(jobs[13].UcjbJobDone);
        Assert.False(jobs[14].UcjbJobDone);
    }

    // UC #1257: a schedule parent with Qty > 1 has ParentId = its own id.
    [Fact]
    public async Task OnDemand_parent_that_points_at_itself_is_completed_once_with_its_courier()
    {
        var (svc, db) = NewSvc(s =>
        {
            s.TucCouriers.Add(new TucCourier { UccrId = 77, Code = "DRV1", Active = true });
            s.TucJobs.AddRange(
                new TucJob { UcjbId = 10, UcjbNumber = "P", UcjbClientId = ClientId, ParentId = 10 },
                new TucJob { UcjbId = 11, UcjbNumber = "P-1", UcjbClientId = ClientId, ParentId = 10 });
        });

        var resp = await svc.BulkCompleteJobs(1, Req("ondemand", Item(10, courier: "DRV1")));

        Assert.Equal("Successfully completed 2 job(s).", resp.Messages.Single().Message);
        var jobs = db.TucJobs.ToDictionary(j => j.UcjbId);
        Assert.Equal(77, jobs[10].UcjbCourierId);
        Assert.True(jobs[10].UcjbJobDone);
        Assert.True(jobs[11].UcjbJobDone);
    }

    [Fact]
    public async Task OnDemand_mixed_outcomes_report_each_failure_and_stay_successful_when_some_completed()
    {
        var (svc, _) = NewSvc(s => s.TucJobs.AddRange(
            new TucJob { UcjbId = 10, UcjbNumber = "OK", UcjbClientId = ClientId },
            new TucJob { UcjbId = 11, UcjbNumber = "VOID", UcjbClientId = ClientId, UcjbVoid = true },
            new TucJob { UcjbId = 12, UcjbNumber = "DONE", UcjbClientId = ClientId, UcjbJobDone = true }));

        var resp = await svc.BulkCompleteJobs(1, Req("OnDemand", Item(10), Item(11), Item(12), Item(13)));

        Assert.True(resp.Success);
        var msg = resp.Messages.Single().Message;
        Assert.Contains("Completed 1 job(s) successfully. Failed to complete 3 job(s)", msg);
        Assert.Contains("VOID: Cannot complete void job", msg);
        Assert.Contains("DONE: Already completed", msg);
        Assert.Contains("JobID 13: Not found", msg);
    }
}
