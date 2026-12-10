using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.BulkPolygon;
using RoutedOperations.Core.Application.Services.BulkPolygon;
using RoutedOperations.Core.Domain;

namespace RoutedOperations.Tests.Services.BulkPolygon;

/// <summary>
/// Reshape must apply the same zone-overlap rule as "Add to zone" (Kevin,
/// 10 Dec 2026, fix round 4 R1). Otherwise a shape that was placed legally can
/// be dragged across a neighbour in a different zone of the same group, and
/// one address then prices as two zones, which is exactly what AddToZone
/// refuses. Touching stays legal, and a shape in no zone group is not checked
/// at all (there is nothing it could contradict).
///
/// Same opt-in local SQL Server harness as <see cref="ZoneOverlapSqlServerTests"/>;
/// everything runs inside a transaction that is rolled back.
/// </summary>
[Collection(LocalSqlServerZoneTests.CollectionName)]
public class ZoneOverlapReshapeSqlServerTests
{
    // Same base square near Tirau as ZoneOverlapSqlServerTests (about 97.6 ha).
    private const double S = -37.90, N = -37.89, W = 175.47, E = 175.48;

    private static string Conn()
    {
        var conn = Environment.GetEnvironmentVariable("RO_SQLSERVER_TEST_CONN");
        if (string.IsNullOrWhiteSpace(conn))
        {
            Assert.Skip("RO_SQLSERVER_TEST_CONN is not set; this test needs a local SQL Server.");
        }

        var server = new Microsoft.Data.SqlClient.SqlConnectionStringBuilder(conn).DataSource;
        if (!server.StartsWith("localhost", StringComparison.OrdinalIgnoreCase)
            && !server.StartsWith("(local)", StringComparison.OrdinalIgnoreCase)
            && !server.StartsWith(".", StringComparison.Ordinal))
        {
            throw new InvalidOperationException($"Refusing to run against non-local server '{server}'.");
        }

        return conn!;
    }

    private static List<PolygonPointDto> Ring(double south, double north, double west, double east) =>
    [
        new PolygonPointDto(0, 0, south, west),
        new PolygonPointDto(0, 1, south, east),
        new PolygonPointDto(0, 2, north, east),
        new PolygonPointDto(0, 3, north, west)
    ];

    private static CreateBulkPolygonRequest Box(string name, double south, double north, double west, double east) => new(
        name, (decimal)((south + north) / 2), (decimal)((west + east) / 2),
        Ring(south, north, west, east), Apps: []);

    private static UpdateBulkPolygonShapeRequest Shape(double south, double north, double west, double east) => new(
        (decimal)((south + north) / 2), (decimal)((west + east) / 2), Ring(south, north, west, east));

    /// <summary>Everything a reshape writes for one polygon, as one comparable string.</summary>
    private static async Task<string> SnapshotAsync(DynamicDespatchDbContext db, int polygonId)
    {
        var rows = await db.Database.SqlQueryRaw<string>(
                """
                SELECT CONCAT(
                    p.GeographyData.STAsText(), '|', p.CentroidLatitude, '|', p.CentroidLongitude, '|',
                    CONVERT(varchar(30), p.LastModifiedUtc, 126), '|', p.UpdatedBy, '|', p.PartiallyIncludedZips, '|',
                    (SELECT STRING_AGG(CONCAT(pt.RingIndex, ':', pt.OrderIndex, ':', pt.Lat, ':', pt.Lng), ';')
                            WITHIN GROUP (ORDER BY pt.RingIndex, pt.OrderIndex)
                       FROM dbo.tblBulkRunPolygonPoint pt WHERE pt.PolygonId = p.PolygonId), '|',
                    (SELECT STRING_AGG(CONCAT(z.Zip, ':', z.IsFull, ':', z.OverlapPct), ';')
                            WITHIN GROUP (ORDER BY z.Zip)
                       FROM dbo.BulkRunPolygonZip z WHERE z.PolygonId = p.PolygonId)) AS Value
                FROM dbo.tblBulkRunPolygon p WHERE p.PolygonId = {0}
                """, polygonId)
            .ToListAsync(TestContext.Current.CancellationToken);
        return Assert.Single(rows);
    }

