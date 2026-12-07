using System.Data.Common;
using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using RoutedOperations.Core.Application.Dtos.Pricing;
using RoutedOperations.Core.Application.Dtos.Territory;
using RoutedOperations.Core.Application.Services.Pricing;
using RoutedOperations.Core.Application.Services.Territory;
using RoutedOperations.Core.Domain;

namespace RoutedOperations.Tests.Services.Territory;

/// <summary>
/// UC #1152 / #1153 on a real SQL Server: the group lock is a SQL Server
/// lock, so the InMemory suite cannot show that a rate save waits for a
/// depot move. Ported from the independent review (finding R1).
///
/// Opt-in and skipped by default (CI has no SQL Server). Point it at a LOCAL
/// NZ database only, never a tenant:
///   RO_SQLSERVER_TEST_CONN, for example Despatch_Urgent_Staging on localhost\MSSQL
/// Everything runs inside transactions that are always rolled back.
/// </summary>
public class ZoneGroupDepotSqlServerTests
{
    private static string Conn()
    {
        var conn = Environment.GetEnvironmentVariable("RO_SQLSERVER_TEST_CONN");
        if (string.IsNullOrWhiteSpace(conn))
            Assert.Skip("RO_SQLSERVER_TEST_CONN is not set; this test needs a local SQL Server.");
        var server = new SqlConnectionStringBuilder(conn).DataSource;
        if (!server.StartsWith("localhost", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException($"Refusing to run against non-local server '{server}'.");
        return conn!;
    }

    /// <summary>Runs a hook once, right after the first command that matches.</summary>
    private sealed class AfterCommand : DbCommandInterceptor
    {
        public Func<string, bool> When { get; set; } = _ => false;
        public Func<Task> Hook { get; set; }

        public override async ValueTask<DbDataReader> ReaderExecutedAsync(
            DbCommand command, CommandExecutedEventData eventData, DbDataReader result, CancellationToken ct = default)
        {
            if (When(command.CommandText))
            {
                When = _ => false;
                await Hook();
            }
            return result;
        }
    }

    private static DynamicDespatchDbContext Db(string conn, DbCommandInterceptor interceptor = null)
    {
        var b = new DbContextOptionsBuilder<DespatchContext>().UseSqlServer(conn);
        if (interceptor != null)
        {
            b.AddInterceptors(interceptor);
        }
        return new DynamicDespatchDbContext(b.Options);
    }

    private static IDbContextFactory<DynamicDespatchDbContext> Factory(DynamicDespatchDbContext db)
    {
        var f = Substitute.For<IDbContextFactory<DynamicDespatchDbContext>>();
        f.CreateDbContext().Returns(db);
        f.CreateDbContextAsync(Arg.Any<CancellationToken>()).Returns(Task.FromResult(db));
        return f;
    }

    private static TerritoryService Territory(DynamicDespatchDbContext db)
    {
        var acc = Substitute.For<IHttpContextAccessor>();
        acc.HttpContext.Returns(new DefaultHttpContext
        {
            User = new ClaimsPrincipal(new ClaimsIdentity(new List<Claim>
            { new("CountryCode", "NZ"), new(ClaimTypes.Email, "test@local") }))
        });
        return new TerritoryService(Factory(db), acc);
    }

    private static Task<List<int>> Ints(DynamicDespatchDbContext db, string sql, params object[] a) =>
        db.Database.SqlQueryRaw<int>(sql, a).ToListAsync();

    /// <summary>An EF outer transaction, so the services never open (or roll back) their own.</summary>
    private static async Task Begin(DynamicDespatchDbContext db)
    {
        await db.Database.OpenConnectionAsync();
        await db.Database.BeginTransactionAsync();
    }

    private static async Task End(DynamicDespatchDbContext db)
    {
        var tx = db.Database.CurrentTransaction;
        if (tx != null) { try { await tx.RollbackAsync(); } catch { } await tx.DisposeAsync(); }
        await db.Database.ExecuteSqlRawAsync("IF @@TRANCOUNT > 0 ROLLBACK");
        Assert.Equal(0, (await Ints(db, "SELECT @@TRANCOUNT AS [Value]")).Single());
    }

    /// <summary>
    /// A rate save that lands while a depot move is in flight must wait for
    /// the move. Without the group lock the save read the group's OLD depot,
    /// inserted its row there after the move had already collected the
    /// group's rate rows, and the row was left behind on the old depot,
    /// where the rating function never reads it for the group's schedules.
    /// Here the move never commits (outer transaction), so a save that waits
    /// times out; a save that does not wait strands its row.
    /// </summary>
    [Fact]
    public async Task A_rate_saved_during_a_depot_move_waits_for_it_and_is_never_left_on_the_old_depot()
    {
        var conn = Conn();
        await using var probe = Db(conn);
        var pick = await probe.Database.SqlQueryRaw<GroupPick>(
            "SELECT TOP 1 g.Id AS GroupId, g.Name, g.DepotId, "
            + "(SELECT MIN(r.BulkRegionId) FROM dbo.tblBulkRegion r WHERE r.BulkRegionId <> g.DepotId) AS OtherDepot, "
            + "(SELECT MIN(t.ucjtID) FROM dbo.tucJobType t) AS SpeedId "
            + "FROM dbo.BulkZonePostcodeGroup g WHERE g.DepotId IS NOT NULL "
            + "AND EXISTS (SELECT 1 FROM dbo.BulkZonePostcode p WHERE p.PostcodeGroupId = g.Id) ORDER BY g.Id").ToListAsync();
        if (pick.Count == 0 || pick[0].OtherDepot == null || pick[0].SpeedId == null)
            Assert.Skip("No NZ zone group with members and a second depot in this database.");
        var (group, newDepot, speed) = (pick[0].GroupId, pick[0].OtherDepot!.Value, pick[0].SpeedId!.Value);

        var hook = new AfterCommand();
        await using var mover = Db(conn, hook);
        await using var saver = Db(conn);
        await Begin(mover);
        await Begin(saver);
        Exception saveError = null;
        try
        {
            await saver.Database.ExecuteSqlRawAsync("SET LOCK_TIMEOUT 3000");
            // Fire the save between the move reading the group's rate rows and its SaveChanges.
            hook.When = sql => sql.Contains("FROM [BulkZoneRate]") && sql.Contains("[PostcodeGroupId] = @");
            hook.Hook = async () =>
            {
                try
                {
                    await new PricingService(Factory(saver)).UpsertZoneRateAsync(new ZoneRateUpsertRequest
                    { PostcodeGroupId = group, Zone = 997, SpeedId = speed, Amount = 55.55m });
                }
                catch (Exception ex) { saveError = ex; }
            };
            await Territory(mover).UpdatePostcodeGroupAsync(group, new PostcodeGroupUpsertRequest
            { Name = pick[0].Name, DepotId = newDepot });

            await mover.Database.ExecuteSqlRawAsync("SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED");
            var stranded = await Ints(mover,
                "SELECT COUNT(*) AS [Value] FROM dbo.BulkZoneRate WHERE PostcodeGroupId = {0} AND ISNULL(DepotId, 0) <> {1}",
                group, newDepot);
            Assert.Equal(0, stranded.Single());
            Assert.True(saveError?.ToString().Contains("Lock request time out") == true,
                $"the save must wait for the move's group lock; got: {saveError?.Message ?? "no error, it did not wait"}");
        }
        finally
        {
            await mover.Database.ExecuteSqlRawAsync("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
            await End(saver);
            await End(mover);
        }
    }

    public sealed class GroupPick
    {
        public int GroupId { get; set; }
        public string Name { get; set; }
        public int? DepotId { get; set; }
        public int? OtherDepot { get; set; }
        public int? SpeedId { get; set; }
    }
}
