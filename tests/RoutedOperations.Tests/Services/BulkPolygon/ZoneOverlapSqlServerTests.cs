using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.BulkPolygon;
using RoutedOperations.Core.Application.Services.BulkPolygon;
using RoutedOperations.Core.Domain;

namespace RoutedOperations.Tests.Services.BulkPolygon;

/// <summary>
/// Shared-border spec 3.1 / section 5: "Add to zone" refuses a shape only when
/// it shares AREA with a shape in a different zone of the same group, not when
/// the two merely touch. Snap-to-boundary deliberately puts a new shape's
/// vertices on its neighbour's edge, so a touch test refused every snapped
/// neighbour (Marcus, 9 Dec 2026: Tirau corridors could not be Zone 5 and 6).
///
/// The geometry test runs in SQL Server, so these drive the real
/// CreateAsync + AddToZoneAsync against a real database inside a transaction
/// that is always rolled back.
///
/// Opt-in and skipped by default (CI has no SQL Server). LOCAL databases only:
///   RO_SQLSERVER_TEST_CONN  e.g. Server=localhost\MSSQL;Database=Despatch_Urgent_Staging;Trusted_Connection=True;TrustServerCertificate=True
/// </summary>
[Collection(LocalSqlServerZoneTests.CollectionName)]
public class ZoneOverlapSqlServerTests
{
    // Base square near Tirau: about 1112 m (N-S) x 878 m (E-W), about 97.6 ha.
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

    private static CreateBulkPolygonRequest Box(string name, double south, double north, double west, double east) => new(
        name, (decimal)((south + north) / 2), (decimal)((west + east) / 2),
        [
            // Counter-clockwise in (lng, lat), the outer-ring winding the WKT builder expects.
            new PolygonPointDto(0, 0, south, west),
            new PolygonPointDto(0, 1, south, east),
            new PolygonPointDto(0, 2, north, east),
            new PolygonPointDto(0, 3, north, west)
        ],
        Apps: []);

