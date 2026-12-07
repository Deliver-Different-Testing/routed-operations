using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Services.Branches;
using RoutedOperations.Core.Application.Services.Run;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.Run;

/// <summary>
/// GetBulkRunsAsync region filtering runs a T-SQL query (COLLATE, dbo.
/// schemas) that InMemory/SQLite cannot execute. The QueryRegionJobIdsAsync
/// seam answers it with canned ids and records the SQL + parameters, so the
/// service-owned logic is covered: how the id list and date window are bound,
/// how the returned ids narrow jobs and runs, and the remaining legacy
/// job filters (done, linehaul siblings, LH rows on non-inserting schedules,
/// run order) plus the onlyRunIds mode used by GetRunsByIdAsync.
/// </summary>
public class RunServiceGetBulkRunsFilterTests
{
    private static readonly DateTime Day = new(2026, 8, 13);

    private sealed class TestableRunService(
        IDbContextFactory<DynamicDespatchDbContext> factory, IBranchScopeGuard guard, IReadOnlyList<int> regionJobIds)
        : RunService(factory, guard)
    {
        public List<(string Sql, SqlParameter[] Params)> RegionQueries { get; } = [];

        protected override Task<List<int>> QueryRegionJobIdsAsync(string sql, SqlParameter[] parameters)
        {
            RegionQueries.Add((sql, parameters));
            return Task.FromResult(regionJobIds.ToList());
        }
    }

