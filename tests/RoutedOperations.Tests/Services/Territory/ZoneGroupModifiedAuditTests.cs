using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.Territory;
using RoutedOperations.Core.Application.Services.BulkPolygon;
using RoutedOperations.Core.Application.Services.Territory;
using RoutedOperations.Core.Domain;
using RoutedOperations.Core.Domain.Despatch;

namespace RoutedOperations.Tests.Services.Territory;

/// <summary>
/// Part F (migration 20261230120000): who last changed a zone group. The
/// screens show "Changed by &lt;name&gt;" from BulkZonePostcodeGroup.ModifiedBy,
/// so each rule below is something an operator would otherwise misread:
///
///   * Every write to the group or its members stamps the signed-in
///     ContactID, so the line names whoever last changed what the group
///     serves, not just whoever last renamed it.
///   * A move between groups stamps BOTH groups: one lost a member, one
///     gained it.
///   * A duplicate stamps only the copy. The source was read, not changed.
///   * A save that sends back the same values does not stamp, or opening and
///     closing a group would claim the change from the real author.
///   * No ContactID (a service call) saves normally and leaves both columns
///     as they were, rather than writing a made-up user.
///
/// SQLite so the group-write transaction is real. Polygon placement
/// (BulkPolygonService.AddToZoneAsync) runs a geography query first and is
/// only covered here on its no-op path; its stamp call is the same helper.
/// </summary>
public class ZoneGroupModifiedAuditTests
{
    private const int Ann = 501;   // "Ann Smith"
    private const int Bob = 502;   // blank names, UserName "bob.u"
    private static readonly DateTime Old = new(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc);

    private static IHttpContextAccessor Accessor(string country, string contactId)
    {
        var claims = new List<Claim>
        {
            new("CountryCode", country),
            new(ClaimTypes.Email, "kevin@urgent.co.nz")
        };
        if (contactId != null)
        {
            claims.Add(new Claim("ContactID", contactId));
        }

        var accessor = Substitute.For<IHttpContextAccessor>();
        accessor.HttpContext.Returns(new DefaultHttpContext
        {
            User = new ClaimsPrincipal(new ClaimsIdentity(claims))
        });
        return accessor;
    }

    private static TerritoryService Svc(DbContextOptions<DespatchContext> opts, string country = "NZ", string contactId = "501") =>
        new(CockpitTestHarness.Factory(opts), Accessor(country, contactId));

    /// <summary>
    /// Group 1 "Alpha" last changed by Bob on 1 Jan; group 2 "Beta" never
    /// stamped. NZ postcodes 3110 in group 1 and 3200 in group 2. US group 7
    /// holds ZIP 64030; group 8 is empty.
    /// </summary>
    private static (DbContextOptions<DespatchContext>, System.Data.Common.DbConnection) Seed()
    {
        var (opts, conn) = CockpitTestHarness.NewSqliteOptions();
        using var db = CockpitTestHarness.Context(opts);
        db.TucClientContacts.AddRange(
            new TucClientContact { UcctId = Ann, UcctFirstname = "Ann", UcctSurname = "Smith", UcctEmail = "ann@urgent.co.nz", UserName = "ann.s", Active = true },
            new TucClientContact { UcctId = Bob, UcctFirstname = " ", UcctSurname = "", UcctEmail = "bob@urgent.co.nz", UserName = "bob.u", Active = true });
        db.BulkZonePostcodeGroups.AddRange(
            new BulkZonePostcodeGroup { Id = 1, Name = "Alpha", DepotId = 4, ModifiedBy = Bob, ModifiedDate = Old },
            new BulkZonePostcodeGroup { Id = 2, Name = "Beta", DepotId = 4 },
            new BulkZonePostcodeGroup { Id = 7, Name = "KC coverage", DepotId = 29, ModifiedBy = Bob, ModifiedDate = Old },
            new BulkZonePostcodeGroup { Id = 8, Name = "KC spare", DepotId = 29 });
        db.BulkZonePostcodes.AddRange(
            new BulkZonePostcode { Id = 1, PostcodeGroupId = 1, PostCode = 3110, Zone = 1, Name = "Tauranga", DepotId = 4, Created = Old },
            new BulkZonePostcode { Id = 2, PostcodeGroupId = 2, PostCode = 3200, Zone = 1, Name = "Mount Maunganui", DepotId = 4, Created = Old });
        db.ZoneNames.Add(new ZoneName { ZoneNameId = 1, ZoneName1 = "KC Mon+Thu", LocationId = 29 });
        db.ZoneZips.Add(new ZoneZip { ZoneZipId = 1, Zip = "64030", ZoneNumber = 1, ZoneNameId = 1, ZoneZipGroupId = 7, ApplyCongestion = false });
        db.SaveChanges();
        return (opts, conn);
    }