    /// <summary>
    /// Creates A and B, puts A in zone 1 of a group with no other shapes, then
    /// tries B in <paramref name="zoneB"/>. Returns null when accepted, or the
    /// refusal message. Everything is rolled back.
    /// </summary>
    private static async Task<(string? Error, string GroupName)> PlaceAsync(
        CreateBulkPolygonRequest a, CreateBulkPolygonRequest b, int zoneB)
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
            try
            {
                var placed = await svc.AddToZoneAsync(pb.PolygonId, group.Id, zoneB, "polyborder-test");
                Assert.Equal(zoneB, placed.Zone);
                return (null, group.Name);
            }
            catch (InvalidOperationException ex)
            {
                return (ex.Message, group.Name);
            }
        }
        finally
        {
            await tx.RollbackAsync(TestContext.Current.CancellationToken);
        }
    }

    [Fact]
    public async Task T1_squares_sharing_a_full_edge_can_be_in_different_zones()
    {
        var (error, _) = await PlaceAsync(Box("A", S, N, W, E), Box("B", S, N, E, E + 0.01), 2);
        Assert.Null(error);
    }

    [Fact]
    public async Task T2_squares_sharing_only_a_corner_can_be_in_different_zones()
    {
        var (error, _) = await PlaceAsync(Box("A", S, N, W, E), Box("B", N, N + 0.01, E, E + 0.01), 2);
        Assert.Null(error);
    }

    [Fact]
    public async Task T3_square_snapped_onto_the_middle_of_a_neighbours_edge_can_be_in_a_different_zone()
    {
        // B's west edge lies on the middle third of A's east edge (a T-junction).
        var (error, _) = await PlaceAsync(Box("A", S, N, W, E), Box("B", -37.897, -37.893, E, E + 0.01), 2);
        Assert.Null(error);
    }

    [Fact]
    public async Task T4_overlap_of_ten_percent_is_refused_naming_the_shape_its_zone_and_the_area()
    {
        // B shifted 0.001 deg west over A: 10% of either square, about 9.8 ha.
        var (error, group) = await PlaceAsync(
            Box("Cambridge to Tirau Corridor", S, N, W, E),
            Box("Tirua to Putaruru Corridor", S, N, E - 0.001, E + 0.009), 5);

        Assert.NotNull(error);
        Assert.Equal(
            $"\"Tirua to Putaruru Corridor\" overlaps \"Cambridge to Tirau Corridor\" (Zone 1 of {group}) "
            + "by about 9.8 ha. Shapes in different zones can touch but not overlap. "
            + "Reshape one of them, or put both in the same zone.",
            error);
    }

    [Fact]
    public async Task T4b_overlap_under_a_hectare_is_given_in_square_metres()
    {
        // Two ~56 m x 44 m squares overlapping by 40%: about 980 m2, both limits exceeded.
        var (error, _) = await PlaceAsync(
            Box("A", S, S + 0.0005, W, W + 0.0005),
            Box("B", S, S + 0.0005, W + 0.0003, W + 0.0008), 2);

        Assert.NotNull(error);
        Assert.Contains("by about 980 m²", error);
    }

    [Fact]
    public async Task T5a_sliver_under_500_m2_is_allowed()
    {
        // B overlaps A by a 0.26 m strip along 1112 m: about 290 m2.
        var (error, _) = await PlaceAsync(Box("A", S, N, W, E), Box("B", S, N, E - 0.000003, E + 0.01), 2);
        Assert.Null(error);
    }

    [Fact]
    public async Task T5b_sliver_over_500_m2_but_under_half_a_percent_is_allowed()
    {
        // A 1.76 m strip along 1112 m: about 1960 m2, but only 0.2% of a 97.6 ha square.
        var (error, _) = await PlaceAsync(Box("A", S, N, W, E), Box("B", S, N, E - 0.00002, E + 0.01), 2);
        Assert.Null(error);
    }

    [Fact]
    public async Task T5c_overlap_over_half_a_percent_but_under_500_m2_is_allowed()
    {
        // Two ~22 m x 18 m squares overlapping by half: about 195 m2 but 50%.
        var (error, _) = await PlaceAsync(
            Box("A", S, S + 0.0002, W, W + 0.0002),
            Box("B", S, S + 0.0002, W + 0.0001, W + 0.0003), 2);
        Assert.Null(error);
    }

    [Fact]
    public async Task T6_overlapping_shapes_in_the_same_zone_are_allowed()
    {
        var (error, _) = await PlaceAsync(Box("A", S, N, W, E), Box("B", S, N, E - 0.001, E + 0.009), 1);
        Assert.Null(error);
    }

    // ─── Review C3: snapping onto a long edge must follow the geodesic ───
    //
    // SQL Server geography draws every edge as a great-circle arc. A 40 km
    // east-west edge at lat -38 bows about 24.4 m towards the pole between its
    // ends, so a vertex snapped onto the straight lng/lat line lands up to
    // 24.4 m north of the real edge. 17 such vertices make a ~65 ha sliver.
    //
    // The neighbour is a triangle whose only 40 km edge is its south side,
    // (-38, 175.5) to (-38, 175.95598929754675). The new shape lies south of
    // it; its north edge has 19 vertices: both ends of that edge plus 17
    // points at t = i/18 along it.
    //
    // The snapped points are HARD-CODED, generated by the client's
    // closestPointOnGreatCircle (RoutedOperations.Client/src/lib/polygonOps.ts)
    // for the planar points (-38, lng) at t = i/18. The planar points are
    // what the old planar closestPointOnSegment returned for the same input
    // (each already lies on the straight line, so its planar foot is itself).
    // Each row is (planarLng, snappedLat, snappedLng).
    private const double EdgeLat = -38.0, EdgeWest = 175.5, EdgeEast = 175.95598929754675;

    private static readonly (double PlanarLng, double Lat, double Lng)[] SnappedEdge =
    [
        (175.5253327387526, -38.000046188598475, 175.52533261110972),
        (175.5506654775052, -38.00008694331375, 175.55066526726958),
        (175.5759982162578, -38.00012226411975, 175.5759979628485),
        (175.60133095501038, -38.00015215099385, 175.6013306922153),
        (175.626663693763, -38.00017660391693, 175.6266634497388),
        (175.65199643251557, -38.00019562287333, 175.65199622978767),
        (175.67732917126818, -38.0002092078509, 175.67732902673063),
        (175.70266191002077, -38.0002173588409, 175.7026618349363),
        (175.72799464877338, -38.00022007583815, 175.72799464877338),
        (175.75332738752599, -38.00021735884091, 175.75332746261046),
        (175.77866012627857, -38.000209207850894, 175.77866027081615),
        (175.80399286503118, -38.000195622873335, 175.80399306775908),
        (175.82932560378376, -38.00017660391692, 175.82932584780795),
        (175.85465834253637, -38.00015215099385, 175.85465860533145),
        (175.87999108128895, -38.00012226411974, 175.87999133469825),
        (175.90532382004156, -38.000086943313754, 175.90532403027717),
        (175.93065655879414, -38.000046188598475, 175.93065668643703),
    ];

    private static CreateBulkPolygonRequest Neighbour40Km() => new(
        "40 km neighbour", (decimal)(EdgeLat + 0.0033), (decimal)((EdgeWest + EdgeEast) / 2),
        [
            new PolygonPointDto(0, 0, EdgeLat, EdgeWest),
            new PolygonPointDto(0, 1, EdgeLat, EdgeEast),
            new PolygonPointDto(0, 2, EdgeLat + 0.01, (EdgeWest + EdgeEast) / 2),
        ],
        Apps: []);

    /// <summary>The shape south of the neighbour: south side at lat -38.01,
    /// north side = the 19-vertex edge, walked east to west so the ring stays
    /// counter-clockwise.</summary>
    private static CreateBulkPolygonRequest SouthShape(bool geodesic)
    {
        var points = new List<PolygonPointDto>
        {
            new(0, 0, EdgeLat - 0.01, EdgeWest),
            new(0, 1, EdgeLat - 0.01, EdgeEast),
            new(0, 2, EdgeLat, EdgeEast),
        };
        foreach (var v in SnappedEdge.Reverse())
        {
            points.Add(geodesic
                ? new PolygonPointDto(0, points.Count, v.Lat, v.Lng)
                : new PolygonPointDto(0, points.Count, EdgeLat, v.PlanarLng));
        }
        points.Add(new PolygonPointDto(0, points.Count, EdgeLat, EdgeWest));
        return new CreateBulkPolygonRequest(
            geodesic ? "Snapped on the arc" : "Snapped on the straight line",
            (decimal)(EdgeLat - 0.005), (decimal)((EdgeWest + EdgeEast) / 2), points, Apps: []);
    }

    [Fact]
    public async Task T7a_shape_snapped_onto_a_40_km_edge_along_the_great_circle_can_be_in_a_different_zone()
    {
        var shape = SouthShape(geodesic: true);
        Assert.Equal(19, shape.Points.Count(p => p.Lat > EdgeLat - 0.001));

        var (error, _) = await PlaceAsync(Neighbour40Km(), shape, 2);
        Assert.Null(error);
    }

    [Fact]
    public async Task T7b_the_same_shape_snapped_onto_the_straight_lng_lat_line_is_refused()
    {
        // Pins WHY the client snap is geodesic: planar points on this edge
        // make a sliver far above both limits (500 m² and 0.5%).
        var (error, _) = await PlaceAsync(Neighbour40Km(), SouthShape(geodesic: false), 2);
        Assert.NotNull(error);
        Assert.Contains("\"Snapped on the straight line\" overlaps \"40 km neighbour\"", error);
    }
}