    /// <summary>
    /// Creates A and B, puts A in zone 1 of a group with no other shapes and,
    /// when <paramref name="zoneB"/> is set, B in that zone. Then reshapes B to
    /// <paramref name="newB"/>. Returns null when the reshape was accepted, or
    /// the refusal message, plus B's snapshot before and after. Rolled back.
    /// </summary>
    private static async Task<(string? Error, string GroupName, string Before, string After)> ReshapeAsync(
        CreateBulkPolygonRequest a, CreateBulkPolygonRequest b, int? zoneB, UpdateBulkPolygonShapeRequest newB)
    {
        var conn = Conn();
        await using var db = new DynamicDespatchDbContext(
            new DbContextOptionsBuilder<DespatchContext>().UseSqlServer(conn).Options);

        var group = await db.BulkZonePostcodeGroups.AsNoTracking()
            .Where(g => !db.BulkZonePolygons.Any(z => z.PostcodeGroupId == g.Id))
            .OrderBy(g => g.Id)
            .FirstOrDefaultAsync(TestContext.Current.CancellationToken);
        if (group == null)
        {
            Assert.Skip("No zone group without shapes in this database.");
        }

        var factory = Substitute.For<IDbContextFactory<DynamicDespatchDbContext>>();
        factory.CreateDbContextAsync(Arg.Any<CancellationToken>()).Returns(Task.FromResult(db));
        factory.CreateDbContext().Returns(db);
        var svc = new BulkPolygonService(factory, Substitute.For<IHttpContextAccessor>());

        await using var tx = await db.Database.BeginTransactionAsync(TestContext.Current.CancellationToken);
        try
        {
            var pa = await svc.CreateAsync(a);
            var pb = await svc.CreateAsync(b);
            await svc.AddToZoneAsync(pa.PolygonId, group!.Id, 1, "polyborder-test");
            if (zoneB is int z)
            {
                await svc.AddToZoneAsync(pb.PolygonId, group.Id, z, "polyborder-test");
            }

            var before = await SnapshotAsync(db, pb.PolygonId);
            string? error = null;
            try
            {
                var updated = await svc.UpdateShapeAsync(pb.PolygonId, newB);
                Assert.NotNull(updated);
            }
            catch (InvalidOperationException ex)
            {
                error = ex.Message;
            }

            var after = await SnapshotAsync(db, pb.PolygonId);
            return (error, group.Name, before, after);
        }
        finally
        {
            await tx.RollbackAsync(TestContext.Current.CancellationToken);
        }
    }

    [Fact]
    public async Task Reshape_to_touch_a_shape_in_another_zone_is_accepted()
    {
        // B starts 0.005 deg east of A, then is reshaped so its west edge is A's east edge.
        var (error, _, before, after) = await ReshapeAsync(
            Box("A", S, N, W, E), Box("B", S, N, E + 0.005, E + 0.015), 2, Shape(S, N, E, E + 0.01));

        Assert.Null(error);
        Assert.NotEqual(before, after);
    }

    [Fact]
    public async Task Reshape_to_overlap_a_shape_in_another_zone_is_refused_and_changes_nothing()
    {
        // B starts touching A, then is dragged 0.001 deg west over it: 10% of either square, about 9.8 ha.
        var (error, group, before, after) = await ReshapeAsync(
            Box("Cambridge to Tirau Corridor", S, N, W, E),
            Box("Tirua to Putaruru Corridor", S, N, E, E + 0.01), 5,
            Shape(S, N, E - 0.001, E + 0.009));

        Assert.Equal(
            $"\"Tirua to Putaruru Corridor\" overlaps \"Cambridge to Tirau Corridor\" (Zone 1 of {group}) "
            + "by about 9.8 ha. Shapes in different zones can touch but not overlap. "
            + "Reshape one of them, or put both in the same zone.",
            error);
        Assert.Equal(before, after);
    }

    [Fact]
    public async Task Reshape_of_a_shape_in_no_zone_group_is_not_checked()
    {
        // B is in no zone group, so overlapping A's zone 1 shape is still a plain reshape.
        var (error, _, before, after) = await ReshapeAsync(
            Box("A", S, N, W, E), Box("B", S, N, E, E + 0.01), null, Shape(S, N, E - 0.001, E + 0.009));

        Assert.Null(error);
        Assert.NotEqual(before, after);
    }
}