    private static BulkZonePostcodeGroup Group(DbContextOptions<DespatchContext> opts, int id)
    {
        using var db = CockpitTestHarness.Context(opts);
        return db.BulkZonePostcodeGroups.AsNoTracking().Single(g => g.Id == id);
    }

    private static void AssertStampedBy(BulkZonePostcodeGroup g, int contactId)
    {
        Assert.Equal(contactId, g.ModifiedBy);
        Assert.NotNull(g.ModifiedDate);
        Assert.True(g.ModifiedDate > Old, $"ModifiedDate {g.ModifiedDate:o} should be now, not the seeded value");
    }

    /// <summary>Group 1 still shows Bob's 1 Jan change.</summary>
    private static void AssertUntouched(BulkZonePostcodeGroup g, int? by = Bob, DateTime? at = null)
    {
        Assert.Equal(by, g.ModifiedBy);
        Assert.Equal(by == null ? null : at ?? Old, g.ModifiedDate);
    }

    private static NzPostcodeUpsertRequest Nz(int postCode, int group, string name, int zone = 1) =>
        new() { PostCode = postCode, Zone = zone, DepotId = 4, PostcodeGroupId = group, Name = name };

    private static UsZipZoneUpsertRequest Us(string zip, int group) =>
        new() { Zip = zip, ZoneNumber = 1, ZoneNameId = 1, ZoneZipGroupId = group, ApplyCongestion = false };

    // ─── THE GROUP ITSELF ──────────────────────────────────────────────────

    [Fact]
    public async Task Creating_a_group_records_who_created_it_and_counts_as_the_first_change()
    {
        var (opts, conn) = Seed();
        await using var _ = conn;

        var dto = await Svc(opts).CreatePostcodeGroupAsync(new PostcodeGroupUpsertRequest { Name = "Gamma", DepotId = 4 });

        var g = Group(opts, dto.Id);
        Assert.Equal(Ann, g.CreatedBy);
        Assert.NotNull(g.CreatedDate);
        AssertStampedBy(g, Ann);
        Assert.Equal("Ann Smith", dto.ModifiedByName);
    }

    [Fact]
    public async Task Creating_a_group_without_a_ContactID_saves_with_no_author()
    {
        var (opts, conn) = Seed();
        await using var _ = conn;

        var dto = await Svc(opts, contactId: null).CreatePostcodeGroupAsync(new PostcodeGroupUpsertRequest { Name = "Gamma", DepotId = 4 });

        var g = Group(opts, dto.Id);
        Assert.Null(g.CreatedBy);
        Assert.Null(g.ModifiedBy);
        Assert.Null(g.ModifiedDate);
        Assert.Null(dto.ModifiedByName);
    }

    [Fact]
    public async Task Renaming_a_group_stamps_it()
    {
        var (opts, conn) = Seed();
        await using var _ = conn;

        var dto = await Svc(opts).UpdatePostcodeGroupAsync(1, new PostcodeGroupUpsertRequest { Name = "Alpha 2", DepotId = 4 });

        AssertStampedBy(Group(opts, 1), Ann);
        Assert.Equal(Ann, dto.ModifiedBy);
        Assert.Equal("Ann Smith", dto.ModifiedByName);
    }

    [Fact]
    public async Task Saving_a_group_unchanged_keeps_the_real_author()
    {
        var (opts, conn) = Seed();
        await using var _ = conn;

        await Svc(opts).UpdatePostcodeGroupAsync(1, new PostcodeGroupUpsertRequest { Name = "Alpha", DepotId = 4 });

        AssertUntouched(Group(opts, 1));
    }

    [Fact]
    public async Task Duplicating_stamps_only_the_copy()
    {
        var (opts, conn) = Seed();
        await using var _ = conn;

        var result = await Svc(opts).DuplicatePostcodeGroupAsync(1, new PostcodeGroupDuplicateRequest { Name = "Alpha copy" });

        var copy = Group(opts, result.Group.Id);
        Assert.Equal(Ann, copy.CreatedBy);
        AssertStampedBy(copy, Ann);
        AssertUntouched(Group(opts, 1));
    }

