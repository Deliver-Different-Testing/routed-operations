using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.Pricing;
using RoutedOperations.Core.Application.Services.Pricing;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.Pricing;

/// <summary>
/// The Pricing tab (spec 3.3, milestone M8).
///
/// Two inheritance rules sit on one screen:
///
///   * Zone rates inherit per cell. A client cell falls back to the default
///     when the client has no row of its own.
///   * Dimension bands are listed per client (a client with bands of its own
///     is shown only those) but priced per item: a matching client band is
///     used, else the default bands apply (UC #1080 corrected the old "no
///     merge" wording).
///
/// The third thing pinned here is how a rate is found at all. Phase 1A added
/// BulkZoneRate.PostcodeGroupId but the backfill left it NULL on all 5,323
/// rows on Urgent, so rows are still reached through the group's depot. A
/// group-keyed read alone returns an empty grid on every group today.
/// </summary>
public class PricingServiceTests
{
    private static DbContextOptions<DespatchContext> NewOptions() =>
        new DbContextOptionsBuilder<DespatchContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString(), b => b.EnableNullChecks(false))
            .Options;

    private static PricingService Svc(DbContextOptions<DespatchContext> opts)
    {
        var factory = Substitute.For<IDbContextFactory<DynamicDespatchDbContext>>();
        factory.CreateDbContext().Returns(_ => new DynamicDespatchDbContext(opts));
        factory.CreateDbContextAsync(Arg.Any<CancellationToken>())
            .Returns(_ => Task.FromResult(new DynamicDespatchDbContext(opts)));
        return new PricingService(factory);
    }

    /// <summary>Group 62 on depot 8, zones 1 and 2, speeds 112 and 120,
    /// client 9196. Rate rows carry DepotId only, as production does.</summary>
    private static DbContextOptions<DespatchContext> Seed()
    {
        var opts = NewOptions();
        using var db = new DynamicDespatchDbContext(opts);
        db.TblBulkRegions.Add(new TblBulkRegion { BulkRegionId = 8, Name = "Auckland", Active = true });
        db.BulkZonePostcodeGroups.Add(
            new BulkZonePostcodeGroup { Id = 62, Name = "Auckland AH Zones", DepotId = 8 });
        db.BulkZonePostcodes.AddRange(
            new BulkZonePostcode { Id = 1, PostcodeGroupId = 62, Zone = 1, PostCode = 1010, Name = "CBD", DepotId = 8 },
            new BulkZonePostcode { Id = 2, PostcodeGroupId = 62, Zone = 2, PostCode = 2112, Name = "Takanini", DepotId = 8 });
        db.TucJobTypes.AddRange(
            new TucJobType { UcjtId = 112, UcjtName = "Overnight" },
            new TucJobType { UcjtId = 120, UcjtName = "Same day" });
        db.TucClients.Add(new TucClient { UcclId = 9196, UcclCode = "CRECA", UcclName = "Credit Card" });
        db.BulkZoneRates.AddRange(
            new BulkZoneRate { Id = 1, DepotId = 8, Zone = 1, SpeedId = 112, Amount = 12.50m, CourierPercentage = 60m, Active = true },
            new BulkZoneRate { Id = 2, DepotId = 8, Zone = 2, SpeedId = 112, Amount = 14.00m, CourierPercentage = 60m, Active = true },
            new BulkZoneRate { Id = 3, DepotId = 8, Zone = 1, SpeedId = 120, Amount = 25.00m, CourierPercentage = 55m, Active = true });
        db.SaveChanges();
        return opts;
    }

    // ─── RESOLUTION ────────────────────────────────────────────────────────

    [Fact]
    public async Task Rates_are_found_through_the_groups_depot_while_the_group_column_is_empty()
    {
        // Every seeded row has DepotId and no PostcodeGroupId, as production
        // does. Matching on the group alone would show an empty grid.
        var opts = Seed();
        var grid = await Svc(opts).GetZoneRatesAsync(62);

        Assert.Equal("Auckland AH Zones", grid.PostcodeGroupName);
        Assert.Equal("Auckland", grid.DepotName);
        Assert.Equal(3, grid.Cells.Count);
        Assert.True(grid.ResolvedByDepot);
    }

    [Fact]
    public async Task A_zone_with_no_price_still_gets_a_row_to_type_into()
    {
        // Zones come from the group's postcodes, not from the rates, or a
        // zone nobody has priced is invisible and cannot be priced.
        var opts = Seed();
        await using (var pre = new DynamicDespatchDbContext(opts))
        {
            pre.BulkZonePostcodes.Add(new BulkZonePostcode
            { Id = 3, PostcodeGroupId = 62, Zone = 7, PostCode = 2576, Name = "Waiuku", DepotId = 8 });
            await pre.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        var grid = await Svc(opts).GetZoneRatesAsync(62);
        Assert.Contains(7, grid.Zones);
        Assert.DoesNotContain(grid.Cells, c => c.Zone == 7);
    }

    // ─── ZONE RATE INHERITANCE ─────────────────────────────────────────────

    [Fact]
    public async Task A_client_cell_with_no_row_of_its_own_shows_the_default_as_inherited()
    {
        var opts = Seed();
        var grid = await Svc(opts).GetZoneRatesAsync(62, clientId: 9196);

        var cell = grid.Cells.Single(c => c is { Zone: 1, SpeedId: 112 });
        Assert.Equal(12.50m, cell.Amount);
        Assert.True(cell.Inherited);
        Assert.Equal(0, grid.OverriddenCellCount);
    }

    [Fact]
    public async Task A_client_row_overrides_that_cell_and_is_counted()
    {
        var opts = Seed();
        await using (var pre = new DynamicDespatchDbContext(opts))
        {
            pre.BulkZoneRates.Add(new BulkZoneRate
            { Id = 9, DepotId = 8, Zone = 1, SpeedId = 112, ClientId = 9196, Amount = 9.95m, Active = true });
            await pre.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        var grid = await Svc(opts).GetZoneRatesAsync(62, clientId: 9196);
        var cell = grid.Cells.Single(c => c is { Zone: 1, SpeedId: 112 });
        Assert.Equal(9.95m, cell.Amount);
        Assert.False(cell.Inherited);
        Assert.Equal(12.50m, cell.DefaultAmount);
        Assert.Equal(1, grid.OverriddenCellCount);

        // The default sheet is untouched by the client's row.
        var asDefault = await Svc(opts).GetZoneRatesAsync(62);
        Assert.Equal(12.50m, asDefault.Cells.Single(c => c is { Zone: 1, SpeedId: 112 }).Amount);
    }

    [Fact]
    public async Task Another_clients_price_never_leaks_into_this_one()
    {
        var opts = Seed();
        await using (var pre = new DynamicDespatchDbContext(opts))
        {
            pre.TucClients.Add(new TucClient { UcclId = 9673, UcclCode = "ASURE", UcclName = "Asure" });
            pre.BulkZoneRates.Add(new BulkZoneRate
            { Id = 9, DepotId = 8, Zone = 1, SpeedId = 112, ClientId = 9673, Amount = 99.00m, Active = true });
            await pre.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        var grid = await Svc(opts).GetZoneRatesAsync(62, clientId: 9196);
        var cell = grid.Cells.Single(c => c is { Zone: 1, SpeedId: 112 });
        Assert.Equal(12.50m, cell.Amount);
        Assert.True(cell.Inherited);
    }

    [Fact]
    public async Task Writing_a_price_adds_a_group_row_and_leaves_the_depot_wide_row_for_the_other_groups()
    {
        // UC #1152 reversed the old rule here. Re-stamping depot-wide row 1
        // with group 62 took it away from every other group on depot 8 and
        // repriced them. The group gets its own row; row 1 is untouched.
        var opts = Seed();
        await Svc(opts).UpsertZoneRateAsync(new ZoneRateUpsertRequest
        { PostcodeGroupId = 62, Zone = 1, SpeedId = 112, Amount = 13.00m });

        await using var db = new DynamicDespatchDbContext(opts);
        var depotWide = await db.BulkZoneRates.SingleAsync(r => r.Id == 1, TestContext.Current.CancellationToken);
        Assert.Equal(12.50m, depotWide.Amount);
        Assert.Null(depotWide.PostcodeGroupId);
        var own = await db.BulkZoneRates.SingleAsync(r => r.PostcodeGroupId == 62, TestContext.Current.CancellationToken);
        Assert.Equal(13.00m, own.Amount);
        Assert.Equal(8, own.DepotId);
    }

    [Fact]
    public async Task Clearing_a_client_override_retires_its_row_so_the_default_shows_again()
    {
        // Writing a zero would be a real price of nothing, which is a
        // different statement from "this client pays the standard rate".
        var opts = Seed();
        var svc = Svc(opts);
        await svc.UpsertZoneRateAsync(new ZoneRateUpsertRequest
        { PostcodeGroupId = 62, Zone = 1, SpeedId = 112, ClientId = 9196, Amount = 9.95m });

        var cleared = await svc.UpsertZoneRateAsync(new ZoneRateUpsertRequest
        { PostcodeGroupId = 62, Zone = 1, SpeedId = 112, ClientId = 9196, Amount = null });

        Assert.True(cleared.Inherited);
        Assert.Equal(12.50m, cleared.Amount);

        var grid = await svc.GetZoneRatesAsync(62, clientId: 9196);
        Assert.Equal(0, grid.OverriddenCellCount);
    }

    [Fact]
    public async Task Reset_to_default_drops_every_override_in_the_group_and_only_that_client()
    {
        var opts = Seed();
        await using (var pre = new DynamicDespatchDbContext(opts))
        {
            pre.TucClients.Add(new TucClient { UcclId = 9673, UcclCode = "ASURE", UcclName = "Asure" });
            pre.BulkZoneRates.AddRange(
                new BulkZoneRate { Id = 9, DepotId = 8, Zone = 1, SpeedId = 112, ClientId = 9196, Amount = 9.95m, Active = true },
                new BulkZoneRate { Id = 10, DepotId = 8, Zone = 2, SpeedId = 112, ClientId = 9196, Amount = 11.00m, Active = true },
                new BulkZoneRate { Id = 11, DepotId = 8, Zone = 1, SpeedId = 112, ClientId = 9673, Amount = 8.00m, Active = true });
            await pre.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        var dropped = await Svc(opts).ResetClientOverridesAsync(62, 9196);
        Assert.Equal(2, dropped);

        var other = await Svc(opts).GetZoneRatesAsync(62, clientId: 9673);
        Assert.Equal(1, other.OverriddenCellCount);
    }

    [Fact]
    public async Task A_negative_rate_or_an_out_of_range_courier_percentage_is_refused()
    {
        var opts = Seed();
        var svc = Svc(opts);

        var neg = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            svc.UpsertZoneRateAsync(new ZoneRateUpsertRequest
            { PostcodeGroupId = 62, Zone = 1, SpeedId = 112, Amount = -1m }));
        Assert.Contains("negative", neg.Message);

        var pct = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            svc.UpsertZoneRateAsync(new ZoneRateUpsertRequest
            { PostcodeGroupId = 62, Zone = 1, SpeedId = 112, Amount = 1m, CourierPercentage = 140m }));
        Assert.Contains("between 0 and 100", pct.Message);
    }

    // ─── DIMENSION BANDS: WHICH LIST IS SHOWN ──────────────────────────────

    [Fact]
    public async Task A_client_with_no_bands_of_its_own_sees_the_default_bands()
    {
        var opts = Seed();
        await using (var pre = new DynamicDespatchDbContext(opts))
        {
            pre.BulkZonePackageRates.Add(new BulkZonePackageRate
            { Id = 1, ClientId = null, Name = "Standard", FromWeight = 0, ToWeight = 25, CubicRate = 1.5m });
            await pre.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        var data = await Svc(opts).GetPackageRatesAsync(9196);
        Assert.False(data.UsingOwnRows);
        Assert.Equal("Standard", Assert.Single(data.Rows).Name);
    }

    [Fact]
    public async Task A_client_with_any_bands_of_its_own_is_shown_only_those()
    {
        // The list is the client's own bands. Pricing still falls back to the
        // default bands per item where none of these matches; that is SQL,
        // not this list.
        var opts = Seed();
        await using (var pre = new DynamicDespatchDbContext(opts))
        {
            pre.BulkZonePackageRates.AddRange(
                new BulkZonePackageRate { Id = 1, ClientId = null, Name = "Standard", FromWeight = 0, ToWeight = 25, CubicRate = 1.5m },
                new BulkZonePackageRate { Id = 2, ClientId = null, Name = "Heavy", FromWeight = 25, ToWeight = 100, CubicRate = 2.5m },
                new BulkZonePackageRate { Id = 3, ClientId = 9196, Name = "Theirs", FromWeight = 0, ToWeight = 10, CubicRate = 1.0m });
            await pre.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        var data = await Svc(opts).GetPackageRatesAsync(9196);
        Assert.True(data.UsingOwnRows);
        Assert.Equal("Theirs", Assert.Single(data.Rows).Name);
    }

    [Fact]
    public async Task A_band_that_starts_above_where_it_ends_is_refused()
    {
        var opts = Seed();
        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            Svc(opts).UpsertPackageRateAsync(new PackageRateUpsertRequest
            { FromCubic = 0, ToCubic = 1, FromWeight = 50, ToWeight = 10, CubicRate = 1m }));
        Assert.Contains("weight band has to start below", ex.Message);
    }

    // ─── DIMENSION BANDS: ADD AND EDIT (UC #1080) ──────────────────────────

    private static async Task<DbContextOptions<DespatchContext>> SeedBandsAsync()
    {
        var opts = Seed();
        await using var pre = new DynamicDespatchDbContext(opts);
        pre.BulkZonePackageRateSets.Add(new BulkZonePackageRateSet { Id = 1, Name = "Default", IsDefault = true, Active = true });
        pre.BulkZonePackageRates.AddRange(
            new BulkZonePackageRate { Id = 1, ClientId = null, SetId = 1, FromCubic = 0, ToCubic = 0.5m, CubicRate = 1.0m },
            new BulkZonePackageRate { Id = 2, ClientId = null, SetId = 1, FromCubic = 0.5m, ToCubic = 1m, CubicRate = 1.5m });
        await pre.SaveChangesAsync(TestContext.Current.CancellationToken);
        return opts;
    }

    [Fact]
    public async Task A_band_overlapping_another_band_of_the_same_client_is_refused_but_touching_is_allowed()
    {
        // fncBulkZoneRate and fncT_BulkZoneRate take TOP 1 with no ORDER BY,
        // so two bands covering the same cubic make the price a coin toss.
        // Bands are half-open [From, To): 1 to 2 only touches 0.5 to 1.
        var opts = await SeedBandsAsync();
        var svc = Svc(opts);

        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            svc.UpsertPackageRateAsync(new PackageRateUpsertRequest
            { FromCubic = 0.75m, ToCubic = 2m, CubicRate = 2m }));
        Assert.Contains("overlaps", ex.Message);

        var touching = await svc.UpsertPackageRateAsync(new PackageRateUpsertRequest
        { FromCubic = 1m, ToCubic = 2m, CubicRate = 2m });
        Assert.True(touching.Id > 0);

        // Another client's bands are a different list, so the same range is fine there.
        var clients = await svc.UpsertPackageRateAsync(new PackageRateUpsertRequest
        { ClientId = 9196, FromCubic = 0.75m, ToCubic = 2m, CubicRate = 2m });
        Assert.Equal(9196, clients.ClientId);

        // Editing a band is not an overlap with itself.
        var edited = await svc.UpsertPackageRateAsync(new PackageRateUpsertRequest
        { Id = 2, FromCubic = 0.5m, ToCubic = 1m, CubicRate = 1.75m });
        Assert.Equal(1.75m, edited.CubicRate);
    }

    [Theory]
    [InlineData(0, 1, null, null, 1.23456, "rate")]       // CubicRate is numeric(5,4)
    [InlineData(0, 1, null, null, 10, "rate")]            // 10 does not fit numeric(5,4)
    [InlineData(0, 1.234, null, null, 1, "cubic")]        // cubic is decimal(8,2)
    [InlineData(0, 1000000, null, null, 1, "cubic")]      // too big for decimal(8,2)
    [InlineData(0, 1, 0.0, 10000.0, 1, "weight")]             // too big for decimal(6,2)
    [InlineData(0, 1, 0.0, 2.555, 1, "weight")]             // weight is decimal(6,2)
    public async Task A_band_value_that_does_not_fit_its_column_is_refused_rather_than_rounded(
        double fromCubic, double toCubic, double? fromWeight, double? toWeight, double rate, string word)
    {
        // SQL Server would round 1.23456 to 1.2346 without a word, or fail the
        // save with an overflow that reaches the user as a 500.
        var opts = Seed();
        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            Svc(opts).UpsertPackageRateAsync(new PackageRateUpsertRequest
            {
                FromCubic = (decimal)fromCubic, ToCubic = (decimal)toCubic,
                FromWeight = (decimal?)fromWeight, ToWeight = (decimal?)toWeight,
                CubicRate = (decimal)rate,
            }));
        Assert.Contains(word, ex.Message, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task A_band_name_longer_than_the_column_is_refused()
    {
        // BulkZonePackageRate.Name is nvarchar(30).
        var opts = Seed();
        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            Svc(opts).UpsertPackageRateAsync(new PackageRateUpsertRequest
            { Name = new string('x', 31), FromCubic = 0, ToCubic = 1, CubicRate = 1m }));
        Assert.Contains("30", ex.Message);
    }

    [Theory]
    [InlineData(null, null)]
    [InlineData(0.0, null)]
    [InlineData(null, 1.0)]
    public async Task A_band_without_a_complete_cubic_range_is_refused(double? fromCubic, double? toCubic)
    {
        // fncBulkZoneRate and fncT_BulkZoneRate match on cubic only, so a
        // weight-only band prices on some screens and is ignored on others.
        var opts = Seed();
        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            Svc(opts).UpsertPackageRateAsync(new PackageRateUpsertRequest
            { FromCubic = (decimal?)fromCubic, ToCubic = (decimal?)toCubic, FromWeight = 0, ToWeight = 25, CubicRate = 1m }));
        Assert.Contains("cubic", ex.Message, StringComparison.OrdinalIgnoreCase);
    }

    [Theory]
    [InlineData(0.0, null)]
    [InlineData(null, 25.0)]
    public async Task A_band_with_half_a_weight_range_is_refused(double? fromWeight, double? toWeight)
    {
        var opts = Seed();
        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            Svc(opts).UpsertPackageRateAsync(new PackageRateUpsertRequest
            { FromCubic = 0, ToCubic = 1, FromWeight = (decimal?)fromWeight, ToWeight = (decimal?)toWeight, CubicRate = 1m }));
        Assert.Contains("weight", ex.Message, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task A_band_with_a_zero_rate_is_refused()
    {
        // The MAX readers would make the item free; the TOP 1 readers skip
        // CubicRate 0. Two different prices for one job.
        var opts = Seed();
        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            Svc(opts).UpsertPackageRateAsync(new PackageRateUpsertRequest
            { FromCubic = 0, ToCubic = 1, CubicRate = 0m }));
        Assert.Contains("above 0", ex.Message);
    }

    [Fact]
    public async Task Editing_a_default_band_from_a_client_view_is_refused_and_the_band_is_untouched()
    {
        // A client with no bands of its own is shown the default ones. Saving
        // one of those as the client used to set row.ClientId = client, which
        // took the band away from every other client in the WS_ procs.
        var opts = await SeedBandsAsync();
        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            Svc(opts).UpsertPackageRateAsync(new PackageRateUpsertRequest
            { Id = 1, ClientId = 9196, FromCubic = 0, ToCubic = 0.5m, CubicRate = 3m }));
        Assert.Contains("default", ex.Message);

        await using var db = new DynamicDespatchDbContext(opts);
        var row = await db.BulkZonePackageRates.SingleAsync(r => r.Id == 1, TestContext.Current.CancellationToken);
        Assert.Null(row.ClientId);
        Assert.Equal(1.0m, row.CubicRate);
    }

    [Fact]
    public async Task Editing_a_band_keeps_its_set_and_client_whatever_the_request_says()
    {
        var opts = await SeedBandsAsync();
        var saved = await Svc(opts).UpsertPackageRateAsync(new PackageRateUpsertRequest
        { Id = 2, ClientId = null, SetId = 99, Name = "Medium", FromCubic = 0.5m, ToCubic = 1m, CubicRate = 1.6m });

        Assert.Equal(1, saved.SetId);
        await using var db = new DynamicDespatchDbContext(opts);
        var row = await db.BulkZonePackageRates.SingleAsync(r => r.Id == 2, TestContext.Current.CancellationToken);
        Assert.Equal(1, row.SetId);
        Assert.Null(row.ClientId);
        Assert.Equal("Medium", row.Name);
        Assert.Equal(1.6m, row.CubicRate);
    }

    [Fact]
    public async Task Adding_a_band_for_a_client_on_the_default_bands_creates_its_first_own_band()
    {
        // SetId stays null: every reader prices a SetId-null band by ClientId.
        var opts = await SeedBandsAsync();
        var svc = Svc(opts);
        var saved = await svc.UpsertPackageRateAsync(new PackageRateUpsertRequest
        { ClientId = 9196, FromCubic = 0, ToCubic = 0.5m, CubicRate = 0.9m });

        Assert.Equal(9196, saved.ClientId);
        Assert.Null(saved.SetId);
        var data = await svc.GetPackageRatesAsync(9196);
        Assert.True(data.UsingOwnRows);
    }

    // ─── ADDING A SPEED COLUMN (UC #1106) ──────────────────────────────────

    [Fact]
    public async Task The_any_speed_price_is_returned_per_zone_in_the_order_the_rating_function_uses()
    {
        // fncT_BulkZoneRate_WithLinehaul (20261127171000:193-202) prices a
        // speed with no row of its own from SpeedId NULL rows, ordered
        // ClientId DESC, PostcodeGroupId DESC, DepotId DESC. Sized rows only
        // apply to jobs of that size, so the grid shows the no-size row.
        var opts = Seed();
        await using (var pre = new DynamicDespatchDbContext(opts))
        {
            pre.BulkZoneRates.AddRange(
                // zone 1: own depot beats all depots; client beats both
                new BulkZoneRate { Id = 20, DepotId = null, Zone = 1, SpeedId = null, Amount = 13.38m, Active = true },
                new BulkZoneRate { Id = 21, DepotId = 8, Zone = 1, SpeedId = null, Amount = 15.00m, Active = true },
                new BulkZoneRate { Id = 22, DepotId = 8, Zone = 1, SpeedId = null, StockSizeId = 3, Amount = 99m, Active = true },
                new BulkZoneRate { Id = 23, DepotId = null, Zone = 1, SpeedId = null, ClientId = 9196, Amount = 11.00m, Active = true },
                new BulkZoneRate { Id = 24, DepotId = 9, Zone = 1, SpeedId = null, Amount = 50m, Active = true },
                new BulkZoneRate { Id = 25, DepotId = 8, Zone = 1, SpeedId = null, Amount = 1m, Active = false },
                // zone 2: only the all-depot row applies; the sized one does not
                new BulkZoneRate { Id = 26, DepotId = null, Zone = 2, SpeedId = null, Amount = 20.08m, Active = true },
                new BulkZoneRate { Id = 27, DepotId = null, Zone = 2, SpeedId = null, StockSizeId = 3, Amount = 77m, Active = true });
            await pre.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        var asDefault = await Svc(opts).GetZoneRatesAsync(62);
        Assert.Equal(15.00m, asDefault.AnySpeedPrices.Single(p => p.Zone == 1).Amount);
        Assert.Equal(20.08m, asDefault.AnySpeedPrices.Single(p => p.Zone == 2).Amount);
        // SpeedId NULL rows never become a column of their own.
        Assert.Equal([112, 120], asDefault.Speeds.Select(s => s.SpeedId).Order());

        var asClient = await Svc(opts).GetZoneRatesAsync(62, clientId: 9196);
        var z1 = asClient.AnySpeedPrices.Single(p => p.Zone == 1);
        Assert.Equal(11.00m, z1.Amount);
        Assert.True(z1.ClientOwn);
        Assert.Equal(20.08m, asClient.AnySpeedPrices.Single(p => p.Zone == 2).Amount);
    }

    [Fact]
    public async Task No_any_speed_price_is_shown_where_none_applies_or_where_the_winner_is_a_rate_code()
    {
        // The app cannot read tucRateCode, so a winning row with no Amount
        // shows nothing rather than the next row down, which SQL would not use.
        var opts = Seed();
        await using (var pre = new DynamicDespatchDbContext(opts))
        {
            pre.BulkZoneRates.AddRange(
                new BulkZoneRate { Id = 20, DepotId = 8, Zone = 1, SpeedId = null, Amount = null, RateCodeId = 5, Active = true },
                new BulkZoneRate { Id = 21, DepotId = null, Zone = 1, SpeedId = null, Amount = 13.38m, Active = true });
            await pre.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        var grid = await Svc(opts).GetZoneRatesAsync(62);
        Assert.Empty(grid.AnySpeedPrices);
    }

    [Fact]
    public async Task The_any_speed_price_takes_the_groups_own_row_first_and_leaves_sheet_rows_out()
    {
        // Group 62 is on depot 8. Group 63 has no depot, so only its own rows
        // and the all-depot rows can reach it.
        var opts = Seed();
        await using (var pre = new DynamicDespatchDbContext(opts))
        {
            pre.BulkZonePostcodeGroups.Add(new BulkZonePostcodeGroup { Id = 63, Name = "No depot", DepotId = null });
            pre.BulkZonePostcodes.AddRange(
                new BulkZonePostcode { Id = 10, PostcodeGroupId = 63, Zone = 1, PostCode = 1010, Name = "CBD" },
                new BulkZonePostcode { Id = 11, PostcodeGroupId = 63, Zone = 2, PostCode = 2112, Name = "Takanini" });
            pre.BulkZoneRates.AddRange(
                new BulkZoneRate { Id = 20, DepotId = 8, Zone = 1, SpeedId = null, SheetId = 4, PostcodeGroupId = 62, Amount = 99m, Active = true },
                new BulkZoneRate { Id = 21, DepotId = 8, Zone = 1, SpeedId = null, Amount = 15.00m, Active = true },
                new BulkZoneRate { Id = 22, DepotId = null, PostcodeGroupId = 62, Zone = 1, SpeedId = null, Amount = 17.00m, Active = true },
                new BulkZoneRate { Id = 23, DepotId = null, Zone = 1, SpeedId = null, Amount = 13.38m, Active = true },
                new BulkZoneRate { Id = 24, DepotId = 8, Zone = 2, SpeedId = null, Amount = 21.00m, Active = true });
            await pre.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        var withDepot = await Svc(opts).GetZoneRatesAsync(62);
        Assert.Equal(17.00m, withDepot.AnySpeedPrices.Single(p => p.Zone == 1).Amount);

        var noDepot = await Svc(opts).GetZoneRatesAsync(63);
        var only = Assert.Single(noDepot.AnySpeedPrices);
        Assert.Equal((1, 13.38m), (only.Zone, only.Amount));
    }

    [Fact]
    public async Task The_first_price_on_a_new_speed_adds_a_group_row_and_the_speed_becomes_a_column()
    {
        var opts = Seed();
        await using (var pre = new DynamicDespatchDbContext(opts))
        {
            pre.TucJobTypes.Add(new TucJobType { UcjtId = 164, UcjtName = "Morning Delivery", ZoneRated = true });
            pre.BulkZoneRates.Add(new BulkZoneRate { Id = 20, DepotId = null, Zone = 1, SpeedId = null, Amount = 13.38m, Active = true });
            await pre.SaveChangesAsync(TestContext.Current.CancellationToken);
        }
        var svc = Svc(opts);

        var cell = await svc.UpsertZoneRateAsync(new ZoneRateUpsertRequest
        { PostcodeGroupId = 62, Zone = 1, SpeedId = 164, Amount = 18.00m });
        Assert.False(cell.Inherited);
        Assert.Equal(18.00m, cell.Amount);

        var grid = await svc.GetZoneRatesAsync(62);
        Assert.Contains(grid.Speeds, s => s.SpeedId == 164);
        Assert.Equal(18.00m, grid.Cells.Single(c => c is { Zone: 1, SpeedId: 164 }).Amount);

        await using var db = new DynamicDespatchDbContext(opts);
        var anySpeed = await db.BulkZoneRates.SingleAsync(r => r.Id == 20, TestContext.Current.CancellationToken);
        Assert.Equal(13.38m, anySpeed.Amount);
        Assert.True(anySpeed.Active);
    }

    [Fact]
    public async Task Offered_speeds_say_which_are_zone_rated()
    {
        // The Add speed picker lists zone rated speeds, offered or not:
        // 7 Urgent speeds have rates but no BulkImportSpeed row.
        var opts = Seed();
        await using (var pre = new DynamicDespatchDbContext(opts))
        {
            pre.TucJobTypes.Add(new TucJobType { UcjtId = 164, UcjtName = "Morning Delivery", ZoneRated = true });
            await pre.SaveChangesAsync(TestContext.Current.CancellationToken);
        }

        var speeds = await Svc(opts).GetOfferedSpeedsAsync();
        Assert.True(speeds.Single(s => s.SpeedId == 164).ZoneRated);
        Assert.False(speeds.Single(s => s.SpeedId == 112).ZoneRated);
    }

    // ─── SURCHARGES ────────────────────────────────────────────────────────

    [Fact]
    public async Task A_surcharge_postcode_folds_onto_the_int_and_reads_back_padded()
    {
        // Same column shape as BulkZonePostcode: PostCode is an int, so 0110
        // is stored as 110 and has to read back as "0110".
        var opts = Seed();
        var saved = await Svc(opts).UpsertSurchargeAsync(new SurchargeUpsertRequest
        { Postcode = "110", Surcharge = 4.50m });

        Assert.Equal("0110", saved.Code);
        Assert.Equal(110, saved.Value);

        // The same code again edits that row rather than adding a second.
        await Svc(opts).UpsertSurchargeAsync(new SurchargeUpsertRequest
        { Postcode = "0110", Surcharge = 5.00m });

        var rows = await Svc(opts).GetSurchargesAsync();
        var only = Assert.Single(rows);
        Assert.Equal(5.00m, only.Surcharge);
    }

    [Fact]
    public async Task A_surcharge_on_something_that_is_not_a_postcode_is_refused()
    {
        var opts = Seed();
        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            Svc(opts).UpsertSurchargeAsync(new SurchargeUpsertRequest
            { Postcode = "ABCD", Surcharge = 1m }));
        Assert.Contains("not a postcode", ex.Message);
    }

    [Fact]
    public async Task A_clients_surcharges_are_separate_from_the_default_list()
    {
        var opts = Seed();
        var svc = Svc(opts);
        await svc.UpsertSurchargeAsync(new SurchargeUpsertRequest { Postcode = "0110", Surcharge = 4.50m });
        await svc.UpsertSurchargeAsync(new SurchargeUpsertRequest
        { Postcode = "0110", ClientId = 9196, Surcharge = 2.00m });

        Assert.Equal(4.50m, Assert.Single(await svc.GetSurchargesAsync()).Surcharge);
        Assert.Equal(2.00m, Assert.Single(await svc.GetSurchargesAsync(9196)).Surcharge);
    }

    // ─── SPEEDS ────────────────────────────────────────────────────────────

    [Fact]
    public async Task Offering_a_speed_for_a_client_is_separate_from_offering_it_globally()
    {
        var opts = Seed();
        var svc = Svc(opts);
        await svc.SetSpeedOfferedAsync(112, offered: true);

        var forClient = (await svc.GetOfferedSpeedsAsync(9196)).Single(s => s.SpeedId == 112);
        Assert.True(forClient.OfferedGlobally);
        // A client with no row of its own is not offered it: the client list
        // is exact, not additive.
        Assert.False(forClient.OfferedForClient);

        await svc.SetSpeedOfferedAsync(112, offered: true, clientId: 9196);
        var after = (await svc.GetOfferedSpeedsAsync(9196)).Single(s => s.SpeedId == 112);
        Assert.True(after.OfferedForClient);
    }

    [Fact]
    public async Task Un_offering_removes_the_row_rather_than_leaving_a_dead_one()
    {
        var opts = Seed();
        var svc = Svc(opts);
        await svc.SetSpeedOfferedAsync(112, offered: true, clientId: 9196);
        await svc.SetSpeedOfferedAsync(112, offered: false, clientId: 9196);

        await using var db = new DynamicDespatchDbContext(opts);
        Assert.Equal(0, await db.BulkImportSpeeds.CountAsync(TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task An_unknown_speed_or_client_is_refused_by_name()
    {
        var opts = Seed();
        var svc = Svc(opts);

        var speed = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            svc.SetSpeedOfferedAsync(888, offered: true));
        Assert.Contains("888", speed.Message);

        var client = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            svc.UpsertZoneRateAsync(new ZoneRateUpsertRequest
            { PostcodeGroupId = 62, Zone = 1, SpeedId = 112, ClientId = 777, Amount = 1m }));
        Assert.Contains("777", client.Message);
    }
}
