using RoutedOperations.Core.Application.Services.ChainPicture;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services;

public class ChainPicturePreferenceServiceTests
{
    private static async Task<Microsoft.EntityFrameworkCore.DbContextOptions<DynamicDespatchDbContext>> SeedAsync()
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        await using var ctx = new DynamicDespatchDbContext(opts);
        ctx.TucClientContacts.Add(new TucClientContact { UcctId = 1, StaffId = 70 });
        ctx.TucClientContacts.Add(new TucClientContact { UcctId = 2, StaffId = null });
        await ctx.SaveChangesAsync(TestContext.Current.CancellationToken);
        return opts;
    }

    [Fact]
    public async Task Get_IsOffUntilSaved()
    {
        var svc = new ChainPicturePreferenceService(CockpitTestHarness.Factory(await SeedAsync()));
        Assert.False(await svc.GetAsync(1));
    }

    [Fact]
    public async Task Set_SavesOneRowPerStaffAndUpdatesInPlace()
    {
        var opts = await SeedAsync();
        Assert.True(await new ChainPicturePreferenceService(CockpitTestHarness.Factory(opts)).SetAsync(1, true));
        Assert.True(await new ChainPicturePreferenceService(CockpitTestHarness.Factory(opts)).GetAsync(1));
        Assert.True(await new ChainPicturePreferenceService(CockpitTestHarness.Factory(opts)).SetAsync(1, false));

        Assert.False(await new ChainPicturePreferenceService(CockpitTestHarness.Factory(opts)).GetAsync(1));
        await using var check = new DynamicDespatchDbContext(opts);
        var row = Assert.Single(check.StaffPreferences);
        Assert.Equal((70, ChainPicturePreferenceService.Key), (row.StaffId, row.PreferenceKey));
    }

    [Fact]
    public async Task ContactWithoutStaffRecord_ReadsOffAndRefusesSave()
    {
        var opts = await SeedAsync();
        var svc = new ChainPicturePreferenceService(CockpitTestHarness.Factory(opts));

        Assert.False(await svc.SetAsync(2, true));
        Assert.False(await svc.GetAsync(2));
        Assert.False(await svc.SetAsync(999, true));
        await using var check = new DynamicDespatchDbContext(opts);
        Assert.Empty(check.StaffPreferences);
    }
}