    // ─── NZ POSTCODES ──────────────────────────────────────────────────────

    [Fact]
    public async Task Adding_editing_and_deleting_a_postcode_stamps_its_group()
    {
        var (opts, conn) = Seed();
        await using var _ = conn;

        var added = await Svc(opts, contactId: "502").CreateNzPostcodeAsync(Nz(3112, 2, "Bethlehem"));
        AssertStampedBy(Group(opts, 2), Bob);

        var (opts2, conn2) = Seed();
        await using var __ = conn2;
        await Svc(opts2).UpdateNzPostcodeAsync(1, Nz(3110, 1, "Tauranga", zone: 2));
        AssertStampedBy(Group(opts2, 1), Ann);

        var (opts3, conn3) = Seed();
        await using var ___ = conn3;
        await Svc(opts3).DeleteNzPostcodeAsync(1);
        AssertStampedBy(Group(opts3, 1), Ann);

        Assert.True(added.Id > 0);
    }

    [Fact]
    public async Task Moving_a_postcode_to_another_group_stamps_both_groups()
    {
        var (opts, conn) = Seed();
        await using var _ = conn;

        await Svc(opts).UpdateNzPostcodeAsync(1, Nz(3110, 2, "Tauranga"));

        AssertStampedBy(Group(opts, 1), Ann);
        AssertStampedBy(Group(opts, 2), Ann);
    }

    [Fact]
    public async Task Saving_a_postcode_unchanged_does_not_stamp()
    {
        var (opts, conn) = Seed();
        await using var _ = conn;

        await Svc(opts).UpdateNzPostcodeAsync(1, Nz(3110, 1, "Tauranga"));

        AssertUntouched(Group(opts, 1));
    }

    [Fact]
    public async Task Pasting_postcodes_stamps_the_group_only_when_something_was_added()
    {
        var (opts, conn) = Seed();
        await using var _ = conn;

        await Svc(opts).PasteNzPostcodesAsync(1, 1, new NzPostcodePasteRequest { Postcodes = ["3110"] });
        AssertUntouched(Group(opts, 1));

        await Svc(opts).PasteNzPostcodesAsync(1, 1, new NzPostcodePasteRequest { Postcodes = ["3112"] });
        AssertStampedBy(Group(opts, 1), Ann);
    }

    [Fact]
    public async Task Applying_an_import_stamps_the_group()
    {
        var (opts, conn) = Seed();
        await using var _ = conn;
        var svc = Svc(opts);
        var csv = "﻿Zone,Postcode,Suburb\r\n2,3110,Tauranga";

        var preview = await svc.PreviewZoneGroupImportAsync(1, new ZoneGroupImportRequest { Csv = csv });
        await svc.ApplyZoneGroupImportAsync(1, new ZoneGroupImportRequest { Csv = csv, Token = preview.Token });

        AssertStampedBy(Group(opts, 1), Ann);
    }

    // ─── US ZIPS ───────────────────────────────────────────────────────────

    [Fact]
    public async Task Us_adding_editing_and_deleting_a_zip_stamps_its_group()
    {
        var (opts, conn) = Seed();
        await using var _ = conn;
        await Svc(opts, "US").CreateUsZipZoneAsync(Us("64031", 8));
        AssertStampedBy(Group(opts, 8), Ann);

        var (opts2, conn2) = Seed();
        await using var __ = conn2;
        await Svc(opts2, "US").UpdateUsZipZoneAsync(1, Us("64040", 7));
        AssertStampedBy(Group(opts2, 7), Ann);

        var (opts3, conn3) = Seed();
        await using var ___ = conn3;
        await Svc(opts3, "US").DeleteUsZipZoneAsync(1);
        AssertStampedBy(Group(opts3, 7), Ann);
    }

    [Fact]
    public async Task Us_moving_a_zip_stamps_both_groups_and_an_unchanged_save_stamps_neither()
    {
        var (opts, conn) = Seed();
        await using var _ = conn;
        await Svc(opts, "US").UpdateUsZipZoneAsync(1, Us("64030", 7));
        AssertUntouched(Group(opts, 7));

        await Svc(opts, "US").UpdateUsZipZoneAsync(1, Us("64030", 8));
        AssertStampedBy(Group(opts, 7), Ann);
        AssertStampedBy(Group(opts, 8), Ann);
    }

