using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using RoutedOperations.Core.Application.Dtos.Pricing;
using RoutedOperations.Core.Application.Services.Pricing;
using RoutedOperations.Core.Application.Services.Territory;
using RoutedOperations.Core.Domain;

namespace RoutedOperations.Tests.Services.Territory;

/// <summary>
/// UC #1152 review round 2, N3 (ported from the reviewer's own-transaction
/// test). ZoneGroupDepotSqlServerTests gives the saver an outer EF transaction,
/// so PricingService never opens its own and the production branch (a real
/// request has no outer transaction) went untested. Here the saver has NO
/// outer transaction while another connection holds the group lock, as a
/// depot move does. The request is invalid (negative amount), so nothing can
/// be written whether or not the lock is taken: with the lock the save waits
/// and hits LOCK_TIMEOUT; without it the validation error comes back at once.
/// N5: the timeout reaches the user as a readable refusal, not a 500.
/// Opt-in via RO_SQLSERVER_TEST_CONN, localhost only.
/// </summary>
public class ZoneGroupDepotOwnTransactionSqlServerTests
{
    private static string Conn()
    {
        var conn = Environment.GetEnvironmentVariable("RO_SQLSERVER_TEST_CONN");
        if (string.IsNullOrWhiteSpace(conn))
            Assert.Skip("RO_SQLSERVER_TEST_CONN is not set.");
        var server = new SqlConnectionStringBuilder(conn).DataSource;
        if (!server.StartsWith("localhost", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException($"Refusing to run against non-local server '{server}'.");
        return conn!;
    }

    private static DynamicDespatchDbContext Db(string conn) =>
        new(new DbContextOptionsBuilder<DespatchContext>().UseSqlServer(conn).Options);

    private static IDbContextFactory<DynamicDespatchDbContext> Factory(DynamicDespatchDbContext db)
    {
        var f = Substitute.For<IDbContextFactory<DynamicDespatchDbContext>>();
        f.CreateDbContext().Returns(db);
        f.CreateDbContextAsync(Arg.Any<CancellationToken>()).Returns(Task.FromResult(db));
        return f;
    }

    [Fact]
    public async Task A_rate_save_with_no_outer_transaction_waits_for_the_group_lock_refuses_readably_and_leaves_no_transaction_open()
    {
        var conn = Conn();
        await using var holder = Db(conn);
        var group = (await holder.Database.SqlQueryRaw<int>(
            "SELECT TOP 1 Id AS [Value] FROM dbo.BulkZonePostcodeGroup WHERE DepotId IS NOT NULL ORDER BY Id").ToListAsync()).Single();
        var speed = (await holder.Database.SqlQueryRaw<int>(
            "SELECT MIN(ucjtID) AS [Value] FROM dbo.tucJobType").ToListAsync()).Single();

        await holder.Database.OpenConnectionAsync();
        await using var tx = await holder.Database.BeginTransactionAsync();
        await ZoneGroupLocks.LockGroupRowsAsync(holder.Database, group);

        await using var saver = Db(conn);
        await saver.Database.OpenConnectionAsync();
        await saver.Database.ExecuteSqlRawAsync("SET LOCK_TIMEOUT 2000");
        Exception err = null;
        try
        {
            await new PricingService(Factory(saver)).UpsertZoneRateAsync(new ZoneRateUpsertRequest
            { PostcodeGroupId = group, Zone = 996, SpeedId = speed, Amount = -1m });
        }
        catch (Exception ex) { err = ex; }
        finally { await tx.RollbackAsync(); }

        Assert.True(err?.ToString().Contains("Lock request time out") == true,
            $"the save must wait for the group lock; got: {err?.Message ?? "no error"}");
        // N5: PricingController.Wrap turns InvalidOperationException into a 400.
        var refusal = Assert.IsType<InvalidOperationException>(err);
        Assert.Contains("Try again in a moment", refusal.Message);
        Assert.Null(saver.Database.CurrentTransaction);
        Assert.Equal(0, (await saver.Database.SqlQueryRaw<int>("SELECT @@TRANCOUNT AS [Value]").ToListAsync()).Single());
    }
}
