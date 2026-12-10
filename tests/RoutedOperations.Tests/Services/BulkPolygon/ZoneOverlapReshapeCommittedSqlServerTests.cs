using Microsoft.AspNetCore.Http;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.BulkPolygon;
using RoutedOperations.Core.Application.Services.BulkPolygon;
using RoutedOperations.Core.Domain;

namespace RoutedOperations.Tests.Services.BulkPolygon;

/// <summary>
/// Production-path tests of the reshape zone-overlap check. The builder's
/// ZoneOverlapReshapeSqlServerTests run every reshape inside the test's own
/// transaction, so they only exercise the SAVEPOINT branch of UpdateShapeAsync.
/// Production (the controller) has no outer transaction and takes the OWN
/// transaction branch. These tests drive that branch with committed fixtures and
/// delete them in a finally block, then read the rows back on a SECOND
/// connection so "unchanged" means unchanged for other sessions too.
/// Also: cross-group and same-zone reshapes stay legal, and two concurrent
/// reshapes that are each legal alone but overlap together are never both
/// accepted.
/// </summary>
[Collection(LocalSqlServerZoneTests.CollectionName)]
public class ZoneOverlapReshapeCommittedSqlServerTests
{
    private const double S = -37.90, N = -37.89, W = 175.47, E = 175.48;

    private static string Conn()
    {
        var conn = Environment.GetEnvironmentVariable("RO_SQLSERVER_TEST_CONN");
        if (string.IsNullOrWhiteSpace(conn))
        {
            Assert.Skip("RO_SQLSERVER_TEST_CONN is not set; this test needs a local SQL Server.");
        }

        // These fixtures are COMMITTED (then deleted) and one test provokes a deadlock on
        // purpose, so running them in the normal parallel suite makes other SQL classes
        // (ZoneGroupDepot, AutoTag) deadlock. Opt in explicitly and run this class alone.
        if (Environment.GetEnvironmentVariable("RO_SQL_COMMITTED_FIXTURES") != "1")
        {
            Assert.Skip("Set RO_SQL_COMMITTED_FIXTURES=1 and run this class on its own.");
        }

        var server = new SqlConnectionStringBuilder(conn).DataSource;
        if (!server.StartsWith("localhost", StringComparison.OrdinalIgnoreCase)
            && !server.StartsWith("(local)", StringComparison.OrdinalIgnoreCase)
            && !server.StartsWith(".", StringComparison.Ordinal))
        {
            throw new InvalidOperationException($"Refusing to run against non-local server '{server}'.");
        }

        return conn!;
    }

    private static List<PolygonPointDto> Ring(double s, double n, double w, double e) =>
    [
        new PolygonPointDto(0, 0, s, w),
        new PolygonPointDto(0, 1, s, e),
        new PolygonPointDto(0, 2, n, e),
        new PolygonPointDto(0, 3, n, w)
    ];

    private static CreateBulkPolygonRequest Box(string name, double s, double n, double w, double e) => new(
        name, (decimal)((s + n) / 2), (decimal)((w + e) / 2), Ring(s, n, w, e), Apps: []);

    private static UpdateBulkPolygonShapeRequest Shape(double s, double n, double w, double e) => new(
        (decimal)((s + n) / 2), (decimal)((w + e) / 2), Ring(s, n, w, e));

    private static DynamicDespatchDbContext NewDb(string conn) =>
        new(new DbContextOptionsBuilder<DespatchContext>().UseSqlServer(conn).Options);

    private static BulkPolygonService Svc(DynamicDespatchDbContext db)
    {
        var factory = Substitute.For<IDbContextFactory<DynamicDespatchDbContext>>();
        factory.CreateDbContextAsync(Arg.Any<CancellationToken>()).Returns(Task.FromResult(db));
        factory.CreateDbContext().Returns(db);
        return new BulkPolygonService(factory, Substitute.For<IHttpContextAccessor>());
    }

    /// <summary>Read on a fresh connection (READ COMMITTED, short lock timeout so a
    /// leaked open transaction fails the test instead of hanging it).</summary>
    private static async Task<string> CommittedSnapshotAsync(string conn, int polygonId)
    {
        await using var c = new SqlConnection(conn);
        await c.OpenAsync(TestContext.Current.CancellationToken);
        await using var cmd = c.CreateCommand();
        cmd.CommandText =
            """
            SET LOCK_TIMEOUT 5000;
            SELECT CONCAT(p.GeographyData.STAsText(), '|', p.CentroidLatitude, '|', p.CentroidLongitude, '|',
                   CONVERT(varchar(30), p.LastModifiedUtc, 126), '|', p.UpdatedBy, '|', p.PartiallyIncludedZips, '|',
                   (SELECT STRING_AGG(CONCAT(pt.RingIndex, ':', pt.OrderIndex, ':', pt.Lat, ':', pt.Lng), ';')
                           WITHIN GROUP (ORDER BY pt.RingIndex, pt.OrderIndex)
                      FROM dbo.tblBulkRunPolygonPoint pt WHERE pt.PolygonId = p.PolygonId), '|',
                   (SELECT STRING_AGG(CONCAT(z.Zip, ':', z.IsFull, ':', z.OverlapPct), ';')
                           WITHIN GROUP (ORDER BY z.Zip)
                      FROM dbo.BulkRunPolygonZip z WHERE z.PolygonId = p.PolygonId))
            FROM dbo.tblBulkRunPolygon p WHERE p.PolygonId = @id
            """;
        cmd.Parameters.AddWithValue("@id", polygonId);
        return (string)(await cmd.ExecuteScalarAsync(TestContext.Current.CancellationToken))!;
    }

