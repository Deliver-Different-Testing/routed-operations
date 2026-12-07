using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging.Abstractions;
using RoutedOperations.Core.Application.Services.Schedule;
using RoutedOperations.Core.Application.Utilities;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.Schedule;

/// <summary>ScheduleService.CreateBundleAsync: validation ladder (name,
/// duplicate, member existence/retired) and what gets persisted.</summary>
public class ScheduleCreateBundleTests
{
    private static ScheduleService NewSvc(out DynamicDespatchDbContext seed)
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        seed = CockpitTestHarness.Context(opts);
        var accessor = new HttpContextAccessor();
        var cache = new TenantScopedCache(new MemoryCache(new MemoryCacheOptions()), accessor);
        return new ScheduleService(CockpitTestHarness.Factory(opts), NullLogger<ScheduleService>.Instance,
            cache, Substitute.For<IScheduleConverter>(), accessor);
    }

    private static void Header(DynamicDespatchDbContext seed, int id, bool retired = false)
        => seed.BulkRunScheduleHeaders.Add(new BulkRunScheduleHeader
        {
            ScheduleId = id, Name = "S" + id, IsActive = true, CreatedUtc = DateTime.UtcNow, CreatedBy = "seed",
            RetiredUtc = retired ? DateTime.UtcNow : null
        });

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    public async Task Blank_name_is_rejected(string? name)
    {
        var svc = NewSvc(out var seed);
        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() => svc.CreateBundleAsync(name!, "d", [1]));
        Assert.Contains("name is required", ex.Message);
        Assert.Empty(await seed.BulkRunScheduleBundles.ToListAsync(TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task Duplicate_name_is_rejected_after_trimming()
    {
        var svc = NewSvc(out var seed);
        seed.BulkRunScheduleBundles.Add(new BulkRunScheduleBundle
        {
            Name = "Medical", Description = "", IsActive = true, CreatedUtc = DateTime.UtcNow, CreatedBy = "seed"
        });
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() => svc.CreateBundleAsync("  Medical ", "", []));
        Assert.Contains("'Medical' already exists", ex.Message);
        Assert.Single(await seed.BulkRunScheduleBundles.ToListAsync(TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task Unknown_member_is_rejected_and_nothing_is_created()
    {
        var svc = NewSvc(out var seed);
        Header(seed, 1);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() => svc.CreateBundleAsync("B", "", [1, 99]));
        Assert.Contains("not found or retired: 99", ex.Message);
        Assert.Empty(await seed.BulkRunScheduleBundles.ToListAsync(TestContext.Current.CancellationToken));
        Assert.Empty(await seed.BulkRunScheduleBundleMembers.ToListAsync(TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task Retired_member_is_rejected()
    {
        var svc = NewSvc(out var seed);
        Header(seed, 1);
        Header(seed, 2, retired: true);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() => svc.CreateBundleAsync("B", "", [1, 2]));
        Assert.Contains("not found or retired: 2", ex.Message);
        Assert.Empty(await seed.BulkRunScheduleBundles.ToListAsync(TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task Creates_active_bundle_with_distinct_positive_members_and_trimmed_text()
    {
        var svc = NewSvc(out var seed);
        Header(seed, 1);
        Header(seed, 2);
        await seed.SaveChangesAsync(TestContext.Current.CancellationToken);

        // 0 and -3 are dropped, 2 is de-duplicated.
        var id = await svc.CreateBundleAsync("  Medical  ", "  desc  ", [1, 2, 2, 0, -3]);

        var bundle = await seed.BulkRunScheduleBundles.AsNoTracking().SingleAsync(b => b.BundleId == id, TestContext.Current.CancellationToken);
        Assert.Equal("Medical", bundle.Name);
        Assert.Equal("desc", bundle.Description);
        Assert.True(bundle.IsActive);
        Assert.Equal("RoutedOps:bundle-create", bundle.CreatedBy);
        var members = await seed.BulkRunScheduleBundleMembers.AsNoTracking().Where(m => m.BundleId == id).ToListAsync(TestContext.Current.CancellationToken);
        Assert.Equal([1, 2], members.Select(m => m.ScheduleId).OrderBy(x => x));
    }

    [Fact]
    public async Task Null_description_and_null_members_create_an_empty_bundle()
    {
        var svc = NewSvc(out var seed);

        var id = await svc.CreateBundleAsync("Empty", null!, null!);

        var bundle = await seed.BulkRunScheduleBundles.AsNoTracking().SingleAsync(b => b.BundleId == id, TestContext.Current.CancellationToken);
        Assert.Equal(string.Empty, bundle.Description);
        Assert.Empty(await seed.BulkRunScheduleBundleMembers.ToListAsync(TestContext.Current.CancellationToken));
    }
}