    // ─── NO CONTACTID ──────────────────────────────────────────────────────

    [Theory]
    [InlineData(null)]
    [InlineData("abc")]
    [InlineData("0")]
    [InlineData("-1")]
    public async Task Member_writes_without_a_ContactID_save_and_leave_the_stamp_alone(string contactId)
    {
        var (opts, conn) = Seed();
        await using var _ = conn;
        var svc = Svc(opts, contactId: contactId);

        await svc.UpdatePostcodeGroupAsync(1, new PostcodeGroupUpsertRequest { Name = "Alpha 2", DepotId = 4 });
        await svc.CreateNzPostcodeAsync(Nz(3112, 1, "Bethlehem"));
        await svc.DeleteNzPostcodeAsync(1);

        var g = Group(opts, 1);
        Assert.Equal("Alpha 2", g.Name);
        AssertUntouched(g);
    }

    // ─── WHAT THE SCREENS READ ─────────────────────────────────────────────

    [Fact]
    public async Task The_group_list_carries_the_changer_and_their_name()
    {
        var (opts, conn) = Seed();
        await using var _ = conn;
        using (var db = CockpitTestHarness.Context(opts))
        {
            // A ContactID with no tucClientContact row: shown as "Changed".
            db.BulkZonePostcodeGroups.Add(new BulkZonePostcodeGroup { Id = 3, Name = "Orphan", DepotId = 4, ModifiedBy = 999, ModifiedDate = Old });
            db.SaveChanges();
        }

        var list = await Svc(opts).GetPostcodeGroupsAsync();

        var alpha = list.Single(g => g.Id == 1);
        Assert.Equal(Bob, alpha.ModifiedBy);
        Assert.Equal("bob.u", alpha.ModifiedByName);
        Assert.Equal(DateTimeKind.Utc, alpha.ModifiedDate!.Value.Kind);
        var beta = list.Single(g => g.Id == 2);
        Assert.Null(beta.ModifiedBy);
        Assert.Null(beta.ModifiedDate);
        Assert.Null(beta.ModifiedByName);
        var orphan = list.Single(g => g.Id == 3);
        Assert.Equal(999, orphan.ModifiedBy);
        Assert.Null(orphan.ModifiedByName);
    }

    // ─── POLYGONS ──────────────────────────────────────────────────────────

    private static (BulkPolygonService Svc, DbContextOptions<DespatchContext> Opts) PolygonSvc(string contactId)
    {
        var opts = CockpitTestHarness.NewInMemoryOptions();
        using (var db = CockpitTestHarness.Context(opts))
        {
            db.BulkZonePostcodeGroups.Add(new BulkZonePostcodeGroup { Id = 1, Name = "Alpha", DepotId = 4, ModifiedBy = Bob, ModifiedDate = Old });
            db.BulkRunPolygons.Add(new BulkRunPolygon { PolygonId = 1, Name = "MC1", Active = true, CreatedUtc = Old, CreatedBy = "s" });
            db.BulkZonePolygons.Add(new BulkZonePolygon { Id = 10, PolygonId = 1, PostcodeGroupId = 1, Zone = 1, Active = true, CreatedUtc = Old, CreatedBy = "s" });
            db.SaveChanges();
        }

        return (new BulkPolygonService(CockpitTestHarness.Factory(opts), Accessor("NZ", contactId)), opts);
    }

    [Fact]
    public async Task Removing_a_shape_from_a_zone_stamps_the_group()
    {
        var (svc, opts) = PolygonSvc("501");

        Assert.True(await svc.RemoveFromZoneAsync(10));

        AssertStampedBy(Group(opts, 1), Ann);
    }

    [Fact]
    public async Task Removing_a_shape_without_a_ContactID_leaves_the_stamp_alone()
    {
        var (svc, opts) = PolygonSvc(null);

        Assert.True(await svc.RemoveFromZoneAsync(10));

        AssertUntouched(Group(opts, 1));
    }

    [Fact]
    public async Task Placing_a_shape_where_it_already_is_does_not_stamp()
    {
        var (svc, opts) = PolygonSvc("501");

        await svc.AddToZoneAsync(1, 1, 1, "test");

        AssertUntouched(Group(opts, 1));
    }
}
