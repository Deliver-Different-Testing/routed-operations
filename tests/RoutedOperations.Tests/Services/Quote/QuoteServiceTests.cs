using RoutedOperations.Core.Application.Dtos.Quote;
using RoutedOperations.Core.Application.Services.Quote;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.Quote;

public class QuoteServiceTests
{
    private static QuoteService NewSvc(out Core.Domain.DynamicDespatchDbContext seed, out Microsoft.EntityFrameworkCore.DbContextOptions<Core.Domain.DespatchContext> opts)
    {
        opts = CockpitTestHarness.NewInMemoryOptions();
        seed = CockpitTestHarness.Context(opts);
        return new QuoteService(CockpitTestHarness.Factory(opts));
    }

    private static QuoteService NewSvc(out Core.Domain.DynamicDespatchDbContext seed) =>
        NewSvc(out seed, out _);

    [Fact]
    public async Task GetSetsAsync_EmptyReturnsEmpty()
    {
        var svc = NewSvc(out _);

        var sets = await svc.GetSetsAsync();

        Assert.Empty(sets);
    }

    [Fact]
    public async Task GetSetsAsync_GroupsByCodeAndSortsByLastUploadedDesc()
    {
        var svc = NewSvc(out var seed);
        var earlier = new DateTime(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        var later = new DateTime(2026, 6, 1, 0, 0, 0, DateTimeKind.Utc);
        seed.TblQuoteJobs.AddRange(
            new TblQuoteJob { QuoteJobId = 1, QuoteSetCode = "A", CreatedUtc = earlier },
            new TblQuoteJob { QuoteJobId = 2, QuoteSetCode = "A", CreatedUtc = later },
            new TblQuoteJob { QuoteJobId = 3, QuoteSetCode = "B", CreatedUtc = earlier });
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var sets = await svc.GetSetsAsync();

        Assert.Equal(2, sets.Count);
        Assert.Equal("A", sets[0].QuoteSetCode);
        Assert.Equal(2, sets[0].JobCount);
        Assert.Equal(later, sets[0].LastUploadedUtc);
        Assert.Equal("B", sets[1].QuoteSetCode);
    }

    [Fact]
    public async Task UploadAsync_InsertsAllRowsAndReturnsCount()
    {
        var svc = NewSvc(out _, out var opts);
        var req = new QuoteUploadRequest("SetX", [
            new QuoteJobUploadRow("cust1", "from1", "to1", "0800", "2000", "Darwin", "Sydney", "NT", "NSW", "Acme", "Bob", 3, "PO-1", 5m, new TimeOnly(9, 0), new TimeOnly(11, 0), true),
            new QuoteJobUploadRow("cust2", "from2", "to2", "1001", "2001", null, null, null, null, null, null, null, null, 6m, null, null, false)
        ]);

        var result = await svc.UploadAsync(req);

        Assert.Equal("SetX", result.QuoteSetCode);
        Assert.Equal(2, result.RowsUploaded);
        await using var verify = CockpitTestHarness.Context(opts);
        Assert.Equal(2, verify.TblQuoteJobs.Count());
        var first = verify.TblQuoteJobs.Single(j => j.Customer == "cust1");
        Assert.Equal("0800", first.FromPostCode);
        Assert.Equal("Sydney", first.ToSuburb);
        Assert.Equal(3, first.Items);
        Assert.Equal("PO-1", first.Reference);
    }

    [Fact]
    public async Task DeleteSetAsync_DeletesMatchingRowsReturnsCount()
    {
        var svc = NewSvc(out var seed, out var opts);
        seed.TblQuoteJobs.AddRange(
            new TblQuoteJob { QuoteJobId = 1, QuoteSetCode = "A" },
            new TblQuoteJob { QuoteJobId = 2, QuoteSetCode = "A" },
            new TblQuoteJob { QuoteJobId = 3, QuoteSetCode = "B" });
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var deleted = await svc.DeleteSetAsync("A");

        Assert.Equal(2, deleted);
        await using var verify = CockpitTestHarness.Context(opts);
        Assert.Equal(1, verify.TblQuoteJobs.Count());
    }

    [Fact]
    public async Task DeleteSetAsync_NoMatchReturnsZero()
    {
        var svc = NewSvc(out _);

        var deleted = await svc.DeleteSetAsync("missing");

        Assert.Equal(0, deleted);
    }


    [Fact]
    public async Task SimulateAsync_NoJobsReturnsZeroDrivers()
    {
        var svc = NewSvc(out _);

        var r = await svc.SimulateAsync(new QuoteSimulateRequest("Empty", 20, 80));

        Assert.Equal(0, r.JobCount);
        Assert.Equal(0, r.DriversRequired);
    }

    [Fact]
    public async Task SimulateAsync_DriversUsesCeilingOfJobsOverMaxStops()
    {
        var svc = NewSvc(out var seed);
        for (var i = 1; i <= 25; i++)
            seed.TblQuoteJobs.Add(new TblQuoteJob { QuoteJobId = i, QuoteSetCode = "S" });
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var r = await svc.SimulateAsync(new QuoteSimulateRequest("S", 10, 80));

        Assert.Equal(25, r.JobCount);
        Assert.Equal(3, r.DriversRequired);
    }

    [Fact]
    public async Task SimulateAsync_ZeroMaxStopsClampedTo1()
    {
        var svc = NewSvc(out var seed);
        for (var i = 1; i <= 4; i++)
            seed.TblQuoteJobs.Add(new TblQuoteJob { QuoteJobId = i, QuoteSetCode = "S" });
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var r = await svc.SimulateAsync(new QuoteSimulateRequest("S", 0, 80));

        Assert.Equal(4, r.DriversRequired);
    }
}
