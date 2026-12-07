using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.Pricing;
using RoutedOperations.Core.Application.Services.Pricing;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.Pricing;

/// <summary>
/// Review round 2, finding N1 (UC #1152). Every client override on Urgent today
/// is a depot-wide row (PostcodeGroupId NULL, DepotId = the group's depot), and
/// the grid shows it as the client's own price in every group on that depot.
/// K3 matches a save by group only, so clearing that price from one group's
/// grid found no row, wrote nothing and still answered "cleared": the grid
/// redrew the price on reload and the rating function kept charging it.
/// Clearing it for real would change the price on every other group of the
/// depot, which K3 forbids, so the save must refuse and say why.
/// </summary>
public class PricingClearDepotWideOverrideTests
{
    private static async Task<(PricingService Svc, DbContextOptions<DespatchContext> Opts)> SeedAsync(
        params BulkZoneRate[] rates)
    {
        var opts = new DbContextOptionsBuilder<DespatchContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString(), b => b.EnableNullChecks(false)).Options;
        await using (var db = new DynamicDespatchDbContext(opts))
        {
            db.TblBulkRegions.Add(new TblBulkRegion { BulkRegionId = 8, Name = "Auckland", Active = true });
            db.BulkZonePostcodeGroups.AddRange(
                new BulkZonePostcodeGroup { Id = 62, Name = "Auckland AH Zones", DepotId = 8 },
                new BulkZonePostcodeGroup { Id = 27, Name = "Auckland Zones", DepotId = 8 });
            db.BulkZonePostcodes.Add(new BulkZonePostcode { Id = 1, PostcodeGroupId = 62, Zone = 1, PostCode = 1010, Name = "CBD", DepotId = 8 });
            db.TucJobTypes.Add(new TucJobType { UcjtId = 112, UcjtName = "Overnight" });
            db.TucClients.Add(new TucClient { UcclId = 9196, UcclCode = "CRECA", UcclName = "Credit Card" });
            db.BulkZoneRates.AddRange(rates);
            await db.SaveChangesAsync(TestContext.Current.CancellationToken);
        }
        var factory = Substitute.For<IDbContextFactory<DynamicDespatchDbContext>>();
        factory.CreateDbContextAsync(Arg.Any<CancellationToken>()).Returns(_ => Task.FromResult(new DynamicDespatchDbContext(opts)));
        factory.CreateDbContext().Returns(_ => new DynamicDespatchDbContext(opts));
        return (new PricingService(factory), opts);
    }

    private static ZoneRateUpsertRequest Clear(int group) =>
        new() { PostcodeGroupId = group, Zone = 1, SpeedId = 112, ClientId = 9196, Amount = null };

    [Fact]
    public async Task Clearing_a_depot_wide_client_price_from_one_group_is_refused_with_a_reason_and_changes_nothing()
    {
        var (svc, opts) = await SeedAsync(
            new BulkZoneRate { Id = 1, DepotId = 8, Zone = 1, SpeedId = 112, Amount = 12.50m, Active = true },
            new BulkZoneRate { Id = 2, DepotId = 8, Zone = 1, SpeedId = 112, ClientId = 9196, Amount = 9.95m, Active = true });

        var before = await svc.GetZoneRatesAsync(62, clientId: 9196);
        Assert.Equal(1, before.OverriddenCellCount); // the grid presents row 2 as this client's price

        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() => svc.UpsertZoneRateAsync(Clear(62)));
        // The message must say the price is shared by the depot's groups and
        // how to change it here, or the operator cannot act on it.
        Assert.Contains("every zone group on the Auckland depot", ex.Message);
        Assert.Contains("type the price this group should charge", ex.Message);

        await using var db = new DynamicDespatchDbContext(opts);
        var row = await db.BulkZoneRates.SingleAsync(r => r.Id == 2, TestContext.Current.CancellationToken);
        Assert.True(row.Active); // group 27 still gets 9.95
        Assert.Equal(2, await db.BulkZoneRates.CountAsync(TestContext.Current.CancellationToken)); // nothing added
    }

    [Fact]
    public async Task A_retired_group_row_does_not_hide_the_depot_wide_price_from_the_refusal()
    {
        // The save's own-row lookup also finds retired rows; one of those must
        // not turn the clear back into a silent no-op.
        var (svc, opts) = await SeedAsync(
            new BulkZoneRate { Id = 2, DepotId = 8, Zone = 1, SpeedId = 112, ClientId = 9196, Amount = 9.95m, Active = true },
            new BulkZoneRate { Id = 4, DepotId = 8, PostcodeGroupId = 62, Zone = 1, SpeedId = 112, ClientId = 9196, Amount = 8m, Active = false });

        await Assert.ThrowsAsync<InvalidOperationException>(() => svc.UpsertZoneRateAsync(Clear(62)));

        await using var db = new DynamicDespatchDbContext(opts);
        Assert.True((await db.BulkZoneRates.SingleAsync(r => r.Id == 2, TestContext.Current.CancellationToken)).Active);
    }

    [Fact]
    public async Task Clearing_a_client_price_owned_by_the_group_still_retires_it()
    {
        // Control: the refusal is only for the shared row. A row stamped with
        // this group is this group's own and clears as before.
        var (svc, opts) = await SeedAsync(
            new BulkZoneRate { Id = 1, DepotId = 8, Zone = 1, SpeedId = 112, Amount = 12.50m, Active = true },
            new BulkZoneRate { Id = 3, DepotId = 8, PostcodeGroupId = 62, Zone = 1, SpeedId = 112, ClientId = 9196, Amount = 9.95m, Active = true });

        var cell = await svc.UpsertZoneRateAsync(Clear(62));

        Assert.True(cell.Inherited);
        Assert.Equal(12.50m, cell.Amount);
        await using var db = new DynamicDespatchDbContext(opts);
        Assert.False((await db.BulkZoneRates.SingleAsync(r => r.Id == 3, TestContext.Current.CancellationToken)).Active);
    }

    [Fact]
    public async Task Clearing_a_cell_with_no_client_price_at_all_is_not_refused()
    {
        // Nothing to clear is not an error: the depot-wide row that blocks the
        // clear is the CLIENT's, not the default the cell falls back to.
        var (svc, _) = await SeedAsync(
            new BulkZoneRate { Id = 1, DepotId = 8, Zone = 1, SpeedId = 112, Amount = 12.50m, Active = true });

        var cell = await svc.UpsertZoneRateAsync(Clear(62));

        Assert.True(cell.Inherited);
        Assert.Equal(12.50m, cell.Amount);
    }

    [Fact]
    public async Task Clearing_a_depot_wide_default_price_from_one_group_is_refused_with_a_reason()
    {
        // Review round 3, P1: the default view (no client) had the same silent
        // no-op. The depot-wide default shows as an ordinary price in the
        // group's grid; clearing it wrote nothing and answered "cleared".
        var (svc, opts) = await SeedAsync(
            new BulkZoneRate { Id = 1, DepotId = 8, Zone = 1, SpeedId = 112, Amount = 12.50m, Active = true });

        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() => svc.UpsertZoneRateAsync(
            new ZoneRateUpsertRequest { PostcodeGroupId = 62, Zone = 1, SpeedId = 112, ClientId = null, Amount = null }));
        Assert.Contains("every zone group on the Auckland depot", ex.Message);
        Assert.Contains("type the price this group should charge", ex.Message);

        await using var db = new DynamicDespatchDbContext(opts);
        Assert.True((await db.BulkZoneRates.SingleAsync(r => r.Id == 1, TestContext.Current.CancellationToken)).Active);
        Assert.Equal(1, await db.BulkZoneRates.CountAsync(TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task Clearing_a_default_price_owned_by_the_group_still_retires_it()
    {
        // Control for P1: a group's own default row clears as before (retired,
        // existing return shape kept) and the depot-wide default is untouched.
        var (svc, opts) = await SeedAsync(
            new BulkZoneRate { Id = 1, DepotId = 8, Zone = 1, SpeedId = 112, Amount = 12.50m, Active = true },
            new BulkZoneRate { Id = 5, DepotId = 8, PostcodeGroupId = 62, Zone = 1, SpeedId = 112, Amount = 14m, Active = true });

        await svc.UpsertZoneRateAsync(
            new ZoneRateUpsertRequest { PostcodeGroupId = 62, Zone = 1, SpeedId = 112, ClientId = null, Amount = null });

        await using var db = new DynamicDespatchDbContext(opts);
        Assert.False((await db.BulkZoneRates.SingleAsync(r => r.Id == 5, TestContext.Current.CancellationToken)).Active);
        Assert.True((await db.BulkZoneRates.SingleAsync(r => r.Id == 1, TestContext.Current.CancellationToken)).Active);
    }
}