    private static async Task CleanupAsync(string conn, IEnumerable<int> ids)
    {
        var list = ids.ToList();
        if (list.Count == 0)
        {
            return;
        }

        await using var c = new SqlConnection(conn);
        await c.OpenAsync();
        await using var cmd = c.CreateCommand();
        var inList = string.Join(",", list);
        // Every other child FK cascades; BulkZonePolygon is NO ACTION.
        cmd.CommandText =
            $"DELETE FROM dbo.BulkZonePolygon WHERE PolygonId IN ({inList}); "
            + $"DELETE FROM dbo.tblBulkRunPolygon WHERE PolygonId IN ({inList});";
        await cmd.ExecuteNonQueryAsync();
    }

    private static async Task<int[]> EmptyGroupsAsync(DynamicDespatchDbContext db, int count)
    {
        var ids = await db.BulkZonePostcodeGroups.AsNoTracking()
            .Where(g => !db.BulkZonePolygons.Any(z => z.PostcodeGroupId == g.Id))
            .OrderBy(g => g.Id).Select(g => g.Id).Take(count)
            .ToArrayAsync(TestContext.Current.CancellationToken);
        if (ids.Length < count)
        {
            Assert.Skip($"Need {count} zone groups without shapes.");
        }

        return ids;
    }

    [Fact]
    public async Task Production_path_refused_reshape_leaves_committed_rows_untouched_and_no_open_tx()
    {
        var conn = Conn();
        var created = new List<int>();
        try
        {
            await using var db = NewDb(conn);
            var svc = Svc(db);
            var g = (await EmptyGroupsAsync(db, 1))[0];
            var a = await svc.CreateAsync(Box("zzreshape A", S, N, W, E));
            created.Add(a.PolygonId);
            var b = await svc.CreateAsync(Box("zzreshape B", S, N, E, E + 0.01));
            created.Add(b.PolygonId);
            await svc.AddToZoneAsync(a.PolygonId, g, 1, "zzreshape");
            await svc.AddToZoneAsync(b.PolygonId, g, 2, "zzreshape");

            Assert.Null(db.Database.CurrentTransaction);
            var before = await CommittedSnapshotAsync(conn, b.PolygonId);

            var ex = await Assert.ThrowsAsync<InvalidOperationException>(
                () => svc.UpdateShapeAsync(b.PolygonId, Shape(S, N, E - 0.001, E + 0.009)));
            Assert.Contains("overlaps \"zzreshape A\" (Zone 1 of ", ex.Message);
            Assert.Contains("by about 9.8 ha.", ex.Message);

            // The own transaction must be gone (disposed = rolled back) ...
            Assert.Null(db.Database.CurrentTransaction);
            var tranCount = await db.Database.SqlQueryRaw<int>("SELECT @@TRANCOUNT AS Value")
                .ToListAsync(TestContext.Current.CancellationToken);
            Assert.Equal(0, Assert.Single(tranCount));
            // ... and another session sees exactly the old row, points and overlay.
            Assert.Equal(before, await CommittedSnapshotAsync(conn, b.PolygonId));
        }
        finally
        {
            await CleanupAsync(conn, created);
        }
    }

    [Fact]
    public async Task Production_path_touching_reshape_is_committed()
    {
        var conn = Conn();
        var created = new List<int>();
        try
        {
            await using var db = NewDb(conn);
            var svc = Svc(db);
            var g = (await EmptyGroupsAsync(db, 1))[0];
            var a = await svc.CreateAsync(Box("zzreshape A", S, N, W, E));
            created.Add(a.PolygonId);
            var b = await svc.CreateAsync(Box("zzreshape B", S, N, E + 0.005, E + 0.015));
            created.Add(b.PolygonId);
            await svc.AddToZoneAsync(a.PolygonId, g, 1, "zzreshape");
            await svc.AddToZoneAsync(b.PolygonId, g, 2, "zzreshape");
            var before = await CommittedSnapshotAsync(conn, b.PolygonId);

            Assert.NotNull(await svc.UpdateShapeAsync(b.PolygonId, Shape(S, N, E, E + 0.01)));

            Assert.Null(db.Database.CurrentTransaction);
            Assert.NotEqual(before, await CommittedSnapshotAsync(conn, b.PolygonId));
        }
        finally
        {
            await CleanupAsync(conn, created);
        }
    }

