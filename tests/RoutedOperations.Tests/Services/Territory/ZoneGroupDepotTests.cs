using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.Pricing;
using RoutedOperations.Core.Application.Dtos.Territory;
using RoutedOperations.Core.Application.Services.Pricing;
using RoutedOperations.Core.Application.Services.Territory;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.Territory;

/// <summary>
/// Zone groups, postcodes and rates saved on the wrong depot (UC #1152, #1153).
///
/// The availability function only offers a schedule for a postcode row whose
/// DepotId equals the schedule's Region, and the rating function only reads
/// rate rows whose DepotId equals the site or is NULL. So a row that carries
/// the group but sits on another depot is invisible: the group looks full in
/// the editor and the booking screen offers nothing. Every test here pins one
/// way a row could end up on a depot other than its group's.
///
/// Local repro on real data (M0-FINDINGS.md): moving group 27 from depot 8 to
/// depot 4 left 139 postcode rows and its rate row on depot 8, and saving a
/// price on group 62 re-stamped the depot-wide row that group 27 also read,
/// so group 27's price changed from 15.63 to 12.60 without anyone touching it.
/// </summary>
public class ZoneGroupDepotTests
{
    private static DbContextOptions<DespatchContext> NewOptions() =>
        new DbContextOptionsBuilder<DespatchContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString(), b => b.EnableNullChecks(false))
            .Options;

    private static IDbContextFactory<DynamicDespatchDbContext> Factory(DbContextOptions<DespatchContext> opts)
    {
        var factory = Substitute.For<IDbContextFactory<DynamicDespatchDbContext>>();
        factory.CreateDbContext().Returns(_ => new DynamicDespatchDbContext(opts));
        factory.CreateDbContextAsync(Arg.Any<CancellationToken>())
            .Returns(_ => Task.FromResult(new DynamicDespatchDbContext(opts)));
        return factory;
    }

    private static TerritoryService Territory(DbContextOptions<DespatchContext> opts)
    {
        var accessor = Substitute.For<IHttpContextAccessor>();
        accessor.HttpContext.Returns(new DefaultHttpContext
        {
            User = new ClaimsPrincipal(new ClaimsIdentity(new List<Claim>
            {
                new("CountryCode", "NZ"),
                new(ClaimTypes.Email, "kevin@urgent.co.nz")
            }))
        });
        return new TerritoryService(Factory(opts), accessor);
    }

    private static PricingService Pricing(DbContextOptions<DespatchContext> opts) => new(Factory(opts));

    /// <summary>
    /// Depots 8 Auckland and 4 Hamilton. Group 27 "Chilled Zones" and group 62
    /// "Auckland AH Zones" both on depot 8, as on local NZ. Group 27 holds 600
    /// (zone 1) and 610 (zone 2) and has one rate row of its own (active) plus
    /// one retired. Depot 8 has the depot-wide default for zone 1 speed 136 at
    /// 15.63 that BOTH groups read.
    /// </summary>
    private static DbContextOptions<DespatchContext> Seed()
    {
        var opts = NewOptions();
        using var db = new DynamicDespatchDbContext(opts);
        db.TblBulkRegions.AddRange(
            new TblBulkRegion { BulkRegionId = 8, Name = "Auckland", Active = true },
            new TblBulkRegion { BulkRegionId = 4, Name = "Hamilton", Active = true });
        db.BulkZonePostcodeGroups.AddRange(
            new BulkZonePostcodeGroup { Id = 27, Name = "Chilled Zones", DepotId = 8 },
            new BulkZonePostcodeGroup { Id = 62, Name = "Auckland AH Zones", DepotId = 8 });
        db.BulkZonePostcodes.AddRange(
            new BulkZonePostcode { Id = 1, PostcodeGroupId = 27, Zone = 1, PostCode = 600, Name = "Blockhouse Bay", DepotId = 8 },
            new BulkZonePostcode { Id = 2, PostcodeGroupId = 27, Zone = 2, PostCode = 610, Name = "Avondale", DepotId = 8 },
            new BulkZonePostcode { Id = 3, PostcodeGroupId = 62, Zone = 1, PostCode = 1010, Name = "CBD", DepotId = 8 });
        db.TucJobTypes.Add(new TucJobType { UcjtId = 136, UcjtName = "Chilled" });
        db.TucClients.Add(new TucClient { UcclId = 34431, UcclCode = "ADVMKT", UcclName = "Advance Marketing" });
        db.BulkZoneRates.AddRange(
            new BulkZoneRate { Id = 2381, DepotId = 8, Zone = 1, SpeedId = 136, Amount = 15.63m, Active = true },
            new BulkZoneRate { Id = 5000, DepotId = 8, PostcodeGroupId = 27, Zone = 2, SpeedId = 136, Amount = 55.55m, Active = true },
            new BulkZoneRate { Id = 5001, DepotId = 8, PostcodeGroupId = 27, Zone = 2, SpeedId = 136, Amount = 50.00m, Active = false });
        db.SaveChanges();
        return opts;
    }

    private static PostcodeGroupUpsertRequest Rename(string name, int? depot) => new() { Name = name, DepotId = depot };

    // ─── K1: a depot change moves the group's rows ─────────────────────────

    [Fact]
    public async Task Moving_a_group_to_another_depot_moves_its_postcode_and_rate_rows_with_it()
    {
        // Left behind, the 600 / 610 rows stay on depot 8 and no depot-4
        // schedule can ever offer them (repro: 139 rows stranded on group 27).
        var opts = Seed();
        await Territory(opts).UpdatePostcodeGroupAsync(27, Rename("Chilled Zones", 4));

        await using var db = new DynamicDespatchDbContext(opts);
        Assert.All(await db.BulkZonePostcodes.Where(p => p.PostcodeGroupId == 27).ToListAsync(),
            p => Assert.Equal(4, p.DepotId));
        // Retired rows move too, so re-activating one later cannot strand it.
        Assert.All(await db.BulkZoneRates.Where(r => r.PostcodeGroupId == 27).ToListAsync(),
            r => Assert.Equal(4, r.DepotId));
    }

    [Fact]
    public async Task Moving_a_group_never_touches_the_depot_wide_rows_or_another_groups_rows()
    {
        // The depot-wide default and group 62 still belong to depot 8; moving
        // them would reprice every other group on Auckland.
        var opts = Seed();
        await Territory(opts).UpdatePostcodeGroupAsync(27, Rename("Chilled Zones", 4));

        await using var db = new DynamicDespatchDbContext(opts);
        Assert.Equal(8, (await db.BulkZoneRates.SingleAsync(r => r.Id == 2381)).DepotId);
        Assert.Equal(8, (await db.BulkZonePostcodes.SingleAsync(p => p.Id == 3)).DepotId);
    }

    // ─── K2: add paths use the group's depot ───────────────────────────────

    [Fact]
    public async Task Pasting_into_a_group_with_another_depot_is_refused_and_saves_nothing()
    {
        // Repro: pasting 174 into group 27 with DepotId 4 was accepted, saved on
        // depot 4, and the booking screen still offered nothing for it.
        var opts = Seed();
        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            Territory(opts).PasteNzPostcodesAsync(27, 1, new NzPostcodePasteRequest { Postcodes = ["620"], DepotId = 4 }));
        Assert.Contains("Auckland", ex.Message);

        await using var db = new DynamicDespatchDbContext(opts);
        Assert.False(await db.BulkZonePostcodes.AnyAsync(p => p.PostCode == 620));
    }

    [Fact]
    public async Task Adding_a_postcode_with_no_depot_lands_on_the_groups_depot()
    {
        var opts = Seed();
        var dto = await Territory(opts).CreateNzPostcodeAsync(new NzPostcodeUpsertRequest
        { PostCode = 620, Zone = 1, PostcodeGroupId = 27, Name = "" });
        Assert.Equal(8, dto.DepotId);
    }

    [Fact]
    public async Task Adding_one_postcode_with_another_depot_is_refused()
    {
        var opts = Seed();
        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            Territory(opts).CreateNzPostcodeAsync(new NzPostcodeUpsertRequest
            { PostCode = 620, Zone = 1, DepotId = 4, PostcodeGroupId = 27, Name = "" }));
    }

    [Fact]
    public async Task Adding_a_postcode_the_group_already_has_is_refused()
    {
        // Repro: 600 was accepted a second time. Two rows for one code means the
        // zone a booking gets depends on which row the function reaches first.
        var opts = Seed();
        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            Territory(opts).CreateNzPostcodeAsync(new NzPostcodeUpsertRequest
            { PostCode = 600, Zone = 2, DepotId = 8, PostcodeGroupId = 27, Name = "" }));
        Assert.Contains("0600", ex.Message);
    }

    [Fact]
    public async Task Moving_a_postcode_into_a_group_that_already_has_it_is_refused()
    {
        var opts = Seed();
        await using (var pre = new DynamicDespatchDbContext(opts))
        {
            pre.BulkZonePostcodes.Add(new BulkZonePostcode { Id = 9, PostcodeGroupId = 62, Zone = 1, PostCode = 600, Name = "", DepotId = 8 });
            await pre.SaveChangesAsync();
        }
        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            Territory(opts).UpdateNzPostcodeAsync(9, new NzPostcodeUpsertRequest
            { PostCode = 600, Zone = 1, DepotId = 8, PostcodeGroupId = 27, Name = "" }));
    }

    [Fact]
    public async Task Editing_a_stranded_row_sends_its_old_depot_and_the_row_is_healed_to_the_groups_depot()
    {
        // The zone-move screen sends the row's current depot back. A row
        // already stranded on depot 4 must not be refused for that; it is put
        // back on the group's depot instead.
        var opts = Seed();
        await using (var pre = new DynamicDespatchDbContext(opts))
        {
            (await pre.BulkZonePostcodes.SingleAsync(p => p.Id == 2)).DepotId = 4;
            await pre.SaveChangesAsync();
        }
        var dto = await Territory(opts).UpdateNzPostcodeAsync(2, new NzPostcodeUpsertRequest
        { PostCode = 610, Zone = 3, DepotId = 4, PostcodeGroupId = 27, Name = "Avondale" });
        Assert.Equal(8, dto.DepotId);
        Assert.Equal(3, dto.Zone);
    }

    [Fact]
    public async Task A_duplicated_group_puts_every_copied_row_on_the_copys_depot()
    {
        var opts = Seed();
        await using (var pre = new DynamicDespatchDbContext(opts))
        {
            (await pre.BulkZonePostcodes.SingleAsync(p => p.Id == 2)).DepotId = 4;
            await pre.SaveChangesAsync();
        }
        var res = await Territory(opts).DuplicatePostcodeGroupAsync(27, new PostcodeGroupDuplicateRequest { Name = "Chilled copy" });

        await using var db = new DynamicDespatchDbContext(opts);
        var copyId = await db.BulkZonePostcodeGroups.Where(g => g.Name == "Chilled copy").Select(g => g.Id).SingleAsync();
        Assert.All(await db.BulkZonePostcodes.Where(p => p.PostcodeGroupId == copyId).ToListAsync(),
            p => Assert.Equal(8, p.DepotId));
        Assert.NotNull(res);
    }

    // ─── K3: a rate save only ever touches the group's own row ─────────────

    [Fact]
    public async Task Saving_a_price_where_only_the_depot_default_exists_adds_a_row_and_leaves_the_default_alone()
    {
        // Acceptance 6. Repro: row 2381 became 999.99 and took group 62's id.
        var opts = Seed();
        await Pricing(opts).UpsertZoneRateAsync(new ZoneRateUpsertRequest
        { PostcodeGroupId = 62, Zone = 1, SpeedId = 136, Amount = 999.99m });

        await using var db = new DynamicDespatchDbContext(opts);
        var dflt = await db.BulkZoneRates.SingleAsync(r => r.Id == 2381);
        Assert.Equal(15.63m, dflt.Amount);
        Assert.Null(dflt.PostcodeGroupId);
        Assert.True(dflt.Active);
        var own = await db.BulkZoneRates.SingleAsync(r => r.PostcodeGroupId == 62);
        Assert.Equal(999.99m, own.Amount);
        Assert.Equal(8, own.DepotId);
    }

    [Fact]
    public async Task Another_group_on_the_same_depot_keeps_reading_the_default_after_a_save()
    {
        // Acceptance 7. Repro: group 27's cell disappeared from its grid and its
        // rating moved 15.63 -> 12.60.
        var opts = Seed();
        await Pricing(opts).UpsertZoneRateAsync(new ZoneRateUpsertRequest
        { PostcodeGroupId = 62, Zone = 1, SpeedId = 136, Amount = 999.99m });

        var other = await Pricing(opts).GetZoneRatesAsync(27);
        Assert.Equal(15.63m, other.Cells.Single(c => c.Zone == 1 && c.SpeedId == 136).Amount);
        var mine = await Pricing(opts).GetZoneRatesAsync(62);
        Assert.Equal(999.99m, mine.Cells.Single(c => c.Zone == 1 && c.SpeedId == 136).Amount);
    }

    [Fact]
    public async Task Every_save_puts_the_groups_own_rate_row_back_on_the_groups_depot()
    {
        var opts = Seed();
        await using (var pre = new DynamicDespatchDbContext(opts))
        {
            (await pre.BulkZoneRates.SingleAsync(r => r.Id == 5000)).DepotId = 4;
            await pre.SaveChangesAsync();
        }
        await Pricing(opts).UpsertZoneRateAsync(new ZoneRateUpsertRequest
        { PostcodeGroupId = 27, Zone = 2, SpeedId = 136, Amount = 60.00m });

        await using var db = new DynamicDespatchDbContext(opts);
        var row = await db.BulkZoneRates.SingleAsync(r => r.Id == 5000);
        Assert.Equal(60.00m, row.Amount);
        Assert.Equal(8, row.DepotId);
    }

    [Fact]
    public async Task Clearing_a_client_price_never_retires_a_depot_wide_client_row()
    {
        // A depot-wide client row is shared by every group on the depot.
        // Clearing it from one group's screen used to switch it off for all.
        var opts = Seed();
        await using (var pre = new DynamicDespatchDbContext(opts))
        {
            pre.BulkZoneRates.Add(new BulkZoneRate { Id = 7000, DepotId = 8, Zone = 1, SpeedId = 136, ClientId = 34431, Amount = 9.95m, Active = true });
            await pre.SaveChangesAsync();
        }
        // Review N1: and it says so (a 400 via PricingController.Wrap) rather
        // than reporting a clear that did not happen.
        await Assert.ThrowsAsync<InvalidOperationException>(() => Pricing(opts).UpsertZoneRateAsync(new ZoneRateUpsertRequest
        { PostcodeGroupId = 62, Zone = 1, SpeedId = 136, ClientId = 34431, Amount = null }));

        await using var db = new DynamicDespatchDbContext(opts);
        Assert.True((await db.BulkZoneRates.SingleAsync(r => r.Id == 7000)).Active);
    }
}
