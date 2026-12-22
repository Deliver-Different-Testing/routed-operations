// UC #1194. Every legacy Despatch table that carries an ENABLED trigger must
// declare it in the EF model (ToTable(t => t.HasTrigger(...))). Without the
// declaration EF Core 10 writes INSERT ... OUTPUT INSERTED.x / UPDATE ...
// OUTPUT 1, which SQL Server rejects with error 334 ("The target table ...
// cannot have any enabled triggers if the statement contains an OUTPUT clause
// without INTO clause"). That is exactly how the On-Demand Notes row was booked
// by the SP and then reported as failed: the follow-up tucNote insert threw 334.
//
// The table list is the set of tables with enabled triggers on local NZ
// (Despatch_Urgent_Staging) and US (DFRNT_SEED_CR), identical on Urgent,
// Medical, Cheetah and OTG prod (sys.triggers sweep, 2026-12-17). If a new
// trigger appears on another mapped table, add it here.
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata;
using RoutedOperations.Core.Domain;

namespace RoutedOperations.Tests.Domain;

public class LegacyTriggerModelTests
{
    private static readonly string[] TablesWithEnabledTriggers =
    [
        "CourierScheduleResponse",
        "tblBulkJob",
        "tblBulkJobItems",
        "tucClient",
        "tucClientContact",
        "tucCourier",
        "tucJob",
        "tucJobArchive",
        "tucJobBooking",
        "tucManualMessage",
        "tucNote",
    ];

    private static IModel RuntimeModel()
    {
        // SqlServer provider so the relational (table + trigger) metadata is
        // built. No connection is opened: only the model is read.
        var options = new DbContextOptionsBuilder<DespatchContext>()
            .UseSqlServer("Server=unused;Database=unused")
            .Options;
        using var ctx = new DynamicDespatchDbContext(options);
        return ctx.Model;
    }

    [Theory]
    [InlineData("tucNote")]
    [InlineData("tucClient")]
    [InlineData("tblBulkJobItems")]
    [InlineData("tucClientContact")]
    [InlineData("tucCourier")]
    public void TablesMissedBy1194_DeclareTheirTriggers(string table)
    {
        var mapped = RuntimeModel().GetEntityTypes()
            .Where(e => string.Equals(e.GetTableName(), table, StringComparison.OrdinalIgnoreCase))
            .ToList();

        Assert.NotEmpty(mapped);
        foreach (var entity in mapped)
        {
            Assert.True(entity.GetDeclaredTriggers().Any(),
                $"{entity.ClrType.Name} maps to {table}, which has enabled triggers, but declares none. "
                + "EF will emit OUTPUT without INTO and SQL Server rejects the save with error 334.");
        }
    }

    [Fact]
    public void EveryEntityOnATriggeredTable_DeclaresATrigger()
    {
        var missing = RuntimeModel().GetEntityTypes()
            .Where(e => e.GetTableName() is { } t
                        && TablesWithEnabledTriggers.Contains(t, StringComparer.OrdinalIgnoreCase)
                        && !e.GetDeclaredTriggers().Any())
            .Select(e => $"{e.ClrType.Name} -> {e.GetTableName()}")
            .ToList();

        Assert.True(missing.Count == 0, "Entities on triggered tables with no HasTrigger: " + string.Join(", ", missing));
    }
}