    [Fact]
    public async Task Overlap_with_a_shape_in_another_group_or_the_same_zone_is_not_refused()
    {
        var conn = Conn();
        var created = new List<int>();
        try
        {
            await using var db = NewDb(conn);
            var svc = Svc(db);
            var groups = await EmptyGroupsAsync(db, 2);
            var a = await svc.CreateAsync(Box("zzreshape A", S, N, W, E));
            created.Add(a.PolygonId);
            var b = await svc.CreateAsync(Box("zzreshape B", S, N, E, E + 0.01));
            created.Add(b.PolygonId);
            var c = await svc.CreateAsync(Box("zzreshape C", S, N, W - 0.01, W));
            created.Add(c.PolygonId);
            // A in group0 zone 1; B in group1 zone 2 (other group); C in group0 zone 1 (same zone).
            await svc.AddToZoneAsync(a.PolygonId, groups[0], 1, "zzreshape");
            await svc.AddToZoneAsync(b.PolygonId, groups[1], 2, "zzreshape");
            await svc.AddToZoneAsync(c.PolygonId, groups[0], 1, "zzreshape");

            Assert.NotNull(await svc.UpdateShapeAsync(b.PolygonId, Shape(S, N, E - 0.005, E + 0.01)));
            Assert.NotNull(await svc.UpdateShapeAsync(c.PolygonId, Shape(S, N, W - 0.01, W + 0.005)));
        }
        finally
        {
            await CleanupAsync(conn, created);
        }
    }

    [Fact]
    public async Task Small_sliver_from_a_reshape_is_accepted_but_just_over_both_limits_is_refused()
    {
        var conn = Conn();
        var created = new List<int>();
        try
        {
            await using var db = NewDb(conn);
            var svc = Svc(db);
            var g = (await EmptyGroupsAsync(db, 1))[0];
            var a = await svc.CreateAsync(Box("zzreshape A", S, N, W, E));
            created.Add(a.PolygonId);
            var b = await svc.CreateAsync(Box("zzreshape B", S, N, E, E + 0.01));
            created.Add(b.PolygonId);
            await svc.AddToZoneAsync(a.PolygonId, g, 1, "zzreshape");
            await svc.AddToZoneAsync(b.PolygonId, g, 2, "zzreshape");

            // 0.00004 deg west over A: about 3,900 m2 = 0.4% of either square. Over 500 m2,
            // under 0.5%, so allowed (BOTH limits must be exceeded).
            Assert.NotNull(await svc.UpdateShapeAsync(b.PolygonId, Shape(S, N, E - 0.00004, E + 0.01)));
            // 0.00006 deg: about 5,860 m2 = 0.6%, over both, refused.
            var ex = await Assert.ThrowsAsync<InvalidOperationException>(
                () => svc.UpdateShapeAsync(b.PolygonId, Shape(S, N, E - 0.00006, E + 0.01)));
            Assert.Contains("by about 5,8", ex.Message);
        }
        finally
        {
            await CleanupAsync(conn, created);
        }
    }

    [Fact]
    public async Task Two_concurrent_reshapes_that_overlap_only_together_are_never_both_accepted()
    {
        var conn = Conn();
        var created = new List<int>();
        try
        {
            int aId, bId;
            await using (var db0 = NewDb(conn))
            {
                var svc0 = Svc(db0);
                var g = (await EmptyGroupsAsync(db0, 1))[0];
                aId = (await svc0.CreateAsync(Box("zzreshape A", S, N, W, E))).PolygonId;
                created.Add(aId);
                bId = (await svc0.CreateAsync(Box("zzreshape B", S, N, E + 0.002, E + 0.012))).PolygonId;
                created.Add(bId);
                await svc0.AddToZoneAsync(aId, g, 1, "zzreshape");
                await svc0.AddToZoneAsync(bId, g, 2, "zzreshape");
            }

            // Each alone only closes part of the 0.002 gap; together they overlap by 0.001 deg (~10%).
            await using var dbA = NewDb(conn);
            await using var dbB = NewDb(conn);
            var start = new TaskCompletionSource();
            async Task<string> Run(BulkPolygonService svc, int id, UpdateBulkPolygonShapeRequest shape)
            {
                await start.Task;
                try
                {
                    await svc.UpdateShapeAsync(id, shape);
                    return "accepted";
                }
                catch (InvalidOperationException ex) when (ex.InnerException is null)
                {
                    return "refused";
                }
                catch (InvalidOperationException ex) when (ex.InnerException is SqlException { Number: 1205 })
                {
                    return "busy";
                }
                catch (Exception ex)
                {
                    return "error:" + ex.GetType().Name + ":" + (ex as SqlException)?.Number;
                }
            }

            var ta = Run(Svc(dbA), aId, Shape(S, N, W, E + 0.0015));
            var tb = Run(Svc(dbB), bId, Shape(S, N, E + 0.0005, E + 0.012));
            start.SetResult();
            var results = await Task.WhenAll(ta, tb);
            TestContext.Current.SendDiagnosticMessage($"concurrent reshape results: {string.Join(", ", results)}");

            Assert.False(results.All(r => r == "accepted"),
                $"Both overlapping reshapes were committed: {string.Join(", ", results)}");
            Assert.DoesNotContain(results, r => r.StartsWith("error:", StringComparison.Ordinal));
        }
        finally
        {
            await CleanupAsync(conn, created);
        }
    }
}