    private static (TestableRunService Svc, DynamicDespatchDbContext Seed) New(params int[] regionJobIds)
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        var seed = CockpitTestHarness.Context(opts);
        var svc = new TestableRunService(CockpitTestHarness.Factory(opts),
            Branches.BranchTestDoubles.Unrestricted(), regionJobIds);
        return (svc, seed);
    }

    private static TblBulkJob Job(int id, int? run, int? order = null, int clientId = 1, string? number = null)
        => new()
        {
            BulkJobId = id, JobNumber = number ?? "J" + id, ClientId = clientId, ClientCode = "C",
            BookDate = Day, BookTime = Day, JobStatus = 0, Speed = 1,
            FromAddress = "F", ToAddress = "T", BulkRunId = run, RunOrder = order
        };

    [Fact]
    public async Task RegionFilter_BindsTheIdListAndTheDateWindow_AndKeepsOnlyTheReturnedJobs()
    {
        var (svc, seed) = New(regionJobIds: [1]);
        seed.TblBulkRuns.Add(new TblBulkRun { Id = 5, Name = "R5", Status = 1 });
        seed.TblBulkJobs.AddRange(Job(1, 5), Job(2, 5));
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var runs = await svc.GetBulkRunsAsync(Day, null, "3, 4,x", null, null);

        var query = Assert.Single(svc.RegionQueries);
        Assert.Contains("IN (3,4)", query.Sql);
        Assert.DoesNotContain("x", query.Sql.Split("IN (")[1].Split(')')[0]);
        Assert.Contains("@dateStart", query.Sql);
        Assert.Equal(Day, query.Params.Single(p => p.ParameterName == "@dateStart").Value);
        Assert.Equal(Day.AddDays(1), query.Params.Single(p => p.ParameterName == "@dateEnd").Value);
        Assert.Equal([1], Assert.Single(runs).Jobs.Select(j => j.BulkJobId).ToArray());
    }

    [Fact]
    public async Task RegionFilter_WithoutADate_SendsNoDateParameters()
    {
        var (svc, seed) = New(regionJobIds: [1]);
        seed.TblBulkRuns.Add(new TblBulkRun { Id = 5, Name = "R5", Status = 1 });
        seed.TblBulkJobs.Add(Job(1, 5));
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        await svc.GetBulkRunsAsync(null, null, "9", null, null);

        var query = Assert.Single(svc.RegionQueries);
        Assert.Empty(query.Params);
        Assert.DoesNotContain("@dateStart", query.Sql);
    }

    [Fact]
    public async Task NoRegionFilter_NeverRunsTheRegionQuery()
    {
        var (svc, seed) = New();
        seed.TblBulkRuns.Add(new TblBulkRun { Id = 5, Name = "R5", Status = 1 });
        seed.TblBulkJobs.Add(Job(1, 5));
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        await svc.GetBulkRunsAsync(Day, null, "  ", null, null);

        Assert.Empty(svc.RegionQueries);
    }

    [Fact]
    public async Task RegionFilter_HidesDraftRunsAndRunsWhoseJobsAreOutsideTheRegion()
    {
        // A region filter is a job-level filter: another region's empty draft run
        // must not surface (reported 2026-09-22), and a run with no matching job goes.
        var (svc, seed) = New(regionJobIds: [1]);
        seed.TblBulkRuns.AddRange(
            new TblBulkRun { Id = 5, Name = "In region", Status = 1 },
            new TblBulkRun { Id = 6, Name = "Other region", Status = 1 },
            new TblBulkRun { Id = 7, Name = "Empty draft", Status = 0, DespatchDateTime = Day });
        seed.TblBulkJobs.AddRange(Job(1, 5), Job(2, 6));
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var runs = await svc.GetBulkRunsAsync(Day, null, "3", null, null);

        Assert.Equal([5], runs.Select(r => r.Id).ToArray());
    }

    [Fact]
    public async Task RegionFilter_CombinesWithTheClientFilter()
    {
        var (svc, seed) = New(regionJobIds: [1, 2]);
        seed.TblBulkRuns.Add(new TblBulkRun { Id = 5, Name = "R5", Status = 1 });
        seed.TblBulkJobs.AddRange(Job(1, 5, clientId: 7), Job(2, 5, clientId: 8));
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var runs = await svc.GetBulkRunsAsync(Day, "7", "3", null, null);

        Assert.Equal([1], Assert.Single(runs).Jobs.Select(j => j.BulkJobId).ToArray());
    }

    [Fact]
    public async Task Jobs_AreOrderedWithUnorderedRowsFirst()
    {
        var (svc, seed) = New();
        seed.TblBulkRuns.Add(new TblBulkRun { Id = 5, Name = "R5", Status = 1 });
        seed.TblBulkJobs.AddRange(Job(1, 5, order: 2), Job(2, 5, order: null), Job(3, 5, order: 1));
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var runs = await svc.GetBulkRunsAsync(Day, null, null, null, null);

        Assert.Equal([2, 3, 1], Assert.Single(runs).Jobs.Select(j => j.BulkJobId).ToArray());
    }

    [Fact]
    public async Task LegacyExclusions_DoneJobsLinehaulSiblingsAndNonInsertingLinehaulRowsAreDropped()
    {
        var (svc, seed) = New();
        seed.TblBulkRuns.Add(new TblBulkRun { Id = 5, Name = "R5", Status = 1 });
        var done = Job(2, 5); done.Done = true;
        var sibling = Job(3, 5); sibling.JobRelationshipTypeId = 19;
        var lhHidden = Job(4, 5, number: "E1LH"); lhHidden.ScheduleId = 40;
        var lhShown = Job(5, 5, number: "E2LH"); lhShown.ScheduleId = 41;
        var unassigned = Job(6, null);
        seed.TblBulkJobs.AddRange(Job(1, 5), done, sibling, lhHidden, lhShown, unassigned);
        seed.TblBulkScheduleLinehauls.AddRange(
            new TblBulkScheduleLinehaul { Id = 1, BulkRunScheduleId = 40, InsertToBulk = false },
            new TblBulkScheduleLinehaul { Id = 2, BulkRunScheduleId = 41, InsertToBulk = true });
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var runs = await svc.GetBulkRunsAsync(Day, null, null, null, null);

        Assert.Equal([1, 5], Assert.Single(runs).Jobs.Select(j => j.BulkJobId).Order().ToArray());
    }

    [Fact]
    public async Task OnlyRunIds_ReturnsExactlyThoseRunsIncludingEmptyDispatchedOnesAndIgnoresOthers()
    {
        var (svc, seed) = New();
        seed.TblBulkRuns.AddRange(
            new TblBulkRun { Id = 5, Name = "Touched, jobs", Status = 1 },
            new TblBulkRun { Id = 6, Name = "Touched, empty dispatched", Status = 1 },
            new TblBulkRun { Id = 7, Name = "Not touched", Status = 1 });
        seed.TblBulkJobs.AddRange(Job(1, 5), Job(2, 7));
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var runs = await svc.GetRunsByIdAsync([5, 6]);

        Assert.Equal([5, 6], runs.Select(r => r.Id).ToArray());
        Assert.Equal([1], runs[0].Jobs.Select(j => j.BulkJobId).ToArray());
        Assert.Empty(runs[1].Jobs);
    }

    [Fact]
    public async Task GetRunsById_EmptyIdList_ReturnsEmptyWithoutQuerying()
    {
        var (svc, seed) = New();
        seed.TblBulkRuns.Add(new TblBulkRun { Id = 5, Name = "R5", Status = 1 });
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        Assert.Empty(await svc.GetRunsByIdAsync([]));
    }

    [Fact]
    public async Task ParentJobs_AreHiddenFromTheRunButTheirChildrenStay()
    {
        var (svc, seed) = New();
        seed.TblBulkRuns.Add(new TblBulkRun { Id = 5, Name = "R5", Status = 1 });
        var child = Job(2, 5); child.ParentId = 1;
        seed.TblBulkJobs.AddRange(Job(1, 5), child);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var runs = await svc.GetBulkRunsAsync(Day, null, null, null, null);

        Assert.Equal([2], Assert.Single(runs).Jobs.Select(j => j.BulkJobId).ToArray());
    }

    [Fact]
    public async Task SpeedAndOurRefFilters_NarrowJobsAndSuppressDraftRuns()
    {
        var (svc, seed) = New();
        seed.TblBulkRuns.AddRange(
            new TblBulkRun { Id = 5, Name = "R5", Status = 1 },
            new TblBulkRun { Id = 6, Name = "Draft", Status = 0, DespatchDateTime = Day });
        var a = Job(1, 5); a.OurRef = "REF-A"; a.Speed = 2;
        var b = Job(2, 5); b.OurRef = "REF-B"; b.Speed = 3;
        seed.TblBulkJobs.AddRange(a, b);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var byRef = await svc.GetBulkRunsAsync(Day, null, null, "REF-B", null);
        var bySpeed = await svc.GetBulkRunsAsync(Day, null, null, null, "2");

        Assert.Equal([2], Assert.Single(byRef).Jobs.Select(j => j.BulkJobId).ToArray());
        Assert.Equal([1], Assert.Single(bySpeed).Jobs.Select(j => j.BulkJobId).ToArray());
    }
}
